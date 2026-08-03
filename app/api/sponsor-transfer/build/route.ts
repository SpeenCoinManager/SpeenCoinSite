// app/api/sponsor-transfer/build/route.ts
import { NextResponse } from "next/server";
import { Connection, PublicKey, VersionedTransaction } from "@solana/web3.js";
import { buildSponsoredTransferMessage, getDevWalletKeypair, parseSponsoredTransferParams } from "../../../sponsoredTransfer";

const RAW_MINT = process.env.NEXT_PUBLIC_MINT_ADDRESS?.replace(/['"]/g, "").trim();
const UPSTREAM_RPC_URL = process.env.SOLANA_RPC_URL?.replace(/['"]/g, "").trim() || "https://api.mainnet-beta.solana.com";

export async function POST(request: Request) {
  // Gated behind the same passcode cookie as the rest of the app - not a rate limiter,
  // but it keeps this endpoint from being wide open to the entire internet.
  const cookieHeader = request.headers.get("cookie") || "";
  if (!cookieHeader.includes("portal_unlocked=granted")) {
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
