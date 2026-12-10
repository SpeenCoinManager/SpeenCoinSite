// app/api/swap/quote/route.ts
import { NextResponse } from "next/server";
import { isRequestUnlocked } from "../../../portalAuth";
import { getQuote, getSpeenDecimals, SLIPPAGE_BPS, SOL_DECIMALS, type Side } from "../../../jupiter";
import { parseUnits } from "../../../txHelpers";

export async function POST(request: Request) {
  if (!isRequestUnlocked(request)) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  let side: Side, amount: string;
  try {
    ({ side, amount } = await request.json());
    if (side !== "BUY" && side !== "SELL") throw new Error();
    if (typeof amount !== "string") throw new Error();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  try {
    const speenDecimals = await getSpeenDecimals();
    const inDecimals = side === "BUY" ? SOL_DECIMALS : speenDecimals;
    const outDecimals = side === "BUY" ? speenDecimals : SOL_DECIMALS;

    const rawIn = parseUnits(amount, inDecimals);
    if (rawIn === null || rawIn <= BigInt(0)) {
      return NextResponse.json({ error: "Enter a valid amount." }, { status: 400 });
    }

    // Jupiter's own priceImpactPct is unreliable for a token this small (it reports
    // "1.0" or "-1" when it can't price SPEEN in USD). So measure it ourselves against
    // the price of a tiny 0.0001 SOL buy, which barely moves the pool. A tiny *buy* is
    // the reference for both sides because its output is in SPEEN, whose raw amounts
    // are huge and therefore precise (a tiny sell returns only a few lamports, too
    // coarse to compare against).
    const refSolIn = BigInt(100_000);
    const [quote, refQuote] = await Promise.all([getQuote(side, rawIn), getQuote("BUY", refSolIn).catch(() => null)]);

    let priceImpactPct: number | null = null;
    const refSpeenOut = refQuote ? BigInt(refQuote.outAmount) : BigInt(0);
    if (refSpeenOut > BigInt(0)) {
      const scale = BigInt(1_000_000);
      const out = BigInt(quote.outAmount);
      // Fraction of the reference rate this trade actually gets (1.0 = no impact).
      const ratio =
        side === "BUY"
          ? (out * refSolIn * scale) / (refSpeenOut * rawIn) // SPEEN per SOL vs reference
          : (out * refSpeenOut * scale) / (rawIn * refSolIn); // SOL per SPEEN vs reference
      priceImpactPct = Math.max(0, (1 - Number(ratio) / 1_000_000) * 100);
    }

    return NextResponse.json({ quote, inDecimals, outDecimals, priceImpactPct, slippageBps: SLIPPAGE_BPS });
  } catch (err) {
    const message = (err as Error).message || "Couldn't get a quote.";
    const friendly = /no route|could not find any route/i.test(message)
      ? "No trade route right now - the pool may be empty or the amount too small."
      : message;
    return NextResponse.json({ error: friendly }, { status: 502 });
  }
}
