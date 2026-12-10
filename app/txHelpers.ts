// app/txHelpers.ts
// Client-side helpers shared by Send (Portal.tsx) and Buy/Sell (SwapCard.tsx).
import { Connection } from "@solana/web3.js";

// Buffer isn't polyfilled in the browser, so base64 <-> bytes needs its own helpers here.
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

// Plain HTTP polling instead of Connection.confirmTransaction's WebSocket-subscription
// path - our RPC proxy (/api/rpc) is a stateless serverless function and can't relay
// a WebSocket connection, so a subscription-based confirm would never resolve.
export async function confirmTransactionByPolling(connection: Connection, signature: string, timeoutMs = 60000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const { value } = await connection.getSignatureStatuses([signature]);
    const status = value[0];
    if (status?.err) throw new Error(`Transaction failed: ${JSON.stringify(status.err)}`);
    if (status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized") return;
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  throw new Error("Transaction confirmation timed out. Check the explorer for the signature status.");
}

// SPEEN's raw amounts overflow JavaScript numbers (0.1 SOL buys ~2.8e16 raw units, past
// Number.MAX_SAFE_INTEGER), so amounts are always strings/BigInt - never Number - here.

// "1.5" with 9 decimals -> 1500000000n. Returns null for anything that isn't a plain
// non-negative decimal number.
export function parseUnits(value: string, decimals: number): bigint | null {
  const trimmed = value.trim();
  if (!/^\d*\.?\d*$/.test(trimmed) || trimmed === "" || trimmed === ".") return null;
  const [whole, fraction = ""] = trimmed.split(".");
  return BigInt((whole || "0") + fraction.padEnd(decimals, "0").slice(0, decimals));
}

// 1500000000n with 9 decimals -> "1.5" (with thousands separators on the whole part).
export function formatUnits(raw: bigint | string, decimals: number, maxFractionDigits = decimals): string {
  const value = BigInt(raw);
  const negative = value < BigInt(0);
  const abs = negative ? -value : value;
  const base = BigInt(10) ** BigInt(decimals);
  const whole = (abs / base).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const fraction = (abs % base).toString().padStart(decimals, "0").slice(0, maxFractionDigits).replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole}${fraction ? "." + fraction : ""}`;
}

// Dollar amounts from fractions of a cent up to thousands: "$1,234.56", "$0.12", "$0.0089".
export function formatUsd(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "$0.00";
  if (value >= 0.01) return "$" + value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return "$" + value.toPrecision(2).replace(/0+$/, "");
}
