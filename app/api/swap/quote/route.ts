// app/api/swap/quote/route.ts
// Live quote for the Buy/Sell card. Two modes:
//   IN  - "I pay this much": a normal quote for that input amount.
//   OUT - "I want to get this much": Jupiter Ultra only quotes by input amount, so we find
//         the input that gets the target by re-quoting a few times (solveForOutput below).
// The result is always an exact-input quote, so building and sending the trade is the
// same either way; the output in OUT mode lands within about half a percent of the target.
import { NextResponse } from "next/server";
import { isRequestUnlocked } from "../../../portalAuth";
import { getQuote, getReferenceQuote, getSpeenDecimals, REF_SOL_IN, SOL_DECIMALS, type JupiterQuote, type Side } from "../../../jupiter";
import { parseUnits } from "../../../txHelpers";
import { safePublicKey } from "../../../solanaHelpers";

type Mode = "IN" | "OUT";

// Reference trade for price impact and first guesses: a tiny 0.0001 SOL buy (REF_SOL_IN),
// which barely moves the pool. A *buy* is the reference for both sides because its output
// is in SPEEN, whose raw amounts are huge and therefore precise (a tiny sell returns only a
// few lamports, too coarse to compare against).

class TooBigError extends Error {}

// Find an input amount whose quote gets at least `target` out, without overshooting by
// much. The pool's output grows a bit slower than its input (each bit moves the price), so
// scaling the input by target/out and repeating converges in a few steps.
async function solveForOutput(side: Side, target: bigint, refSpeenOut: bigint, maxIn: bigint): Promise<bigint> {
  const thousand = BigInt(1000);
  let x = side === "BUY" ? (target * REF_SOL_IN) / refSpeenOut : (target * refSpeenOut) / REF_SOL_IN;
  if (x < BigInt(1)) x = BigInt(1);
  let best: bigint | null = null; // smallest input seen that reaches the target

  for (let i = 0; i < 7; i++) {
    if (x > maxIn) throw new TooBigError();
    const out = BigInt((await getQuote(side, x)).outAmount);
    if (out >= target) {
      if (best === null || x < best) best = x;
      if (out * thousand <= target * BigInt(1005)) return x; // within 0.5% of the target
    }
    // Aim 0.2% above the target so rounding doesn't leave us just short.
    let next = out > BigInt(0) ? (x * target * BigInt(1002) + out * thousand - BigInt(1)) / (out * thousand) : x * BigInt(2);
    if (best !== null && next >= best) next = (x + best) / BigInt(2); // stay between known points
    if (next === x) next = out >= target ? x : x + BigInt(1);
    if (next === x) break;
    x = next;
  }
  if (best !== null) return best;
  throw new TooBigError();
}

