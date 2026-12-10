// app/api/price/route.ts
// Dollar prices for SOL and SPEEN. Jupiter's price API has no USD price for SPEEN (too
// little trading), so SPEEN's price is derived: how much SPEEN a tiny 0.0001 SOL buy gets
// from the pool, times SOL's dollar price. This is the pool's current price - selling a
// large amount at once gets less, because each sale pushes the price down.
import { NextResponse } from "next/server";
import { isRequestUnlocked } from "../../portalAuth";
import { getReferenceQuote, getSpeenDecimals, REF_SOL_IN, SOL_DECIMALS, SOL_MINT } from "../../jupiter";

const CACHE_MS = 30_000;
let cached: { at: number; body: { solUsd: number; speenUsd: number } } | null = null;

export async function GET(request: Request) {
  if (!isRequestUnlocked(request)) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }
  if (cached && Date.now() - cached.at < CACHE_MS) return NextResponse.json(cached.body);

  try {
    const refSolIn = REF_SOL_IN; // 0.0001 SOL
    const [priceRes, ref, speenDecimals] = await Promise.all([
      fetch(`https://lite-api.jup.ag/price/v3?ids=${SOL_MINT}`, { cache: "no-store" }),
      getReferenceQuote(),
      getSpeenDecimals(),
    ]);
    const solUsd = Number((await priceRes.json())?.[SOL_MINT]?.usdPrice);
    if (!Number.isFinite(solUsd) || solUsd <= 0) throw new Error("No SOL price available.");

    const solSpent = Number(refSolIn) / 10 ** SOL_DECIMALS;
    const speenReceived = Number(BigInt(ref.outAmount)) / 10 ** speenDecimals;
    const speenUsd = (solSpent * solUsd) / speenReceived;

    cached = { at: Date.now(), body: { solUsd, speenUsd } };
    return NextResponse.json(cached.body);
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message || "Couldn't get prices." }, { status: 502 });
  }
}
