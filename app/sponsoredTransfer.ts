// app/sponsoredTransfer.ts
// Server-only. Builds the transfer transaction from scratch on the server so the client
// never gets to hand us arbitrary instructions - the /submit route only ever co-signs a
// transaction that matches, byte-for-byte, what this same builder would produce from the
// same inputs. That equality check is the entire security boundary protecting the dev
// wallet's funds; nothing about "trusting" the client's transaction content is safe here.
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { createAssociatedTokenAccountInstruction, createTransferCheckedInstruction, getAssociatedTokenAddressSync, ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { TOKEN_2022_PROGRAM_ID, getCorrectAta, safePublicKey } from "./solanaHelpers";

const RENT_EXEMPT_MIN_LAMPORTS = 890880;
// SPL Memo program (v2): attaches a short public text to a transaction. Passing the sender
// as a signer account makes the program verify that the sender signed it, so the memo
// provably came from them - useful for keeping track of agreements between friends.
export const MEMO_PROGRAM_ID = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
export const MAX_MEMO_BYTES = 200; // keeps the transaction well under Solana's 1232-byte limit

const ALLOWED_PROGRAM_IDS = new Set([
  MEMO_PROGRAM_ID.toBase58(),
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
  memo?: string; // optional, public, stored on-chain forever
};

export function parseSponsoredTransferParams(body: unknown): SponsoredTransferParams {
  const b = body as Partial<SponsoredTransferParams> | null;
  if (!b || typeof b !== "object") throw new Error("Invalid request body.");

  const { senderAddress, recipientAddress, amount, transferType } = b;
  let memo: string | undefined;
  if (b.memo !== undefined && b.memo !== null && b.memo !== "") {
    if (typeof b.memo !== "string") throw new Error("Invalid message.");
    memo = b.memo.trim();
    // Control characters (other than newlines) have no business in a memo and could make
    // explorers render it confusingly.
    if (/[\u0000-\u0009\u000B-\u001F\u007F]/.test(memo)) throw new Error("Message contains invalid characters.");
    if (Buffer.byteLength(memo, "utf8") > MAX_MEMO_BYTES) throw new Error(`Message is too long (max ${MAX_MEMO_BYTES} bytes).`);
    if (memo === "") memo = undefined;
  }
  if (typeof senderAddress !== "string" || !safePublicKey(senderAddress)) throw new Error("Invalid sender address.");
  if (typeof recipientAddress !== "string" || !safePublicKey(recipientAddress)) throw new Error("Invalid recipient address.");
  if (typeof amount !== "string" || !amount || isNaN(Number(amount)) || Number(amount) <= 0) throw new Error("Invalid amount.");
  if (transferType !== "TOKEN" && transferType !== "SOL") throw new Error("Invalid transfer type.");

  return { senderAddress, recipientAddress, amount, transferType, memo };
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

  if (params.memo) {
    instructions.push(
      new TransactionInstruction({
        programId: MEMO_PROGRAM_ID,
        keys: [{ pubkey: senderPubKey, isSigner: true, isWritable: false }],
        data: Buffer.from(params.memo, "utf8"),
      })
    );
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

// Wallets like Phantom edit a transaction before signing it: they add Compute Budget
// instructions (priority fee) and Lighthouse "guard" instructions (assertions that
// abort the transaction if balances change unexpectedly). Neither program can move
// funds. So rather than demanding byte-for-byte equality, which rejected every Phantom
// send, accept a signed transaction only if:
//   - the fee payer is still the dev wallet and the signers are exactly dev + sender,
//   - with Compute Budget and Lighthouse instructions set aside, the remaining
//     instructions are exactly the ones we built (same programs, accounts, data, order),
//   - the priority fee the dev wallet would pay is capped,
//   - no added instruction can make the dev wallet pay (Lighthouse assertions may *read*
//     it), and there are no lookup tables.
// Returns null if the transaction is acceptable, or the reason it isn't.
const LIGHTHOUSE_PROGRAM_ID = new PublicKey("L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95");
// Lighthouse instruction numbers: 0 MemoryWrite, 1 MemoryClose, 2-17 assertions
// (AssertAccountData, ..., AssertAccountInfo = 5, AssertTokenAccount = 9, AssertSysvarClock = 15,
// ...). Phantom's guards seen on-chain use 2, 5, 9 and 15.
const LIGHTHOUSE_FIRST_ASSERTION = 2;
const LIGHTHOUSE_LAST_ASSERTION = 17;
const MAX_PRIORITY_FEE_LAMPORTS = BigInt(100_000); // 0.0001 SOL
const DEFAULT_COMPUTE_UNITS_PER_INSTRUCTION = 200_000;

export function checkSignedSponsoredTransfer(
  incomingTx: VersionedTransaction,
  expected: TransactionMessage,
  devWalletPubkey: PublicKey,
  senderPubkey: PublicKey
): string | null {
  const message = incomingTx.message;
  if (message.addressTableLookups.length > 0) return "it uses address lookup tables";

  const signers = message.staticAccountKeys.slice(0, message.header.numRequiredSignatures);
  const expectedSigners = devWalletPubkey.equals(senderPubkey) ? [devWalletPubkey] : [devWalletPubkey, senderPubkey];
  if (signers.length !== expectedSigners.length || !expectedSigners.every((k) => signers.some((s) => s.equals(k)))) {
    return "its signers changed";
  }

  const decompiled = TransactionMessage.decompile(message);
  if (!decompiled.payerKey.equals(devWalletPubkey)) return "its fee payer changed";
  if (decompiled.recentBlockhash !== expected.recentBlockhash) return "its blockhash changed";

  const core: TransactionInstruction[] = [];
  let computeUnitPrice = BigInt(0); // micro-lamports per compute unit
  let computeUnitLimit: number | null = null;

  for (const ix of decompiled.instructions) {
    if (ix.programId.equals(ComputeBudgetProgram.programId)) {
      const kind = ix.data[0];
      if (kind === 2 && ix.data.length >= 5) computeUnitLimit = ix.data.readUInt32LE(1);
      else if (kind === 3 && ix.data.length >= 9) computeUnitPrice = ix.data.readBigUInt64LE(1);
      else if (kind !== 1 && kind !== 4) return "it has an unknown compute budget instruction";
      continue;
    }
    if (ix.programId.equals(LIGHTHOUSE_PROGRAM_ID)) {
      // Phantom guards the fee payer's balance too, and on a sponsored send the fee payer is
      // the dev wallet (it shows up when the dev wallet pays to create the recipient's token
      // account). Lighthouse's assertion instructions only read accounts and abort the
      // transaction if a check fails, so they're fine. Its memory instructions (MemoryWrite = 0,
      // MemoryClose = 1) take a payer, so those, or anything unrecognised, must not touch the
      // dev wallet.
      const kind = ix.data[0];
      const isAssertion = kind !== undefined && kind >= LIGHTHOUSE_FIRST_ASSERTION && kind <= LIGHTHOUSE_LAST_ASSERTION;
      if (!isAssertion && ix.keys.some((k) => k.pubkey.equals(devWalletPubkey))) {
        return "a wallet guard instruction could make the sponsor wallet pay";
      }
      continue;
    }
    core.push(ix);
  }

  if (core.length !== expected.instructions.length) return "instructions were added or removed";
  for (let i = 0; i < core.length; i++) {
    const got = core[i];
    const want = expected.instructions[i];
    const sameAccounts = got.keys.length === want.keys.length && got.keys.every((k, j) => k.pubkey.equals(want.keys[j].pubkey));
    if (!got.programId.equals(want.programId) || !sameAccounts || !Buffer.from(got.data).equals(Buffer.from(want.data))) {
      return `instruction ${i + 1} was changed`;
    }
  }

  // Priority fee = price (micro-lamports/CU) x limit / 1e6. Without an explicit limit the
  // runtime allows 200k CU per non-compute-budget instruction.
  const nonBudgetInstructions = decompiled.instructions.filter((ix) => !ix.programId.equals(ComputeBudgetProgram.programId)).length;
  const limit = BigInt(computeUnitLimit ?? DEFAULT_COMPUTE_UNITS_PER_INSTRUCTION * nonBudgetInstructions);
  const priorityFeeLamports = (computeUnitPrice * limit + BigInt(999_999)) / BigInt(1_000_000);
  if (priorityFeeLamports > MAX_PRIORITY_FEE_LAMPORTS) return "the wallet set too high a priority fee";

  return null;
}
