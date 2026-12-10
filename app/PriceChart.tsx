// app/PriceChart.tsx
// SPEEN price history from the Meteora pool's real trades (via /api/price-history, which
// reads GeckoTerminal). Prices are shown per 1 trillion SPEEN, matching the rest of the site.
"use client";

import { useEffect, useRef, useState } from "react";
import { formatUsd } from "./txHelpers";

const RANGES = ["1D", "1W", "1M", "ALL"] as const;
type Range = (typeof RANGES)[number];
type PricePoint = { t: number; p: number; v: number };
type Loaded = { range: Range; points: PricePoint[]; fetchedAt: number } | { range: Range; error: string };

const REFRESH_MS = 60_000; // history (GeckoTerminal indexes new trades within a minute or two)
const LIVE_MS = 30_000; // live pool price from /api/price, so the line's end is current right away
const POOL_URL = "https://app.meteora.ag/dammv2/BqyDXHe8CzagNzzjPm4uVSuXc59mX5Q4ZtWdJ3ZRT6hj";

const formatWhen = (t: number, range: Range) =>
  range === "1D"
    ? new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : new Date(t).toLocaleString([], { month: "short", day: "numeric", ...(range === "ALL" ? {} : { hour: "numeric" }) });

export default function PriceChart({ symbol = "SPEEN" }: { symbol?: string }) {
  const [range, setRange] = useState<Range>("ALL");
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [live, setLive] = useState<{ t: number; p: number } | null>(null);

  // Live price straight from the pool (per 1T SPEEN). It also moves with SOL's dollar price.
  useEffect(() => {
    let cancelled = false;
    const poll = async () => {
      try {
        const res = await fetch("/api/price");
        const data = await res.json();
        if (!cancelled && res.ok && Number.isFinite(data.speenUsd) && data.speenUsd > 0) {
          setLive({ t: Date.now(), p: data.speenUsd * 1e12 });
        }
      } catch {
        // keep the last live price; the history still shows
      }
    };
    poll();
    const id = setInterval(poll, LIVE_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, []);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch(`/api/price-history?range=${range}`);
        const data = await res.json();
        if (cancelled) return;
        if (!res.ok) setLoaded({ range, error: data.error || "Couldn't load price history." });
        else setLoaded({ range, points: data.points, fetchedAt: data.fetchedAt });
      } catch {
        if (!cancelled) setLoaded({ range, error: "Couldn't load price history." });
      }
    };
    load();
    const id = setInterval(load, REFRESH_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [range]);

  const current = loaded && loaded.range === range ? loaded : null;
  const raw = current && "points" in current ? current.points : [];
  // Candles exist only when someone traded, so carry the last price forward to "now".
  // Candles exist only when someone traded, so extend the line to "now" at the live pool
  // price (or the last trade's price until the live price arrives).
  const fetchedAt = current && "fetchedAt" in current ? current.fetchedAt : 0;
  const last = raw[raw.length - 1];
  const endPoint = last
    ? live
      ? { t: Math.max(live.t, last.t), p: live.p, v: 0 }
      : { t: Math.max(fetchedAt, last.t), p: last.p, v: 0 }
    : null;
  const points = endPoint ? [...raw, endPoint] : [];

  const width = 400;
  const height = 160;
  const padding = { top: 10, right: 52, bottom: 18, left: 8 };
  const plotLeft = padding.left;
  const plotRight = width - padding.right;
  const plotTop = padding.top;
  const plotBottom = height - padding.bottom;

  const prices = points.map((h) => h.p);
  const minP = prices.length ? Math.min(...prices) : 0;
  const maxP = prices.length ? Math.max(...prices) : 1;
  const pad = (maxP - minP) * 0.1 || maxP * 0.02 || 1;
  const lo = minP - pad;
  const hi = maxP + pad;
  const t0 = points.length ? points[0].t : 0;
  const t1 = points.length ? points[points.length - 1].t : 1;

  const xFor = (t: number) => plotLeft + ((t - t0) / Math.max(t1 - t0, 1)) * (plotRight - plotLeft);
  const yFor = (p: number) => plotTop + (1 - (p - lo) / (hi - lo)) * (plotBottom - plotTop);

  // Step line: the price holds until the next trade changes it.
  const linePath = points
    .map((pt, i) =>
      i === 0
        ? `M ${xFor(pt.t).toFixed(2)} ${yFor(pt.p).toFixed(2)}`
        : `H ${xFor(pt.t).toFixed(2)} V ${yFor(pt.p).toFixed(2)}`
    )
    .join(" ");
  const areaPath = points.length > 1 ? `${linePath} V ${plotBottom} H ${xFor(t0).toFixed(2)} Z` : "";

  const latest = endPoint; // live price if known, else the last trade
  const first = raw[0];
  const changePct = latest && first && first.p > 0 ? ((latest.p - first.p) / first.p) * 100 : null;
  const hovered = hoverIndex !== null ? raw[hoverIndex] : null;
  const ticks = raw.length ? [maxP, (minP + maxP) / 2, minP] : [];

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!svgRef.current || raw.length === 0) return;
    const rect = svgRef.current.getBoundingClientRect();
    const relX = ((e.clientX - rect.left) / rect.width) * width;
    let nearest = 0;
    let minDist = Infinity;
    raw.forEach((pt, i) => {
      const dist = Math.abs(xFor(pt.t) - relX);
      if (dist < minDist) {
        minDist = dist;
        nearest = i;
      }
    });
    setHoverIndex(nearest);
  };

  return (
    <div className="w-full mb-4 p-4 bg-white dark:bg-zinc-900 rounded-xl border border-zinc-200 dark:border-zinc-700">
      <div className="flex items-start justify-between mb-2 gap-2">
        <div>
          <h2 className="text-md font-bold text-zinc-900 dark:text-zinc-100">{symbol} Price</h2>
          <p className="text-[11px] text-zinc-500 dark:text-zinc-400">per 1 trillion {symbol}</p>
        </div>
        {latest && (
          <div className="text-right">
            <div className="text-sm font-mono text-zinc-900 dark:text-zinc-100">{formatUsd(latest.p)}</div>
            {changePct !== null && (
              <div className={`text-[11px] font-mono ${changePct >= 0 ? "text-green-600" : "text-red-500"}`}>
                {changePct >= 0 ? "+" : ""}
                {changePct.toFixed(1)}% ({range})
              </div>
            )}
          </div>
        )}
      </div>

      <div className="flex gap-1 mb-2">
        {RANGES.map((r) => (
          <button
            key={r}
            onClick={() => {
              setRange(r);
              setHoverIndex(null);
            }}
            className={`text-[11px] px-2 py-0.5 rounded font-medium ${
              r === range
                ? "bg-indigo-600 text-white"
                : "text-zinc-500 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800"
            }`}
          >
            {r === "ALL" ? "All" : r}
          </button>
        ))}
      </div>

      {raw.length === 0 ? (
        <div className="h-40 flex items-center justify-center text-xs text-zinc-500 dark:text-zinc-400 text-center px-4">
          {!current
            ? "Loading price history…"
            : "error" in current
              ? current.error
              : "No trades yet."}
        </div>
      ) : (
        <div className="relative">
          <svg
            ref={svgRef}
            viewBox={`0 0 ${width} ${height}`}
            className="w-full h-40 touch-none"
            onPointerMove={handlePointerMove}
            onPointerLeave={() => setHoverIndex(null)}
          >
            {ticks.map((t, i) => (
              <g key={i}>
                <line x1={plotLeft} x2={plotRight} y1={yFor(t)} y2={yFor(t)} className="stroke-zinc-200 dark:stroke-zinc-800" strokeWidth={1} />
                <text x={plotRight + 4} y={yFor(t) + 3} className="fill-zinc-400 dark:fill-zinc-500" style={{ fontSize: 9, fontFamily: "monospace" }}>
                  {formatUsd(t)}
                </text>
              </g>
            ))}

            {areaPath && <path d={areaPath} fill="#4f46e5" fillOpacity={0.1} stroke="none" />}
            <path d={linePath} fill="none" stroke="#4f46e5" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
            {/* A dot per period with trades (the first point may be the carried-in price). */}
            {raw.map((pt, i) =>
              pt.v > 0 ? <circle key={i} cx={xFor(pt.t)} cy={yFor(pt.p)} r={2.5} fill="#4f46e5" /> : null
            )}
            {endPoint && (
              <circle cx={xFor(endPoint.t)} cy={yFor(endPoint.p)} r={4} fill="#4f46e5" className="stroke-white dark:stroke-zinc-900" strokeWidth={2} />
            )}

            {hovered && (
              <>
                <line x1={xFor(hovered.t)} x2={xFor(hovered.t)} y1={plotTop} y2={plotBottom} className="stroke-zinc-400 dark:stroke-zinc-500" strokeWidth={1} />
                <circle cx={xFor(hovered.t)} cy={yFor(hovered.p)} r={4} fill="#4f46e5" className="stroke-white dark:stroke-zinc-900" strokeWidth={2} />
              </>
            )}

            <text x={plotLeft} y={height - 4} className="fill-zinc-400 dark:fill-zinc-500" style={{ fontSize: 9, fontFamily: "monospace" }}>
              {formatWhen(t0, range)}
            </text>
            <text x={plotRight} y={height - 4} textAnchor="end" className="fill-zinc-400 dark:fill-zinc-500" style={{ fontSize: 9, fontFamily: "monospace" }}>
              now
            </text>
          </svg>

          {hovered && (
            <div
              className="absolute top-0 px-2 py-1 rounded-md bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 text-[10px] font-mono pointer-events-none shadow-lg whitespace-nowrap"
              style={{ left: `${(xFor(hovered.t) / width) * 100}%`, transform: "translate(-50%, -110%)" }}
            >
              <div className="font-semibold">{formatUsd(hovered.p)}</div>
              <div className="opacity-70">{formatWhen(hovered.t, range === "ALL" ? "1W" : range)}</div>
              {hovered.v > 0 && <div className="opacity-70">traded {formatUsd(hovered.v)}</div>}
            </div>
          )}
        </div>
      )}

      <p className="text-[10px] text-zinc-400 dark:text-zinc-500 mt-2 text-right">
        Real trades, data from GeckoTerminal &middot;{" "}
        <a href={POOL_URL} target="_blank" rel="noopener noreferrer" className="hover:underline">
          View pool on Meteora ↗
        </a>
      </p>
    </div>
  );
}
