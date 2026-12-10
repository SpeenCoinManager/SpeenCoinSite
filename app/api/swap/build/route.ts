// app/api/swap/build/route.ts
// Turns a quote into an unsigned transaction for the *user's own* wallet to sign and pay
// for. The dev wallet is never involved here: unlike Send, we can't byte-check a
// Jupiter-built transaction, so we never co-sign one.
import { NextResponse } from "next/server";
import { isRequestUnlocked } from "../../../portalAuth";
import { getSwapTransaction, mintsForSide, type JupiterQuote } from "../../../jupiter";
import { safePublicKey } from "../../../solanaHelpers";

export async function POST(request: Request) {
  if (!isRequestUnlocked(request)) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  let quote: JupiterQuote, userPublicKey: string;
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
  const isAllowedPair =
    quote &&
    typeof quote === "object" &&
    ((quote.inputMint === buy.inputMint && quote.outputMint === buy.outputMint) ||
      (quote.inputMint === sell.inputMint && quote.outputMint === sell.outputMint));
  if (!isAllowedPair) {
    return NextResponse.json({ error: "Only SOL <-> SPEEN trades are supported." }, { status: 400 });
  }

  try {
    const transaction = await getSwapTransaction(quote, userPublicKey);
    return NextResponse.json({ transaction });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message || "Couldn't build the trade." }, { status: 502 });
  }
}
