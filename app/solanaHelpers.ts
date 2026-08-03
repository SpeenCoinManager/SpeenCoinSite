// app/solanaHelpers.ts
// Shared between client code (Portal.tsx) and server routes (app/api/sponsor-transfer/*) -
// takes a Connection so each side can point it at whatever endpoint is appropriate for it.
import { Connection, PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID } from "@solana/spl-token";

export const TOKEN_2022_PROGRAM_ID = new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");

export const safePublicKey = (address: string | undefined | null): PublicKey | null => {
  if (!address) return null;
  try {
    return new PublicKey(address.trim());
  } catch {
    return null;
  }
};

// Calculates the exact ATA for either standard SPL Token or Token-2022.
export async function getCorrectAta(
  connection: Connection,
  mintPubKey: PublicKey,
  walletPubKey: PublicKey
): Promise<{ ata: PublicKey; programId: PublicKey }> {
  let programId = TOKEN_PROGRAM_ID;

  try {
    const mintInfo = await connection.getAccountInfo(mintPubKey);
    if (mintInfo && (mintInfo.owner.equals(TOKEN_PROGRAM_ID) || mintInfo.owner.equals(TOKEN_2022_PROGRAM_ID))) {
      programId = mintInfo.owner;
    }
  } catch (e) {
    console.warn("Could not query mint owner, defaulting to standard SPL Token ID:", e);
  }

  const ata = getAssociatedTokenAddressSync(mintPubKey, walletPubKey, true, programId, ASSOCIATED_TOKEN_PROGRAM_ID);
  return { ata, programId };
}
