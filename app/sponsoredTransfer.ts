// app/sponsoredTransfer.ts
// Server-only. Builds the transfer transaction from scratch on the server so the client
// never gets to hand us arbitrary instructions - the /submit route only ever co-signs a
// transaction that matches, byte-for-byte, what this same builder would produce from the
// same inputs. That equality check is the entire security boundary protecting the dev
// wallet's funds; nothing about "trusting" the client's transaction content is safe here.
import { Connection, Keypair, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage } from "@solana/web3.js";
import { createAssociatedTokenAccountInstruction, createTransferCheckedInstruction, getAssociatedTokenAddressSync, ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { TOKEN_2022_PROGRAM_ID, getCorrectAta, safePublicKey } from "./solanaHelpers";

const RENT_EXEMPT_MIN_LAMPORTS = 890880;
const ALLOWED_PROGRAM_IDS = new Set([
  SystemProgram.programId.toBase58(),
  TOKEN_PROGRAM_ID.toBase58(),
  TOKEN_2022_PROGRAM_ID.toBase58(),
  ASSOCIATED_TOKEN_PROGRAM_ID.toBase58(),
]);

export function getDevWalletKeypair(): Keypair {
  const raw = process.env.DEV_WALLET_SECRET_KEY;
  if (!raw) throw new Error("DEV_WALLET_SECRET_KEY is not configured.");
  let parsed: number[];
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("DEV_WALLET_SECRET_KEY is not valid JSON.");
  }
  return Keypair.fromSecretKey(Uint8Array.from(parsed));
}

export type SponsoredTransferParams = {
  senderAddress: string;
  recipientAddress: string;
  amount: string;
  transferType: "TOKEN" | "SOL";
};

export function parseSponsoredTransferParams(body: unknown): SponsoredTransferParams {
  const b = body as Partial<SponsoredTransferParams> | null;
  if (!b || typeof b !== "object") throw new Error("Invalid request body.");

  const { senderAddress, recipientAddress, amount, transferType } = b;
  if (typeof senderAddress !== "string" || !safePublicKey(senderAddress)) throw new Error("Invalid sender address.");
  if (typeof recipientAddress !== "string" || !safePublicKey(recipientAddress)) throw new Error("Invalid recipient address.");
  if (typeof amount !== "string" || !amount || isNaN(Number(amount)) || Number(amount) <= 0) throw new Error("Invalid amount.");
  if (transferType !== "TOKEN" && transferType !== "SOL") throw new Error("Invalid transfer type.");

  return { senderAddress, recipientAddress, amount, transferType };
}

const TOKEN_ACCOUNT_SIZE = 165;
const ACCOUNT_TYPE_TOKEN_ACCOUNT = 2; // Token-2022 extension marker byte at offset 165

// What kind of thing a pasted recipient address actually is. People copying addresses
// around easily grab the wrong one (a token account, or the coin's mint address), and
// on-chain those transfers "succeed" while the coins become permanently unreachable.
type RecipientKind =
  | { kind: "wallet"; exists: boolean }
  | { kind: "speenTokenAccount" }
  | { kind: "other" };

function classifyRecipient(
  info: { owner: PublicKey; data: Buffer } | null,
  mintPubkey: PublicKey,
  tokenProgramId: PublicKey
): RecipientKind {
  if (!info) return { kind: "wallet", exists: false };
  if (info.owner.equals(SystemProgram.programId) && info.data.length === 0) return { kind: "wallet", exists: true };

  const isTokenAccountLayout =
    info.data.length === TOKEN_ACCOUNT_SIZE ||
    (info.data.length > TOKEN_ACCOUNT_SIZE && info.data[TOKEN_ACCOUNT_SIZE] === ACCOUNT_TYPE_TOKEN_ACCOUNT);
  if (info.owner.equals(tokenProgramId) && isTokenAccountLayout && mintPubkey.equals(new PublicKey(info.data.subarray(0, 32)))) {
    return { kind: "speenTokenAccount" };
  }
  return { kind: "other" };
}

const NOT_A_WALLET_ERROR =
  "That address isn't a wallet (it looks like a token account or the coin's own address). Ask your friend for the \"Your Address\" shown at the top of their portal.";

