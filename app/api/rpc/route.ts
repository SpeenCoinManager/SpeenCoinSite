// app/api/rpc/route.ts
import { NextResponse } from "next/server";

// Server-only - no NEXT_PUBLIC_ prefix, so this never reaches the client bundle.
const UPSTREAM_RPC_URL = process.env.SOLANA_RPC_URL?.replace(/['"]/g, "").trim() || "https://api.mainnet-beta.solana.com";

export async function POST(request: Request) {
  const body = await request.text();

  const upstreamResponse = await fetch(UPSTREAM_RPC_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
  });

  const data = await upstreamResponse.text();
  return new NextResponse(data, {
    status: upstreamResponse.status,
    headers: { "Content-Type": "application/json" },
  });
}
