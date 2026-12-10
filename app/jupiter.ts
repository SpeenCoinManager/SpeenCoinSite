// app/jupiter.ts
// Server-only. Thin wrapper over Jupiter's Ultra API, limited to the SOL <-> SPEEN pair so
// our routes can't be used as a general-purpose Jupiter proxy.
//
// Why Ultra: in Dec 2026 Jupiter's older Swap API (/swap/v1) started refusing SPEEN with
// "TOKEN_NOT_TRADABLE" (too little liquidity for its listing filter), while Ultra still
// routes through our Meteora pool. Ultra picks its own slippage (~1%) and takes a 0.1% fee.
// Flow: /order (quote; with a taker it also returns the transaction + requestId) ->
// the user's wallet signs -> /execute (Jupiter sends it and reports the result).
import { Connection, PublicKey } from "@solana/web3.js";

export const SOL_MINT = "So11111111111111111111111111111111111111112";
export const SOL_DECIMALS = 9;

const SPEEN_MINT = process.env.NEXT_PUBLIC_MINT_ADDRESS?.replace(/['"]/g, "").trim() || "";
const UPSTREAM_RPC_URL = process.env.SOLANA_RPC_URL?.replace(/['"]/g, "").trim() || "https://api.mainnet-beta.solana.com";

// Jupiter's free "lite" API needs no key. If they ever start requiring one, set
// JUPITER_API_KEY in Vercel (server-only - never NEXT_PUBLIC_) and this switches over.
const JUPITER_API_KEY = process.env.JUPITER_API_KEY?.trim();
const JUPITER_BASE = JUPITER_API_KEY ? "https://api.jup.ag/ultra/v1" : "https://lite-api.jup.ag/ultra/v1";

export type Side = "BUY" | "SELL";

export function getSpeenMint(): string {
  if (!SPEEN_MINT) throw new Error("NEXT_PUBLIC_MINT_ADDRESS is not configured.");
  return SPEEN_MINT;
}

let cachedSpeenDecimals: number | null = null;
export async function getSpeenDecimals(): Promise<number> {
  if (cachedSpeenDecimals !== null) return cachedSpeenDecimals;
  const connection = new Connection(UPSTREAM_RPC_URL, "confirmed");
  const supply = await connection.getTokenSupply(new PublicKey(getSpeenMint()));
  cachedSpeenDecimals = supply.value.decimals;
  return cachedSpeenDecimals;
}

export function mintsForSide(side: Side): { inputMint: string; outputMint: string } {
  const speen = getSpeenMint();
  return side === "BUY" ? { inputMint: SOL_MINT, outputMint: speen } : { inputMint: speen, outputMint: SOL_MINT };
}

async function jupiterFetch(path: string, init?: RequestInit): Promise<unknown> {
  const doFetch = () =>
    fetch(`${JUPITER_BASE}${path}`, {
      ...init,
      headers: { ...(init?.headers || {}), ...(JUPITER_API_KEY ? { "x-api-key": JUPITER_API_KEY } : {}) },
      cache: "no-store",
    });
  // The free API rate-limits bursts (HTTP 429); "amount to get" quotes take several calls,
  // so wait and retry a couple of times before giving up.
  let res = await doFetch();
  for (const waitMs of [800, 2000]) {
    if (res.status !== 429) break;
    await new Promise((resolve) => setTimeout(resolve, waitMs));
    res = await doFetch();
  }
  if (res.status === 429) throw new Error("Jupiter is busy right now. Wait a few seconds and try again.");
  const text = await res.text();
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`Jupiter returned an unexpected response (HTTP ${res.status}).`);
  }
  if (!res.ok || (data && typeof data === "object" && "error" in data)) {
    const message = (data as { error?: string })?.error;
    throw new Error(message ? `Jupiter: ${message}` : `Jupiter request failed (HTTP ${res.status}).`);
  }
  return data;
}

export type JupiterQuote = {
  inputMint: string;
  outputMint: string;
  inAmount: string;
  outAmount: string;
  otherAmountThreshold: string;
  slippageBps: number;
  taker?: string | null;
  transaction?: string | null;
  requestId: string;
  [key: string]: unknown;
};

// A quote. With a taker (the user's wallet) Ultra also sets slippage and returns the
// ready-to-sign transaction; without one it's a price check only.
export async function getQuote(side: Side, rawAmount: bigint, taker?: string): Promise<JupiterQuote> {
  const { inputMint, outputMint } = mintsForSide(side);
  const params = new URLSearchParams({ inputMint, outputMint, amount: rawAmount.toString() });
  if (taker) params.set("taker", taker);
  return (await jupiterFetch(`/order?${params}`)) as JupiterQuote;
}

// The price of a tiny 0.0001 SOL buy, used as the pool's "current price" by the quote and
// price routes. Cached briefly so typing in the Buy/Sell card doesn't refetch it every time.
export const REF_SOL_IN = BigInt(100_000);
let refCache: { at: number; promise: Promise<JupiterQuote> } | null = null;
export function getReferenceQuote(): Promise<JupiterQuote> {
  if (!refCache || Date.now() - refCache.at > 20_000) {
    const promise = getQuote("BUY", REF_SOL_IN);
    refCache = { at: Date.now(), promise };
    promise.catch(() => {
      if (refCache?.promise === promise) refCache = null;
    });
  }
  return refCache.promise;
}

export type ExecuteResult = {
  status: "Success" | "Failed";
  signature?: string;
  error?: string;
  code?: number;
  inputAmountResult?: string;
  outputAmountResult?: string;
};

// Jupiter broadcasts the signed transaction and waits for the result.
export async function executeOrder(signedTransaction: string, requestId: string): Promise<ExecuteResult> {
  const res = await fetch(`${JUPITER_BASE}/execute`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(JUPITER_API_KEY ? { "x-api-key": JUPITER_API_KEY } : {}) },
    body: JSON.stringify({ signedTransaction, requestId }),
    cache: "no-store",
  });
  const data = (await res.json().catch(() => null)) as ExecuteResult | null;
  if (!data || typeof data !== "object") throw new Error(`Jupiter returned an unexpected response (HTTP ${res.status}).`);
  return data;
}