// Builds the exact same TransactionMessage every time for the same (params, blockhash) -
// used both to hand the client an unsigned tx to sign, and to re-derive what to expect
// when the client hands a signed one back.
export async function buildSponsoredTransferMessage(
  connection: Connection,
  devWalletPubkey: PublicKey,
  mintPubkey: PublicKey,
  params: SponsoredTransferParams,
  blockhash: string
): Promise<TransactionMessage> {
  const senderPubKey = safePublicKey(params.senderAddress)!;
  const recipientPubKey = safePublicKey(params.recipientAddress)!;
  const instructions: TransactionInstruction[] = [];

  if (params.transferType === "SOL") {
    const lamportsToSend = Math.floor(parseFloat(params.amount) * 1e9);
    if (lamportsToSend <= 0) throw new Error("Invalid amount.");

    const recipient = classifyRecipient(await connection.getAccountInfo(recipientPubKey), mintPubkey, TOKEN_2022_PROGRAM_ID);
    if (recipient.kind !== "wallet") throw new Error(NOT_A_WALLET_ERROR);
    // A wallet holding 0 SOL can't be topped up with less than Solana's minimum balance -
    // the network rejects the transfer outright, with a cryptic error, if you try.
    if (!recipient.exists && lamportsToSend < RENT_EXEMPT_MIN_LAMPORTS) {
      throw new Error(`That wallet has no SOL yet, so the first SOL sent to it must be at least ${(RENT_EXEMPT_MIN_LAMPORTS / 1e9).toFixed(6)} SOL (Solana's minimum).`);
    }

    const senderBalance = await connection.getBalance(senderPubKey);
    const remaining = senderBalance - lamportsToSend;
    if (remaining < 0) {
      throw new Error(`Insufficient SOL. You have ${(senderBalance / 1e9).toFixed(5)} SOL, need ${(lamportsToSend / 1e9).toFixed(5)} SOL.`);
    }
    if (remaining > 0 && remaining < RENT_EXEMPT_MIN_LAMPORTS) {
      throw new Error(`Transfer would leave ${(remaining / 1e9).toFixed(5)} SOL behind, below the rent-exemption threshold.`);
    }

    instructions.push(SystemProgram.transfer({ fromPubkey: senderPubKey, toPubkey: recipientPubKey, lamports: lamportsToSend }));
  } else {
    const { ata: senderAta, programId } = await getCorrectAta(connection, mintPubkey, senderPubKey);

    let decimals = 2;
    let currentBalance = BigInt(0);
    try {
      const senderAtaAccount = await connection.getTokenAccountBalance(senderAta);
      decimals = senderAtaAccount.value.decimals ?? 2;
      currentBalance = BigInt(senderAtaAccount.value.amount);
    } catch {
      throw new Error("Sender does not have a token account for this coin yet.");
    }

    const parts = params.amount.split(".");
    const wholePart = parts[0] || "0";
    const decimalPart = (parts[1] || "").padEnd(decimals, "0").slice(0, decimals);
    const tokenAmount = BigInt(wholePart + decimalPart);
    if (tokenAmount <= BigInt(0)) throw new Error("Invalid amount.");
    if (currentBalance < tokenAmount) throw new Error("Insufficient token balance.");

    const recipient = classifyRecipient(await connection.getAccountInfo(recipientPubKey), mintPubkey, programId);
    if (recipient.kind === "other") throw new Error(NOT_A_WALLET_ERROR);

    // If they pasted someone's SPEEN token account, that account is exactly where the
    // coins belong - send straight to it. (Previously this derived a token account *of*
    // the token account, stranding the coins where no one could ever spend them.)
    const sendingToTokenAccount = recipient.kind === "speenTokenAccount";
    const destinationAta = sendingToTokenAccount
      ? recipientPubKey
      : getAssociatedTokenAddressSync(mintPubkey, recipientPubKey, true, programId, ASSOCIATED_TOKEN_PROGRAM_ID);
    const ataInfo = sendingToTokenAccount ? null : await connection.getAccountInfo(destinationAta);

    if (!sendingToTokenAccount && (!ataInfo || ataInfo.data.length === 0)) {
      // Dev wallet pays the one-time rent to create the recipient's token account.
      instructions.push(
        createAssociatedTokenAccountInstruction(devWalletPubkey, destinationAta, recipientPubKey, mintPubkey, programId, ASSOCIATED_TOKEN_PROGRAM_ID)
      );
    }

    // TransferChecked (not plain Transfer) so the transaction names the mint: that's what
    // makes every send show up on the coin's own explorer page, and the token program
    // itself rejects the transfer if the mint or decimals don't match.
    instructions.push(createTransferCheckedInstruction(senderAta, mintPubkey, destinationAta, senderPubKey, tokenAmount, decimals, [], programId));
  }

  // Belt-and-suspenders sanity check on top of the byte-equality check the caller does -
  // catches a bug in this builder itself invoking an unexpected program.
  for (const ix of instructions) {
    if (!ALLOWED_PROGRAM_IDS.has(ix.programId.toBase58())) {
      throw new Error(`Unexpected program in sponsored transaction: ${ix.programId.toBase58()}`);
    }
  }

  return new TransactionMessage({ payerKey: devWalletPubkey, recentBlockhash: blockhash, instructions });
}
