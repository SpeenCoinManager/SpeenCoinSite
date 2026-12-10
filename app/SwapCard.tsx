// app/SwapCard.tsx
// Buy/Sell SPEEN through Jupiter's Ultra API (see app/jupiter.ts). The amount can be typed
// in either coin: what you pay ("IN") or what you want to get ("OUT"), e.g. "buy exactly
// 1 trillion SPEEN" or "sell enough SPEEN to get 0.001 SOL". Replaces the embedded Jupiter Terminal widget,
// which broke on SPEEN's huge raw amounts (past JavaScript's safe-integer limit). Every
// amount here stays a string/BigInt end to end. The user's own wallet signs and pays for
// trades - the dev wallet is never involved.
"use client";

import { useEffect, useRef, useState } from "react";
import { Connection, VersionedTransaction } from "@solana/web3.js";
import { getRpcProxyUrl } from "./rpcProxy";
import { base64ToBytes, bytesToBase64, confirmTransactionByPolling, formatUnits, parseUnits } from "./txHelpers";

type Side = "BUY" | "SELL";
type Coin = "SOL" | "SPEEN";

type QuoteData = {
  quote: { inAmount: string; outAmount: string; otherAmountThreshold: string; inputMint: string; outputMint: string };
  inDecimals: number;
  outDecimals: number;
  priceImpactPct: number | null;
  slippageBps: number;
  mode: "IN" | "OUT";
};

type SwapWallet = {
  address: string;
  signTransaction: (input: { transaction: Uint8Array }) => Promise<{ signedTransaction: Uint8Array }>;
};

const SOL_DECIMALS = 9;
const SPEEN_DECIMALS = 2;
// Leave room for network + priority fees and, on a first buy, the one-time ~0.002 SOL
// that sets up the wallet's SPEEN account.
const BUY_SOL_RESERVE = "0.003";
const MIN_SOL_FOR_FEES = "0.0001";
const HIGH_IMPACT_PCT = 25;
const QUOTE_DEBOUNCE_MS = 500;

function friendlyTradeError(err: unknown): string {
  const message = (err as Error)?.message || String(err);
  if (/reject|cancel|denied|closed/i.test(message)) return "Cancelled.";
  if (/0x1771|6001|slippage/i.test(message)) return "The price moved too much before your trade went through. Get a new quote and try again.";
  if (/blockhash|expired|block height exceeded/i.test(message)) return "That took too long to approve. Please try again.";
  if (/insufficient (funds|lamports)/i.test(message)) return "Not enough SOL to cover this trade plus fees.";
  return message;
}

