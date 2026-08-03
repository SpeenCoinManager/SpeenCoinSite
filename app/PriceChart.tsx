// app/PriceChart.tsx
"use client";

import { useEffect, useRef, useState } from "react";

const JUP_PRICE_API = "https://lite-api.jup.ag/price/v3";
const POLL_INTERVAL_MS = 20000;
const MAX_POINTS = 180; // ~1 hour of history at the poll interval above
const HISTORY_KEY_PREFIX = "speen_price_history_v1_";

type PricePoint = { t: number; p: number };

const formatPrice = (p: number) => (p >= 1 ? `$${p.toFixed(4)}` : `$${p.toPrecision(3)}`);
const formatTime = (t: number) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const formatRelative = (t: number, now: number) => {
  const minutesAgo = Math.round((now - t) / 60000);
  return minutesAgo <= 0 ? "now" : `-${minutesAgo}m`;
};

export default function PriceChart({ mint, symbol = "TOKEN" }: { mint: string; symbol?: string }) {
  const [history, setHistory] = useState<PricePoint[]>(() => {
    try {
      const saved = localStorage.getItem(HISTORY_KEY_PREFIX + mint);
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });
  const [error, setError] = useState<string | null>(null);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);

  useEffect(() => {
    const storageKey = HISTORY_KEY_PREFIX + mint;
    let cancelled = false;

    const poll = async () => {
      try {
        const res = await fetch(`${JUP_PRICE_API}?ids=${mint}`);
        const data = await res.json();
        const price = data?.[mint]?.usdPrice;

        if (cancelled) return;

        if (typeof price !== "number") {
          setError("No price data yet — Jupiter needs more trading volume on this token before it can be priced.");
          return;
        }

        setError(null);
        setHistory((prev) => {
          const next = [...prev, { t: Date.now(), p: price }].slice(-MAX_POINTS);
          try {
            localStorage.setItem(storageKey, JSON.stringify(next));
          } catch {
            // storage full or unavailable - chart still works in-memory
          }
          return next;
        });
      } catch {
        if (!cancelled) setError("Couldn't reach Jupiter's price API.");
      }
    };

    poll();
    const id = setInterval(poll, POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [mint]);

  const width = 400;
  const height = 160;
  const padding = { top: 10, right: 44, bottom: 18, left: 8 };
  const plotLeft = padding.left;
  const plotRight = width - padding.right;
  const plotTop = padding.top;
  const plotBottom = height - padding.bottom;

  const prices = history.map((h) => h.p);
  const minP = prices.length ? Math.min(...prices) : 0;
  const maxP = prices.length ? Math.max(...prices) : 1;
  const range = maxP - minP || maxP * 0.01 || 1;

  const xFor = (i: number) => plotLeft + (i / Math.max(history.length - 1, 1)) * (plotRight - plotLeft);
  const yFor = (p: number) => plotTop + (1 - (p - minP) / range) * (plotBottom - plotTop);

  const linePath = history.map((pt, i) => `${i === 0 ? "M" : "L"} ${xFor(i).toFixed(2)} ${yFor(pt.p).toFixed(2)}`).join(" ");
  const areaPath = history.length > 1 ? `${linePath} L ${xFor(history.length - 1).toFixed(2)} ${plotBottom} L ${xFor(0).toFixed(2)} ${plotBottom} Z` : "";

  const latest = history[history.length - 1];
  const hovered = hoverIndex !== null ? history[hoverIndex] : null;
  const ticks = history.length ? [maxP, (minP + maxP) / 2, minP] : [];
  const now = history.length ? history[history.length - 1].t : 0;

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!svgRef.current || history.length === 0) return;
    const rect = svgRef.current.getBoundingClientRect();
    const relX = ((e.clientX - rect.left) / rect.width) * width;

    let nearest = 0;
    let minDist = Infinity;
    for (let i = 0; i < history.length; i++) {
      const dist = Math.abs(xFor(i) - relX);
      if (dist < minDist) {
        minDist = dist;
        nearest = i;
      }
    }
    setHoverIndex(nearest);
  };

  return (
    <div className="w-full mb-4 p-4 bg-white dark:bg-zinc-900 rounded-xl border border-zinc-200 dark:border-zinc-700">
      <div className="flex items-baseline justify-between mb-2">
        <h2 className="text-md font-bold text-zinc-900 dark:text-zinc-100">{symbol} Price</h2>
        {latest && <span className="text-sm font-mono text-zinc-900 dark:text-zinc-100">{formatPrice(latest.p)}</span>}
      </div>

      {history.length < 2 ? (
        <div className="h-40 flex items-center justify-center text-xs text-zinc-500 dark:text-zinc-400 text-center px-4">
          {error || "Collecting price data from Jupiter…"}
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
                <line
                  x1={plotLeft}
                  x2={plotRight}
                  y1={yFor(t)}
                  y2={yFor(t)}
                  className="stroke-zinc-200 dark:stroke-zinc-800"
                  strokeWidth={1}
                />
                <text x={plotRight + 4} y={yFor(t) + 3} className="fill-zinc-400 dark:fill-zinc-500" style={{ fontSize: 9, fontFamily: "monospace" }}>
                  {formatPrice(t)}
                </text>
              </g>
            ))}

            {areaPath && <path d={areaPath} fill="#4f46e5" fillOpacity={0.1} stroke="none" />}
            <path d={linePath} fill="none" stroke="#4f46e5" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />

            {hovered && hoverIndex !== null && (
              <>
                <line
                  x1={xFor(hoverIndex)}
                  x2={xFor(hoverIndex)}
                  y1={plotTop}
                  y2={plotBottom}
                  className="stroke-zinc-400 dark:stroke-zinc-500"
                  strokeWidth={1}
                />
                <circle cx={xFor(hoverIndex)} cy={yFor(hovered.p)} r={4} fill="#4f46e5" className="stroke-white dark:stroke-zinc-900" strokeWidth={2} />
              </>
            )}

            {latest && (
              <circle cx={xFor(history.length - 1)} cy={yFor(latest.p)} r={5} fill="#4f46e5" className="stroke-white dark:stroke-zinc-900" strokeWidth={2} />
            )}

            <text x={plotLeft} y={height - 4} className="fill-zinc-400 dark:fill-zinc-500" style={{ fontSize: 9, fontFamily: "monospace" }}>
              {formatRelative(history[0].t, now)}
            </text>
            <text x={plotRight} y={height - 4} textAnchor="end" className="fill-zinc-400 dark:fill-zinc-500" style={{ fontSize: 9, fontFamily: "monospace" }}>
              now
            </text>
          </svg>

          {hovered && hoverIndex !== null && (
            <div
              className="absolute top-0 px-2 py-1 rounded-md bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 text-[10px] font-mono pointer-events-none shadow-lg whitespace-nowrap"
              style={{ left: `${(xFor(hoverIndex) / width) * 100}%`, transform: "translate(-50%, -110%)" }}
            >
              <div className="font-semibold">{formatPrice(hovered.p)}</div>
              <div className="opacity-70">{formatTime(hovered.t)}</div>
            </div>
          )}
        </div>
      )}

      <p className="text-[10px] text-zinc-400 dark:text-zinc-500 mt-2 text-right">
        Live price from Jupiter &middot; updates every {POLL_INTERVAL_MS / 1000}s
      </p>
    </div>
  );
}
