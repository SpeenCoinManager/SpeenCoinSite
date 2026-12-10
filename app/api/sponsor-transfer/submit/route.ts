// app/api/sponsor-transfer/submit/route.ts
import { NextResponse } from "next/server";
import { Connection, PublicKey, VersionedTransaction } from "@solana/web3.js";
import { buildSponsoredTransferMessage, checkSignedSponsoredTransfer, getDevWalletKeypair, parseSponsoredTransferParams } from "../../../sponsoredTransfer";
import { isRequestUnlocked } from "../../../portalAuth";

const RAW_MINT = process.env.NEXT_PUBLIC_MINT_ADDRESS?.replace(/['"]/g, "").trim();
const UPSTREAM_RPC_URL = process.env.SOLANA_RPC_URL?.replace(/['"]/g, "").trim() || "https://api.mainnet-beta.solana.com";

export async function POST(request: Request) {
  // Same server-signed cookie check as /build (see app/portalAuth.ts).
  if (!isRequestUnlocked(request)) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  if (!RAW_MINT) {
    return NextResponse.json({ error: "NEXT_PUBLIC_MINT_ADDRESS is not configured." }, { status: 500 });
  }

  let body: { transaction?: string };
  let params;
  try {
    body = await request.json();
    params = parseSponsoredTransferParams(body);
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message || "Invalid request." }, { status: 400 });
  }

  if (typeof body.transaction !== "string") {
    return NextResponse.json({ error: "Missing signed transaction." }, { status: 400 });
  }

  try {
    const devKeypair = getDevWalletKeypair();
    const incomingTx = VersionedTransaction.deserialize(Buffer.from(body.transaction, "base64"));
    const blockhash = incomingTx.message.recentBlockhash;

    const connection = new Connection(UPSTREAM_RPC_URL, "confirmed");
    const expectedMessage = await buildSponsoredTransferMessage(connection, devKeypair.publicKey, new PublicKey(RAW_MINT), params, blockhash);
    // This is the security boundary protecting the dev wallet: only co-sign a transaction
    // whose transfers are exactly what we would have built ourselves from these exact,
    // server-validated params. Wallet-added fee/guard instructions are tolerated within
    // strict limits (see checkSignedSponsoredTransfer); anything else is refused.
    const problem = checkSignedSponsoredTransfer(incomingTx, expectedMessage, devKeypair.publicKey, new PublicKey(params.senderAddress));
    if (problem) {
      console.warn("Refusing sponsored transfer:", problem);
      return NextResponse.json({ error: `Transaction does not match the expected transfer (${problem}).` }, { status: 400 });
    }

    incomingTx.sign([devKeypair]);

    const signature = await connection.sendRawTransaction(incomingTx.serialize(), {
      skipPreflight: false,
      preflightCommitment: "confirmed",
    });

    return NextResponse.json({ signature });
  } catch (err) {
    console.error("Sponsor submit error:", err);
    return NextResponse.json({ error: (err as Error).message || "Failed to submit transaction." }, { status: 400 });
  }
}
