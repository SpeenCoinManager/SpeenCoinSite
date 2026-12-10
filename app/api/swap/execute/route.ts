// app/api/swap/execute/route.ts
// Hands a trade the user's wallet has already signed to Jupiter Ultra, which broadcasts it
// and reports the result. Nothing here signs anything; the dev wallet isn't involved.
import { NextResponse } from "next/server";
import { isRequestUnlocked } from "../../../portalAuth";
import { executeOrder } from "../../../jupiter";

export async function POST(request: Request) {
  if (!isRequestUnlocked(request)) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  let signedTransaction: unknown, requestId: unknown;
  try {
    ({ signedTransaction, requestId } = await request.json());
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  if (
    typeof signedTransaction !== "string" ||
    signedTransaction.length > 4000 ||
    !/^[A-Za-z0-9+/]+=*$/.test(signedTransaction) ||
    typeof requestId !== "string" ||
    !/^[A-Za-z0-9-]{1,100}$/.test(requestId)
  ) {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  try {
    const result = await executeOrder(signedTransaction, requestId);
    if (result.status !== "Success") {
      return NextResponse.json(
        { error: result.error || "The trade didn't go through.", signature: result.signature ?? null },
        { status: 422 }
      );
    }
    return NextResponse.json({ signature: result.signature, outputAmountResult: result.outputAmountResult ?? null });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message || "Couldn't send the trade." }, { status: 502 });
  }
}
