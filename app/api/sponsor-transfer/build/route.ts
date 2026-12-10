// app/api/sponsor-transfer/build/route.ts
import { NextResponse } from "next/server";
import { Connection, PublicKey, VersionedTransaction } from "@solana/web3.js";
import { buildSponsoredTransferMessage, getDevWalletKeypair, parseSponsoredTransferParams } from "../../../sponsoredTransfer";
import { isRequestUnlocked } from "../../../portalAuth";

const RAW_MINT = process.env.NEXT_PUBLIC_MINT_ADDRESS?.replace(/['"]/g, "").trim();
const UPSTREAM_RPC_URL = process.env.SOLANA_RPC_URL?.replace(/['"]/g, "").trim() || "https://api.mainnet-beta.solana.com";

export async function POST(request: Request) {
  // Requires the server-signed unlock cookie (see app/portalAuth.ts) - a hand-set
  // cookie no longer gets through, so strangers can't spend the dev wallet's SOL.
  if (!isRequestUnlocked(request)) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  if (!RAW_MINT) {
    return NextResponse.json({ error: "NEXT_PUBLIC_MINT_ADDRESS is not configured." }, { status: 500 });
  }

  let params;
  try {
    params = parseSponsoredTransferParams(await request.json());
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }

  try {
    const devKeypair = getDevWalletKeypair();
    const connection = new Connection(UPSTREAM_RPC_URL, "confirmed");
    const { blockhash } = await connection.getLatestBlockhash("confirmed");

    const message = await buildSponsoredTransferMessage(connection, devKeypair.publicKey, new PublicKey(RAW_MINT), params, blockhash);
    const transaction = new VersionedTransaction(message.compileToV0Message());

    return NextResponse.json({ transaction: Buffer.from(transaction.serialize()).toString("base64") });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message || "Failed to build transaction." }, { status: 400 });
  }
}
