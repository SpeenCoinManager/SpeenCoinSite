// app/api/swap/build/route.ts
// Gets a fresh Jupiter Ultra order for the *user's own* wallet to sign and pay for. The dev
// wallet is never involved here: unlike Send, we can't verify a Jupiter-built transaction
// instruction by instruction, so we never co-sign one.
import { NextResponse } from "next/server";
import { isRequestUnlocked } from "../../../portalAuth";
import { getQuote, mintsForSide, type Side } from "../../../jupiter";
import { safePublicKey } from "../../../solanaHelpers";

export async function POST(request: Request) {
  if (!isRequestUnlocked(request)) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  let quote: { inputMint?: unknown; outputMint?: unknown; inAmount?: unknown }, userPublicKey: unknown;
  try {
    ({ quote, userPublicKey } = await request.json());
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  if (typeof userPublicKey !== "string" || !safePublicKey(userPublicKey)) {
    return NextResponse.json({ error: "Invalid wallet address." }, { status: 400 });
  }

  // Only ever the SOL <-> SPEEN pair, so this route can't be used to swap anything else.
  const buy = mintsForSide("BUY");
  const sell = mintsForSide("SELL");
  let side: Side | null = null;
  if (quote && typeof quote === "object") {
    if (quote.inputMint === buy.inputMint && quote.outputMint === buy.outputMint) side = "BUY";
    if (quote.inputMint === sell.inputMint && quote.outputMint === sell.outputMint) side = "SELL";
  }
  if (!side) {
    return NextResponse.json({ error: "Only SOL <-> SPEEN trades are supported." }, { status: 400 });
  }
  if (typeof quote.inAmount !== "string" || !/^[1-9]\d{0,30}$/.test(quote.inAmount)) {
    return NextResponse.json({ error: "Invalid amount." }, { status: 400 });
  }

  try {
    const order = await getQuote(side, BigInt(quote.inAmount), userPublicKey);
    if (!order.transaction || !order.requestId) throw new Error("Jupiter didn't return a transaction.");
    if (order.taker !== userPublicKey) throw new Error("Jupiter returned a trade for a different wallet.");
    return NextResponse.json({
      transaction: order.transaction,
      requestId: order.requestId,
      outAmount: order.outAmount,
      otherAmountThreshold: order.otherAmountThreshold,
    });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message || "Couldn't build the trade." }, { status: 502 });
  }
}
