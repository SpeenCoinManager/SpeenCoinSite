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
    if (!/no routes? found|could not find any route/i.test(message)) {
      return NextResponse.json({ error: message }, { status: 502 });
    }
    // Almost always a sell too small to be worth even 1 lamport (the smallest unit of
    // SOL) - 1 million SPEEN is worth less than that. Suggest a minimum from the current
    // price: enough SPEEN to get ~100 lamports back.
    if (side === "SELL") {
      try {
        const refSolIn = BigInt(100_000);
        const ref = await getQuote("BUY", refSolIn);
        const speenDecimals = await getSpeenDecimals();
        const minRaw = (BigInt(ref.outAmount) * BigInt(100)) / refSolIn;
        const minWhole = minRaw / BigInt(10) ** BigInt(speenDecimals);
        // Round up to a leading digit followed by zeros, e.g. 693,371,617 -> 700,000,000.
        const digits = minWhole.toString().length;
        const unit = BigInt(10) ** BigInt(Math.max(0, digits - 1));
        const nice = ((minWhole + unit - BigInt(1)) / unit) * unit;
        const pretty = nice.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
        return NextResponse.json(
          { error: `That's too little SPEEN to sell: it's worth less than the smallest bit of SOL. Try at least ${pretty} SPEEN.` },
          { status: 422 }
        );
      } catch {
        // fall through to the generic message
      }
    }
    return NextResponse.json({ error: "Jupiter couldn't find a way to make this trade right now. Try a different amount." }, { status: 422 });
  }
}