export default function SwapCard({
  wallet,
  solBalance,
  tokenBalance,
  onTraded,
}: {
  wallet: SwapWallet;
  solBalance: string | null;
  tokenBalance: string | null;
  onTraded: () => void;
}) {
  const [side, setSide] = useState<Side>("BUY");
  const [amount, setAmount] = useState("");
  // Which coin the typed amount is in: the coin you pay (the default) or the coin you get.
  const [amountCoin, setAmountCoin] = useState<Coin>("SOL");
  // Each quote result is tagged with the exact side+amount it was fetched for, so a
  // quote can never be shown (or traded on) for a different amount than it priced.
  const [quoteResult, setQuoteResult] = useState<{ key: string; data?: QuoteData; error?: string } | null>(null);
  // Bumped after each trade so re-typing the same amount fetches a fresh price.
  const [quoteNonce, setQuoteNonce] = useState(0);
  const [isTrading, setIsTrading] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [lastSignature, setLastSignature] = useState<string | null>(null);
  const quoteRequestId = useRef(0);

  const inSymbol = side === "BUY" ? "SOL" : "SPEEN";
  const outSymbol = side === "BUY" ? "SPEEN" : "SOL";
  // IN: the typed amount is what you pay. OUT: it's what you want to get.
  const mode: "IN" | "OUT" = amountCoin === inSymbol ? "IN" : "OUT";
  const amountDecimals = amountCoin === "SOL" ? SOL_DECIMALS : SPEEN_DECIMALS;

  // Balances arrive as display strings ("0.0779", "492363322286605.76") - parse them into
  // raw units so every comparison below is exact BigInt math.
  const rawSol = solBalance !== null ? parseUnits(solBalance, SOL_DECIMALS) : null;
  const rawSpeen = tokenBalance !== null ? parseUnits(tokenBalance, SPEEN_DECIMALS) : null;
  const rawTyped = amount ? parseUnits(amount, amountDecimals) : null;

  const quoteKey = `${side}:${mode}:${amount}:${quoteNonce}`;
  const wantsQuote = rawTyped !== null && rawTyped > BigInt(0);
  const quoteData = quoteResult?.key === quoteKey ? quoteResult.data ?? null : null;
  const quoteError = quoteResult?.key === quoteKey ? quoteResult.error ?? null : null;
  const isQuoting = wantsQuote && quoteResult?.key !== quoteKey;

  // What you'd pay: the typed amount, or (when typing what you get) the quote's input.
  const rawAmount: bigint | null = mode === "IN" ? rawTyped : quoteData ? BigInt(quoteData.quote.inAmount) : null;

  let blockReason: string | null = null;
  let softWarning: string | null = null;
  if (amount && (rawTyped === null || rawTyped <= BigInt(0))) {
    blockReason = "Enter a valid amount.";
  } else if (rawAmount !== null && side === "BUY" && rawSol !== null) {
    if (rawAmount > rawSol) blockReason = mode === "IN" ? `You only have ${solBalance} SOL.` : `That costs more than your ${solBalance} SOL.`;
    else if (rawAmount > rawSol - parseUnits(BUY_SOL_RESERVE, SOL_DECIMALS)!) softWarning = `Leave about ${BUY_SOL_RESERVE} SOL for fees, or the trade may fail.`;
  } else if (rawAmount !== null && side === "SELL") {
    if (rawSpeen !== null && rawAmount > rawSpeen)
      blockReason = mode === "IN" ? `You only have ${tokenBalance} SPEEN.` : `That takes more than your ${tokenBalance} SPEEN.`;
    else if (rawSol !== null && rawSol < parseUnits(MIN_SOL_FOR_FEES, SOL_DECIMALS)!)
      blockReason = "You need a tiny bit of SOL (about 0.001) to pay the network fee. Ask a friend to send you some.";
  }

  // Debounced live quote as the user types.
  useEffect(() => {
    if (!wantsQuote) return;

    const requestId = ++quoteRequestId.current;
    const key = quoteKey;
    const timer = setTimeout(async () => {
      try {
        const res = await fetch("/api/swap/quote", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ side, mode, amount, userPublicKey: wallet.address }),
        });
        const data = await res.json();
        if (requestId !== quoteRequestId.current) return; // a newer request superseded this one
        if (!res.ok) throw new Error(data.error || "Couldn't get a quote.");
        setQuoteResult({ key, data });
      } catch (err) {
        if (requestId === quoteRequestId.current) setQuoteResult({ key, error: (err as Error).message });
      }
    }, QUOTE_DEBOUNCE_MS);

    return () => clearTimeout(timer);
    // quoteKey already encodes side + mode + amount + nonce; wantsQuote is derived from them.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quoteKey]);

  const setMax = () => {
    if (side === "SELL" && tokenBalance !== null) {
      setAmount(tokenBalance);
    } else if (side === "BUY" && rawSol !== null) {
      const spendable = rawSol - parseUnits(BUY_SOL_RESERVE, SOL_DECIMALS)!;
      setAmount(spendable > BigInt(0) ? formatUnits(spendable, SOL_DECIMALS).replace(/,/g, "") : "0");
    }
  };

  const handleTrade = async () => {
    if (!quoteData || blockReason) return;
    setIsTrading(true);
    setLastSignature(null);
    try {
      setStatus("Preparing trade...");
      const buildRes = await fetch("/api/swap/build", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ quote: quoteData.quote, userPublicKey: wallet.address }),
      });
      const buildData = await buildRes.json();
      if (!buildRes.ok) throw new Error(buildData.error || "Couldn't prepare the trade.");

      const unsignedTx = VersionedTransaction.deserialize(base64ToBytes(buildData.transaction));

      setStatus("Approve the trade in your wallet...");
      const { signedTransaction } = await wallet.signTransaction({ transaction: unsignedTx.serialize() });

      // Jupiter Ultra broadcasts the signed trade and waits until it lands (or fails).
      setStatus("Sending...");
      const execRes = await fetch("/api/swap/execute", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ signedTransaction: bytesToBase64(signedTransaction), requestId: buildData.requestId }),
      });
      const execData = await execRes.json();
      if (!execRes.ok) throw new Error(execData.error || "The trade didn't go through.");
      const signature: string = execData.signature;

      setStatus("Confirming...");
      const connection = new Connection(getRpcProxyUrl(), "confirmed");
      await confirmTransactionByPolling(connection, signature);

      const received: string = execData.outputAmountResult || buildData.outAmount || quoteData.quote.outAmount;
      setStatus(
        side === "BUY"
          ? `Bought ${formatUnits(received, quoteData.outDecimals, 0)} SPEEN!`
          : `Sold for ${formatUnits(received, quoteData.outDecimals, 9)} SOL!`
      );
      setLastSignature(signature);
      setAmount("");
      setQuoteNonce((n) => n + 1);
      onTraded();
    } catch (err) {
      console.error("Trade error:", err);
      setStatus(`Error: ${friendlyTradeError(err)}`);
    } finally {
      setIsTrading(false);
    }
  };

  const impact = quoteData?.priceImpactPct ?? null;
  const isHighImpact = impact !== null && impact > HIGH_IMPACT_PCT;
  const outDisplayDigits = side === "BUY" ? 0 : 9;
  const inDisplayDigits = side === "BUY" ? 9 : 0;

  return (
    <div className="p-4 sm:p-5 bg-white dark:bg-zinc-900 rounded-xl border border-zinc-200 dark:border-zinc-700 flex flex-col gap-4">
      <div className="flex gap-2">
        {(["BUY", "SELL"] as const).map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => {
              setSide(s);
              setAmountCoin(s === "BUY" ? "SOL" : "SPEEN"); // start each side in "you pay" mode
              setAmount("");
              setStatus(null);
              setLastSignature(null);
            }}
            className={`flex-1 py-2 text-sm font-semibold rounded-lg border transition-colors ${
              side === s
                ? s === "BUY"
                  ? "bg-emerald-600 text-white border-emerald-600"
                  : "bg-rose-600 text-white border-rose-600"
                : "bg-zinc-100 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 border-zinc-300 dark:border-zinc-700"
            }`}
          >
            {s === "BUY" ? "Buy SPEEN" : "Sell SPEEN"}
          </button>
        ))}
      </div>

      <div>
        <div className="flex items-center justify-between mb-1.5 gap-2">
          <div className="flex items-center gap-1.5 text-xs text-zinc-500 dark:text-zinc-400">
            <span>Amount in</span>
            <div className="flex rounded-md border border-zinc-300 dark:border-zinc-700 overflow-hidden">
              {(["SOL", "SPEEN"] as const).map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => {
                    if (c === amountCoin) return;
                    setAmountCoin(c);
                    setAmount("");
                    setStatus(null);
                  }}
                  className={`px-2 py-0.5 font-semibold ${
                    amountCoin === c ? "bg-indigo-600 text-white" : "bg-transparent text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                  }`}
                >
                  {c}
                </button>
              ))}
            </div>
          </div>
          {mode === "IN" ? (
            <button type="button" onClick={setMax} className="text-xs text-indigo-600 dark:text-indigo-400 hover:underline font-medium text-right">
              Balance: {side === "BUY" ? `${solBalance ?? "…"} SOL` : `${tokenBalance ?? "…"} SPEEN`} · Max
            </button>
          ) : (
            <span className="text-xs text-zinc-500 dark:text-zinc-400 text-right">
              Balance: {side === "BUY" ? `${solBalance ?? "…"} SOL` : `${tokenBalance ?? "…"} SPEEN`}
            </span>
          )}
        </div>
        <label className="block text-xs font-medium text-zinc-500 dark:text-zinc-400 mb-1">
          {mode === "IN" ? `You pay` : `You get`}
          {mode === "OUT" && <span className="font-normal"> (about; within ~0.5%)</span>}
        </label>
        <div className="flex items-center rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-black overflow-hidden">
          <input
            type="text"
            inputMode="decimal"
            placeholder="0.0"
            value={amount}
            onChange={(e) => {
              setAmount(e.target.value.replace(/,/g, ""));
              setStatus(null);
            }}
            className="flex-1 min-w-0 p-3 text-lg bg-transparent text-zinc-900 dark:text-zinc-100 outline-none"
          />
          <span className="px-3 text-sm font-semibold text-zinc-600 dark:text-zinc-300">{amountCoin}</span>
        </div>
      </div>

      <div className="rounded-lg bg-zinc-50 dark:bg-zinc-800/60 border border-zinc-200 dark:border-zinc-700 p-3 text-sm">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-xs font-medium text-zinc-500 dark:text-zinc-400">{mode === "IN" ? "You get ≈" : "You pay ≈"}</span>
          <span className="font-bold text-zinc-900 dark:text-zinc-100 break-all text-right">
            {isQuoting
              ? "…"
              : !quoteData
                ? `— ${mode === "IN" ? outSymbol : inSymbol}`
                : mode === "IN"
                  ? `${formatUnits(quoteData.quote.outAmount, quoteData.outDecimals, outDisplayDigits)} ${outSymbol}`
                  : `${formatUnits(quoteData.quote.inAmount, quoteData.inDecimals, inDisplayDigits)} ${inSymbol}`}
          </span>
        </div>
        {mode === "OUT" && quoteData && !isQuoting && (
          <div className="mt-1 flex items-baseline justify-between gap-2 text-xs text-zinc-500 dark:text-zinc-400">
            <span>You get ≈</span>
            <span className="text-right break-all">
              {formatUnits(quoteData.quote.outAmount, quoteData.outDecimals, outDisplayDigits)} {outSymbol}
            </span>
          </div>
        )}
        {quoteData && !isQuoting && (
          <div className="mt-2 flex flex-col gap-1 text-xs text-zinc-500 dark:text-zinc-400">
            <div className="flex justify-between gap-2">
              <span>Guaranteed at least</span>
              <span className="text-right break-all">
                {formatUnits(quoteData.quote.otherAmountThreshold, quoteData.outDecimals, outDisplayDigits)} {outSymbol}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span>Price impact</span>
              <span className={isHighImpact ? "text-rose-600 dark:text-rose-400 font-semibold" : ""}>
                {impact === null ? "unknown" : impact < 0.01 ? "< 0.01%" : `${impact.toFixed(2)}%`}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span>Max slippage</span>
              <span>{quoteData.slippageBps > 0 ? `${quoteData.slippageBps / 100}%` : "auto"}</span>
            </div>
          </div>
        )}
        {quoteError && <p className="mt-2 text-xs text-rose-600 dark:text-rose-400">{quoteError}</p>}
      </div>

      {isHighImpact && (
        <p className="text-xs rounded-lg p-2.5 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 text-amber-800 dark:text-amber-300">
          Heads up: this trade moves the price by about {impact!.toFixed(0)}%. The SPEEN pool is tiny, so a smaller amount gets you a much better rate.
        </p>
      )}
      {blockReason && <p className="text-xs text-rose-600 dark:text-rose-400">{blockReason}</p>}
      {!blockReason && softWarning && <p className="text-xs text-amber-700 dark:text-amber-400">{softWarning}</p>}

      <button
        type="button"
        onClick={handleTrade}
        disabled={!quoteData || isQuoting || isTrading || Boolean(blockReason)}
        className={`w-full py-3 text-white font-semibold text-sm rounded-lg transition-colors disabled:bg-zinc-400 disabled:cursor-not-allowed ${
          side === "BUY" ? "bg-emerald-600 hover:bg-emerald-700" : "bg-rose-600 hover:bg-rose-700"
        }`}
      >
        {isTrading ? "Working..." : side === "BUY" ? "Buy SPEEN" : "Sell SPEEN"}
      </button>

      {status && (
        <p className="text-xs text-center text-zinc-600 dark:text-zinc-400 break-all">
          {status}{" "}
          {lastSignature && (
            <a href={`https://explorer.solana.com/tx/${lastSignature}`} target="_blank" rel="noreferrer" className="text-indigo-600 dark:text-indigo-400 hover:underline font-medium">
              View on explorer ↗
            </a>
          )}
        </p>
      )}

      <p className="text-[11px] text-zinc-400 dark:text-zinc-500">
        You pay a tiny network fee (under 0.0001 SOL). Your first buy also sets up your SPEEN account (about 0.002 SOL, one time only).
      </p>
    </div>
  );
}
