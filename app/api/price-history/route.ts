// app/api/price-history/route.ts
// Price history for SPEEN from GeckoTerminal, which indexes the Meteora pool's trades (free,
// no API key). Jupiter's price API has no USD price for SPEEN, which is why the old chart
// always said "no data". Candles exist only for periods with trades, so the series is
// sparse; the chart draws it as steps on a real time axis.
import { NextResponse } from "next/server";
import { isRequestUnlocked } from "../../portalAuth";

const POOL = "BqyDXHe8CzagNzzjPm4uVSuXc59mX5Q4ZtWdJ3ZRT6hj"; // Meteora DAMM v2 SPEEN/SOL
const CACHE_MS = 60_000; // GeckoTerminal's free tier allows ~30 calls/minute; this is at most 4/min

// GeckoTerminal timeframe/aggregate per range. ohlcv rows are [unixSec, o, h, l, c, volumeUsd].
const RANGES = {
  "1D": { timeframe: "minute", aggregate: 15, limit: 1000, windowMs: 86_400_000 },
  "1W": { timeframe: "hour", aggregate: 1, limit: 1000, windowMs: 7 * 86_400_000 },
  "1M": { timeframe: "hour", aggregate: 4, limit: 1000, windowMs: 30 * 86_400_000 },
  ALL: { timeframe: "day", aggregate: 1, limit: 1000, windowMs: null },
} as const;
type Range = keyof typeof RANGES;

// Prices are reported per 1 trillion SPEEN (one SPEEN is ~$0.00000000000001).
const PER = 1e12;

const cache = new Map<Range, { at: number; body: unknown }>();

export async function GET(request: Request) {
  if (!isRequestUnlocked(request)) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }
  const rangeParam = new URL(request.url).searchParams.get("range") ?? "1W";
  if (!(rangeParam in RANGES)) {
    return NextResponse.json({ error: "Invalid range." }, { status: 400 });
  }
  const range = rangeParam as Range;
  const hit = cache.get(range);
  if (hit && Date.now() - hit.at < CACHE_MS) return NextResponse.json(hit.body);

  try {
    const { timeframe, aggregate, limit, windowMs } = RANGES[range];
    const url =
      `https://api.geckoterminal.com/api/v2/networks/solana/pools/${POOL}/ohlcv/${timeframe}` +
      `?aggregate=${aggregate}&limit=${limit}&currency=usd&token=base`;
    const res = await fetch(url, { headers: { accept: "application/json" }, cache: "no-store" });
    if (!res.ok) throw new Error(`GeckoTerminal returned ${res.status}.`);
    const rows: number[][] = (await res.json())?.data?.attributes?.ohlcv_list ?? [];

    const all = rows
      .filter((r) => Array.isArray(r) && Number.isFinite(r[0]) && Number.isFinite(r[4]) && r[4] > 0)
      .map((r) => ({ t: r[0] * 1000, p: r[4] * PER, v: r[5] ?? 0 }))
      .sort((a, b) => a.t - b.t);

    // GeckoTerminal returns the last N candles *with trades*, however old, so clip to the
    // range. The price before the window still held at its start, so begin the line there.
    let points = all;
    if (windowMs !== null) {
      const start = Date.now() - windowMs;
      const before = all.filter((pt) => pt.t < start);
      points = all.filter((pt) => pt.t >= start);
      if (before.length) points = [{ t: start, p: before[before.length - 1].p, v: 0 }, ...points];
    }

    const body = { range, per: PER, points, fetchedAt: Date.now() };
    cache.set(range, { at: Date.now(), body });
    return NextResponse.json(body);
  } catch (err) {
    // Rate-limited or down: older data beats an error.
    if (hit) return NextResponse.json(hit.body);
    return NextResponse.json({ error: (err as Error).message || "Couldn't load price history." }, { status: 502 });
  }
}