export async function POST(request: Request) {
  if (!isRequestUnlocked(request)) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  let side: Side, amount: string, userPublicKey: unknown, mode: Mode;
  try {
    const body = await request.json();
    ({ side, amount, userPublicKey } = body);
    mode = body.mode === "OUT" ? "OUT" : "IN";
    if (side !== "BUY" && side !== "SELL") throw new Error();
    if (typeof amount !== "string") throw new Error();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  const speenDecimals = await getSpeenDecimals().catch(() => 2);
  const inDecimals = side === "BUY" ? SOL_DECIMALS : speenDecimals;
  const outDecimals = side === "BUY" ? speenDecimals : SOL_DECIMALS;
  const outSymbol = side === "BUY" ? "SPEEN" : "SOL";

  const typed = parseUnits(amount, mode === "IN" ? inDecimals : outDecimals);
  if (typed === null || typed <= BigInt(0)) {
    return NextResponse.json({ error: "Enter a valid amount." }, { status: 400 });
  }

  try {
    const refQuote = await getReferenceQuote().catch(() => null);
    const refSpeenOut = refQuote ? BigInt(refQuote.outAmount) : BigInt(0);

    let rawIn = typed;
    if (mode === "OUT") {
      if (refSpeenOut <= BigInt(0)) throw new Error("Couldn't get the current price. Try again in a moment.");
      // Caps that no friend could hit: 1,000 SOL in, or the whole SPEEN supply in.
      const maxIn = side === "BUY" ? BigInt(1000) * BigInt(10) ** BigInt(SOL_DECIMALS) : BigInt(10) ** BigInt(15 + speenDecimals);
      rawIn = await solveForOutput(side, typed, refSpeenOut, maxIn);
    }

    // With the user's wallet as taker, Ultra quotes its real slippage ("guaranteed at least").
    // If the wallet can't afford the amount Ultra refuses, so fall back to a plain price check
    // (the card blocks amounts over the balance anyway).
    const taker = typeof userPublicKey === "string" && safePublicKey(userPublicKey) ? userPublicKey : undefined;
    let fullQuote: JupiterQuote;
    try {
      fullQuote = await getQuote(side, rawIn, taker);
    } catch (err) {
      if (!taker || !/insufficient/i.test((err as Error).message)) throw err;
      fullQuote = await getQuote(side, rawIn);
    }
    // The transaction in a taker quote isn't used: /api/swap/build fetches a fresh one.
    const { transaction: _unused, ...quote } = fullQuote;
    void _unused;

    let priceImpactPct: number | null = null;
    if (refSpeenOut > BigInt(0)) {
      const scale = BigInt(1_000_000);
      const out = BigInt(quote.outAmount);
      // Fraction of the reference rate this trade actually gets (1.0 = no impact).
      const ratio =
        side === "BUY"
          ? (out * REF_SOL_IN * scale) / (refSpeenOut * rawIn) // SPEEN per SOL vs reference
          : (out * refSpeenOut * scale) / (rawIn * REF_SOL_IN); // SOL per SPEEN vs reference
      priceImpactPct = Math.max(0, (1 - Number(ratio) / 1_000_000) * 100);
    }

    return NextResponse.json({
      quote,
      mode,
      inDecimals,
      outDecimals,
      priceImpactPct,
      slippageBps: Number(quote.slippageBps) || 0,
    });
  } catch (err) {
    if (err instanceof TooBigError) {
      return NextResponse.json(
        { error: `The pool doesn't have that much ${outSymbol} to give. Try a smaller amount.` },
        { status: 422 }
      );
    }
    const message = (err as Error).message || "Couldn't get a quote.";
    if (!/no routes? found|could not find any route|failed to get quotes/i.test(message)) {
      return NextResponse.json({ error: message }, { status: 502 });
    }
    // Almost always a sell too small to be worth even 1 lamport (the smallest unit of
    // SOL) - 1 million SPEEN is worth less than that. Suggest a minimum from the current
    // price: enough SPEEN to get ~100 lamports back.
    if (side === "SELL") {
      try {
        const ref = await getReferenceQuote();
        const minRaw = (BigInt(ref.outAmount) * BigInt(100)) / REF_SOL_IN;
        const minWhole = minRaw / BigInt(10) ** BigInt(speenDecimals);
        // Round up to a leading digit followed by zeros, e.g. 693,371,617 -> 700,000,000.
        const digits = minWhole.toString().length;
        const unit = BigInt(10) ** BigInt(Math.max(0, digits - 1));
        const nice = ((minWhole + unit - BigInt(1)) / unit) * unit;
        const pretty = nice.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
        const hint =
          mode === "OUT"
            ? "That's less SOL than the smallest trade can return."
            : "That's too little SPEEN to sell: it's worth less than the smallest bit of SOL.";
        return NextResponse.json({ error: `${hint} Try selling at least ${pretty} SPEEN.` }, { status: 422 });
      } catch {
        // fall through to the generic message
      }
    }
    if (mode === "OUT") {
      // Asking to get more than the pool can give (the search ran past what it holds).
      return NextResponse.json({ error: `The pool doesn't have that much ${outSymbol} to give. Try a smaller amount.` }, { status: 422 });
    }
    return NextResponse.json({ error: "Jupiter couldn't find a way to make this trade right now. Try a different amount." }, { status: 422 });
  }
}
