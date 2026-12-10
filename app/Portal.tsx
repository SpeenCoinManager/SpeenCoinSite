// app/Portal.tsx
"use client";

import { usePrivy, useLogin } from "@privy-io/react-auth";
import { useWallets, useCreateWallet, useExportWallet } from "@privy-io/react-auth/solana";
import Image from "next/image";
import { useEffect, useState, useCallback } from "react";
import { Connection, VersionedTransaction } from "@solana/web3.js";
import PriceChart from "./PriceChart";
import { getRpcProxyUrl } from "./rpcProxy";
import { safePublicKey, getCorrectAta } from "./solanaHelpers";

declare global {
  interface Window {
    Jupiter: any;
  }
}

// Clean and sanitize env vars
const RAW_MINT = process.env.NEXT_PUBLIC_MINT_ADDRESS?.replace(/['"]/g, "").trim();
// Routed through /api/rpc so the real (keyed) RPC URL never reaches the browser.
const SOLANA_RPC_URL = getRpcProxyUrl();

// Buffer isn't polyfilled in the browser, so base64 <-> bytes needs its own helpers here.
function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

// Privy's Solana wallet only exposes signMessage/signTransaction/signAndSendTransaction,
// each taking and returning raw bytes (not web3.js Transaction objects) - so every
// caller needs to serialize before signing and deserialize after.
async function signVersionedTx(
  wallet: { signTransaction: (input: { transaction: Uint8Array }) => Promise<{ signedTransaction: Uint8Array }> },
  tx: VersionedTransaction
): Promise<VersionedTransaction> {
  const { signedTransaction } = await wallet.signTransaction({ transaction: tx.serialize() });
  return VersionedTransaction.deserialize(signedTransaction);
}

// Plain HTTP polling instead of Connection.confirmTransaction's WebSocket-subscription
// path - our RPC proxy (/api/rpc) is a stateless serverless function and can't relay
// a WebSocket connection, so a subscription-based confirm would never resolve.
async function confirmTransactionByPolling(connection: Connection, signature: string, timeoutMs = 60000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const { value } = await connection.getSignatureStatuses([signature]);
    const status = value[0];
    if (status?.err) throw new Error(`Transaction failed: ${JSON.stringify(status.err)}`);
    if (status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized") return;
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  throw new Error("Transaction confirmation timed out. Check the explorer for the signature status.");
}

export default function Portal() {
  const { logout, authenticated, user, ready: privyReady, error: privyInitError } = usePrivy();
  const { ready, wallets } = useWallets();
  const { createWallet } = useCreateWallet();
  const { exportWallet } = useExportWallet();

  // Prefer a wallet the user actually connected themselves (e.g. Phantom) over Privy's
  // own embedded wallet, in case both ever end up in this list - see isEmbeddedWallet.
  const activeWallet = wallets.find((w) => !isEmbeddedWallet(w)) ?? wallets[0];

  // Privy's own embedded wallet implementation exposes `isPrivyWallet` on the underlying
  // standard-wallet object; external wallets (Phantom, Solflare, etc.) never have it set.
  // Not part of the public SolanaStandardWallet type, so this reads it defensively.
  function isEmbeddedWallet(w: (typeof wallets)[number]): boolean {
    return Boolean((w?.standardWallet as { isPrivyWallet?: boolean } | undefined)?.isPrivyWallet);
  }

  // Only Privy's own embedded wallet can be exported (Privy holds that key) - an
  // externally-connected wallet like Phantom already has its key in the user's own hands.
  const canExportActiveWallet = Boolean(activeWallet) && isEmbeddedWallet(activeWallet);

  // Authoritative signal from Privy's own backend for "does this user have a linked
  // Solana wallet at all" - used to gate embedded-wallet creation below. The live
  // `wallets` array can lag behind an external wallet's connection handshake, so relying
  // on `!activeWallet` alone risked creating a redundant embedded wallet for a user who
  // already had one connected, and then picking the wrong one as the active wallet.
  const hasLinkedSolanaWallet = user?.linkedAccounts?.some(
    (acc) => acc.type === "wallet" && acc.chainType === "solana"
  ) ?? false;

  const [loginError, setLoginError] = useState<string | null>(null);
  const { login } = useLogin({
    onError: (error) => {
      console.error("Privy login failed:", error);
      setLoginError(`Login failed: ${error}. Try refreshing the page, or try a different browser.`);
    },
  });

  const [isCreatingWallet, setIsCreatingWallet] = useState(false);
  const [walletCreationError, setWalletCreationError] = useState<string | null>(null);

  const [copiedAddress, setCopiedAddress] = useState(false);

  // Balance States
  const [solBalance, setSolBalance] = useState<string | null>(null);
  const [tokenBalance, setTokenBalance] = useState<string | null>(null);
  const [isLoadingBalances, setIsLoadingBalances] = useState<boolean>(false);
  const [configError, setConfigError] = useState<string | null>(null);

  const [recipient, setRecipient] = useState("");
  const [amount, setAmount] = useState("");
  const [transferType, setTransferType] = useState<"TOKEN" | "SOL">("TOKEN");
  const [isSending, setIsSending] = useState(false);
  const [txStatus, setTxStatus] = useState<string | null>(null);

  const [showWelcomeBonus, setShowWelcomeBonus] = useState(false);

  // Tracks whether window.Jupiter.init() has actually been called, so the wallet-sync
  // effect below never races ahead of Terminal's own instance existing to receive it.
  const [isJupiterInitialized, setIsJupiterInitialized] = useState(false);

  const fetchBalances = useCallback(async () => {
    if (!activeWallet?.address) return;

    const walletPubKey = safePublicKey(activeWallet.address);
    const mintPubKey = safePublicKey(RAW_MINT);

    if (!mintPubKey) {
      setConfigError("Invalid or missing NEXT_PUBLIC_MINT_ADDRESS in .env.local");
      return;
    } else {
      setConfigError(null);
    }

    if (!walletPubKey) return;

    try {
      setIsLoadingBalances(true);
      const connection = new Connection(SOLANA_RPC_URL, "confirmed");

      try {
        const lamports = await connection.getBalance(walletPubKey);
        setSolBalance((lamports / 1e9).toFixed(4));
      } catch (e) {
        console.warn("Failed to fetch SOL balance:", e);
        setSolBalance("0.0000");
      }

      const { ata: derivedAta } = await getCorrectAta(connection, mintPubKey, walletPubKey);

      try {
        const ataBalanceInfo = await connection.getTokenAccountBalance(derivedAta);
        setTokenBalance(ataBalanceInfo.value.uiAmountString || "0");
      } catch {
        try {
          const parsedAccounts = await connection.getParsedTokenAccountsByOwner(
            walletPubKey,
            { mint: mintPubKey },
            "confirmed"
          );

          if (parsedAccounts.value.length > 0) {
            const acc = parsedAccounts.value[0];
            setTokenBalance(acc.account.data.parsed.info.tokenAmount.uiAmountString || "0");
          } else {
            setTokenBalance("0");
          }
        } catch {
          setTokenBalance("0");
        }
      }
    } catch (err: any) {
      console.error("General error in fetchBalances:", err);
      setConfigError(err.message || "Failed to derive token account.");
    } finally {
      setIsLoadingBalances(false);
    }
  }, [activeWallet]);

  useEffect(() => {
    if (activeWallet?.address) {
      fetchBalances();
    }
  }, [activeWallet, fetchBalances]);

  // Explicitly create the embedded wallet ourselves rather than relying on Privy's
  // createOnLogin config alone - that setting can be gated by the app's Privy Dashboard
  // config too, so a logged-in user with no wallet could otherwise wait forever.
  useEffect(() => {
    if (!ready || !authenticated || activeWallet || isCreatingWallet) return;
    // Trust the server-confirmed linked-accounts list over the live `wallets` array here -
    // an external wallet (e.g. Phantom) can be linked before it shows up in `wallets`,
    // and creating a redundant embedded wallet in that window is what caused wrong
    // addresses to surface for users who already had a wallet connected.
    if (hasLinkedSolanaWallet) return;

    setIsCreatingWallet(true);
    setWalletCreationError(null);
    createWallet()
      .catch((err: any) => {
        // Harmless race: the wallet already exists server-side, but our local `wallets`
        // list hasn't synced yet. It'll show up on its own - nothing to report here.
        if (err?.message?.includes("already has an embedded wallet")) return;

        console.error("Failed to create embedded wallet:", err);
        setWalletCreationError(err?.message || "Failed to create a wallet. Please refresh and try again.");
      })
      .finally(() => setIsCreatingWallet(false));
  }, [ready, authenticated, activeWallet, isCreatingWallet, createWallet, hasLinkedSolanaWallet]);

  // Show the welcome bonus popup only for wallets that have never been funded - checked
  // against actual on-chain balance rather than just "seen before", so it reflects
  // whether the wallet has actually been used, not just this browser's history.
  useEffect(() => {
    if (!ready || !activeWallet?.address) return;
    if (solBalance === null || tokenBalance === null) return; // wait for balances to load

    const SEEN_WALLETS_KEY = "speen_seen_wallets";
    let seenWallets: string[] = [];
    try {
      seenWallets = JSON.parse(localStorage.getItem(SEEN_WALLETS_KEY) || "[]");
    } catch {
      seenWallets = [];
    }

    if (seenWallets.includes(activeWallet.address)) return;

    try {
      localStorage.setItem(SEEN_WALLETS_KEY, JSON.stringify([...seenWallets, activeWallet.address]));
    } catch {
      // storage full or unavailable - this check may run again next visit, which is harmless
    }

    const isUnfunded = parseFloat(solBalance) === 0 && parseFloat(tokenBalance) === 0;
    if (isUnfunded) {
      setShowWelcomeBonus(true);
    }
  }, [ready, activeWallet?.address, solBalance, tokenBalance]);

  // FIX: Jupiter terminal initialization with Data-Length check
  useEffect(() => {
    if (!authenticated) return;

    setIsJupiterInitialized(false);

    let timer: NodeJS.Timeout;
    let isCancelled = false;

    const initJupiter = async () => {
      let safeOutputMint = undefined;

      if (RAW_MINT) {
        try {
          const connection = new Connection(SOLANA_RPC_URL, "confirmed");
          const mintKey = safePublicKey(RAW_MINT);
          if (mintKey) {
            const info = await connection.getAccountInfo(mintKey);
            // CRITICAL CHECK: Ensure account has data before Jupiter tries to decode it
            if (info && info.data.length > 0) {
              safeOutputMint = RAW_MINT;
            } else {
              console.warn("Mint account has 0 bytes of data. Withholding from Jupiter to prevent Codec crash.");
            }
          }
        } catch (err) {
          console.error("Mint validation error:", err);
        }
      }

      if (isCancelled) return;

      const startJup = () => {
        if (typeof window !== "undefined" && window.Jupiter) {
          try {
            window.Jupiter.init({
              displayMode: "integrated",
              integratedTargetId: "integrated-terminal",
              endpoint: SOLANA_RPC_URL,
              strictTokenList: false,
              enableWalletPassthrough: true,
              // Called if Terminal's own UI ever needs a connect action - our wallet is
              // already connected via Privy by the time this would fire, so this is a
              // fallback rather than the primary connect path.
              onRequestConnectWallet: () => {
                if (!authenticated) login();
              },
              connectionProps: {
                commitment: "confirmed",
                skipPreflight: true,
              },
              formProps: {
                initialInputMint: "So11111111111111111111111111111111111111112",
                initialOutputMint: safeOutputMint,
              },
            });
            setIsJupiterInitialized(true);
          } catch (err) {
            console.error("Jupiter initialization failed:", err);
          }
        } else {
          timer = setTimeout(startJup, 250);
        }
      };

      startJup();
    };

    initJupiter();

    return () => {
      isCancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [authenticated, login]);

  // Sync Privy wallet with Jupiter Terminal. Gated on isJupiterInitialized (set once
  // window.Jupiter.init() has actually been called) plus its own retry loop, because
  // window.Jupiter.syncProps can exist as a function before Terminal's own instance has
  // finished mounting - calling it too early is a silent no-op, and since this effect's
  // own dependencies (ready/activeWallet) often stabilize before Jupiter's script even
  // finishes loading, without a retry the sync could simply never happen.
  useEffect(() => {
    const pubKey = safePublicKey(activeWallet?.address);
    if (!isJupiterInitialized || !ready || !pubKey) return;

    let isCancelled = false;
    let timer: NodeJS.Timeout;

    const trySync = () => {
      if (isCancelled) return;
      if (typeof window === "undefined" || !window.Jupiter?.syncProps) {
        timer = setTimeout(trySync, 250);
        return;
      }

      try {
        const walletAdapter = {
          name: "Privy Wallet",
          url: "https://privy.io",
          icon: "https://privy.io/favicon.ico",
          publicKey: pubKey,
          connecting: false,
          connected: true,
          readyState: "Installed", // Added standard state requirement
          sendTransaction: async (tx: VersionedTransaction, conn: Connection, opts: any) => {
            const signedTx = await signVersionedTx(activeWallet, tx);
            return conn.sendRawTransaction(signedTx.serialize(), opts);
          },
          signTransaction: async (tx: VersionedTransaction) => signVersionedTx(activeWallet, tx),
          signAllTransactions: async (txs: VersionedTransaction[]) =>
            Promise.all(txs.map((tx) => signVersionedTx(activeWallet, tx))),
          signMessage: async (msg: Uint8Array) => {
            const { signature } = await activeWallet.signMessage({ message: msg });
            return signature;
          },
          connect: async () => {},
          disconnect: async () => {},
        };

        const walletEntry = { adapter: walletAdapter, readyState: "Installed" };

        // Terminal expects the full `WalletContextState` shape from
        // @solana/wallet-adapter-react, not just the fields our own code happens to use -
        // a partial object (missing autoConnect/wallets/select/connect/disconnect) left
        // Terminal's own UI unable to recognize the wallet as connected.
        window.Jupiter.syncProps({
          passthroughWalletContextState: {
            autoConnect: true,
            wallets: [walletEntry],
            wallet: walletEntry,
            publicKey: pubKey,
            connected: true,
            connecting: false,
            disconnecting: false,
            select: () => {},
            connect: async () => {},
            disconnect: async () => {},
            sendTransaction: walletAdapter.sendTransaction,
            signTransaction: walletAdapter.signTransaction,
            signAllTransactions: walletAdapter.signAllTransactions,
            signMessage: walletAdapter.signMessage,
            signIn: undefined,
          },
        });
      } catch (err) {
        console.error("Failed to sync Privy wallet with Jupiter:", err);
      }
    };

    trySync();

    return () => {
      isCancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [isJupiterInitialized, ready, activeWallet]);

  const handleTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    
    if (!ready || !activeWallet?.address) return setTxStatus("Error: Wallet not connected.");
    if (!safePublicKey(recipient)) return setTxStatus("Error: Invalid recipient address.");
    if (!amount || isNaN(Number(amount)) || Number(amount) <= 0) return setTxStatus("Error: Enter a valid amount.");

    // The dev wallet sponsors both the network fee and any one-time token-account rent -
    // the server builds the whole transaction (see app/sponsoredTransfer.ts); we only sign.
    const sponsorParams = {
      senderAddress: activeWallet.address,
      recipientAddress: recipient,
      amount,
      transferType,
    };

    try {
      setIsSending(true);
      setTxStatus("Building transaction...");

      const buildRes = await fetch("/api/sponsor-transfer/build", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(sponsorParams),
      });
      const buildData = await buildRes.json();
      if (!buildRes.ok) throw new Error(buildData.error || "Failed to build transaction.");

      const unsignedTx = VersionedTransaction.deserialize(base64ToBytes(buildData.transaction));

      setTxStatus("Awaiting wallet signature...");
      const { signedTransaction } = await activeWallet.signTransaction({ transaction: unsignedTx.serialize() });

      setTxStatus("Submitting transaction...");
      const submitRes = await fetch("/api/sponsor-transfer/submit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...sponsorParams, transaction: bytesToBase64(signedTransaction) }),
      });
      const submitData = await submitRes.json();
      if (!submitRes.ok) throw new Error(submitData.error || "Failed to submit transaction.");

      const signature: string = submitData.signature;

      setTxStatus("Confirming transaction...");
      const connection = new Connection(SOLANA_RPC_URL, "confirmed");
      await confirmTransactionByPolling(connection, signature);

      setTxStatus(`Success! Hash: ${signature.slice(0, 8)}...${signature.slice(-8)}`);
      setRecipient("");
      setAmount("");

      fetchBalances();
    } catch (err: any) {
      console.error("Transfer error:", err);
      setTxStatus(`Error: ${err.message || "Transaction failed"}`);
    } finally {
      setIsSending(false);
    }
  };

  return (
    <div className="min-h-screen bg-zinc-50 dark:bg-black font-sans">
      <div className="max-w-screen-2xl mx-auto p-4 sm:p-6 lg:p-10">
        <header className="flex flex-wrap items-center justify-between gap-4 mb-8">
          <div className="flex items-center gap-3">
            <Image className="dark:invert" src="/next.svg" alt="Next.js logo" width={80} height={16} priority />
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-black dark:text-zinc-50">Speen Coin Portal</h1>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">Official site to use Speen Coin!</p>
            </div>
          </div>

          {authenticated && (
            <div className="flex items-center gap-4">
              <p className="text-sm font-medium text-zinc-700 dark:text-zinc-300">
                Welcome, {user?.discord?.username || user?.google?.name || user?.email?.address || 'User'}!
              </p>
              <button onClick={logout} className="text-sm text-zinc-500 hover:text-red-600 dark:text-zinc-400 font-medium transition-colors">
                Log Out
              </button>
            </div>
          )}
        </header>

        {configError && (
          <div className="mb-6 p-3 bg-red-100 dark:bg-red-950 border border-red-300 dark:border-red-800 text-red-700 dark:text-red-200 text-xs rounded-xl text-center font-mono">
            {configError}
          </div>
        )}

        {!authenticated ? (
          <div className="flex items-center justify-center py-24">
            <div className="w-full max-w-sm text-center p-8 bg-white dark:bg-zinc-900 rounded-2xl shadow-xl border border-zinc-200 dark:border-zinc-700">
              <p className="text-sm text-zinc-600 dark:text-zinc-400 mb-6">Log in to access your wallet and start trading.</p>
              <button
                onClick={login}
                disabled={!privyReady}
                className="w-full py-3 px-4 bg-indigo-600 hover:bg-indigo-700 disabled:bg-zinc-400 disabled:cursor-not-allowed text-white font-medium rounded-xl transition-colors shadow-sm"
              >
                {privyReady ? "Log in to Start" : "Loading..."}
              </button>
              {(loginError || privyInitError) && (
                <p className="mt-4 text-xs text-red-600 dark:text-red-400">
                  {loginError || `Couldn't load login: ${privyInitError?.message}`}
                </p>
              )}
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
            <div className="lg:col-span-1 flex flex-col gap-6">
              {ready && activeWallet && (
                <div className="grid grid-cols-2 gap-3">
                  <div className="bg-white dark:bg-zinc-900 p-3 rounded-xl border border-zinc-200 dark:border-zinc-700 text-center">
                    <p className="text-[10px] text-zinc-500 uppercase tracking-wider font-semibold">SOL Balance</p>
                    <p className="text-base font-bold text-zinc-900 dark:text-zinc-100 mt-0.5">
                      {isLoadingBalances ? "..." : solBalance !== null ? `${solBalance} SOL` : "0 SOL"}
                    </p>
                  </div>

                  <div className="bg-indigo-50 dark:bg-indigo-950/50 p-3 rounded-xl border border-indigo-100 dark:border-indigo-900 text-center">
                    <p className="text-[10px] text-indigo-600 dark:text-indigo-400 uppercase tracking-wider font-semibold">Speen Coins</p>
                    <p className="text-base font-bold text-indigo-900 dark:text-indigo-200 mt-0.5">
                      {isLoadingBalances ? "..." : tokenBalance !== null ? tokenBalance : "0"}
                    </p>
                  </div>
                </div>
              )}

              <div className="text-left bg-white dark:bg-zinc-900 p-4 rounded-lg border border-zinc-200 dark:border-zinc-700 flex flex-col gap-3">
                <div>
                  <p className="text-xs text-zinc-500 font-medium uppercase tracking-wider mb-1">
                    Your Address
                  </p>
                  {!ready ? (
                    <p className="text-xs text-zinc-400">Checking wallets...</p>
                  ) : activeWallet ? (
                    <div>
                      <code className="text-xs break-all text-zinc-800 dark:text-zinc-200 font-mono bg-zinc-50 dark:bg-black p-2 rounded border border-zinc-100 dark:border-zinc-800 block">
                        {activeWallet.address}
                      </code>
                      <div className="flex items-center justify-between gap-2 mt-1.5">
                        <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                          Share this to receive SPEEN or SOL.
                        </p>
                        <button
                          onClick={async () => {
                            try {
                              await navigator.clipboard.writeText(activeWallet.address);
                              setCopiedAddress(true);
                              setTimeout(() => setCopiedAddress(false), 2000);
                            } catch {
                              // clipboard blocked - the address is still selectable above
                            }
                          }}
                          className="text-xs text-indigo-600 dark:text-indigo-400 hover:underline font-medium shrink-0"
                        >
                          {copiedAddress ? "✓ Copied" : "Copy"}
                        </button>
                      </div>
                    </div>
                  ) : walletCreationError ? (
                    <div>
                      <p className="text-xs text-red-500">{walletCreationError}</p>
                      <button
                        onClick={() => {
                          setWalletCreationError(null);
                          setIsCreatingWallet(false);
                        }}
                        className="text-xs text-indigo-600 dark:text-indigo-400 hover:underline mt-1"
                      >
                        ↻ Retry
                      </button>
                    </div>
                  ) : (
                    <p className="text-xs text-amber-600 animate-pulse">Generating wallet...</p>
                  )}
                </div>

                <div className="flex items-center justify-between">
                  {canExportActiveWallet ? (
                    <button
                      onClick={() => exportWallet({ address: activeWallet!.address })}
                      className="text-xs text-indigo-600 dark:text-indigo-400 hover:underline font-medium"
                    >
                      ↗ Export to Phantom
                    </button>
                  ) : (
                    <span />
                  )}

                  {ready && activeWallet && (
                    <button
                      onClick={fetchBalances}
                      disabled={isLoadingBalances}
                      className="text-xs text-indigo-600 dark:text-indigo-400 hover:underline font-medium"
                    >
                      {isLoadingBalances ? "Refreshing..." : "↻ Refresh Balances"}
                    </button>
                  )}
                </div>
              </div>

              {ready && activeWallet && (
                <div className="p-4 bg-white dark:bg-zinc-900 rounded-xl border border-zinc-200 dark:border-zinc-700">
                  <h2 className="text-md font-bold text-zinc-900 dark:text-zinc-100 mb-3">Send Funds</h2>
                  <form onSubmit={handleTransfer} className="flex flex-col gap-3">
                    <div className="flex gap-2 mb-1">
                      <button
                        type="button"
                        onClick={() => setTransferType("TOKEN")}
                        className={`flex-1 py-1.5 text-xs font-semibold rounded-lg border ${transferType === "TOKEN" ? "bg-indigo-600 text-white border-indigo-600" : "bg-zinc-100 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 border-zinc-300 dark:border-zinc-700"}`}
                      >
                        SPEEN
                      </button>
                      <button
                        type="button"
                        onClick={() => setTransferType("SOL")}
                        className={`flex-1 py-1.5 text-xs font-semibold rounded-lg border ${transferType === "SOL" ? "bg-indigo-600 text-white border-indigo-600" : "bg-zinc-100 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 border-zinc-300 dark:border-zinc-700"}`}
                      >
                        SOL
                      </button>
                    </div>

                    <input
                      type="text"
                      placeholder="Friend's wallet address"
                      value={recipient}
                      onChange={(e) => setRecipient(e.target.value)}
                      className="w-full p-2.5 text-xs rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-black text-zinc-900 dark:text-zinc-100 font-mono"
                      required
                    />

                    <input
                      type="number"
                      step="any"
                      placeholder={`Amount (${transferType === "TOKEN" ? "SPEEN" : "SOL"})`}
                      value={amount}
                      onChange={(e) => setAmount(e.target.value)}
                      className="w-full p-2.5 text-xs rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-black text-zinc-900 dark:text-zinc-100"
                      required
                    />

                    <button
                      type="submit"
                      disabled={isSending}
                      className="w-full py-2.5 bg-indigo-600 hover:bg-indigo-700 disabled:bg-zinc-400 text-white font-medium text-sm rounded-lg transition-colors"
                    >
                      {isSending ? "Sending..." : `Send ${transferType === "TOKEN" ? "SPEEN" : "SOL"}`}
                    </button>

                    {txStatus && (
                      <p className="text-xs text-center mt-1 text-zinc-600 dark:text-zinc-400 font-mono break-all">
                        {txStatus}
                      </p>
                    )}
                  </form>
                </div>
              )}
            </div>

            <div className="lg:col-span-2 flex flex-col gap-6">
              {RAW_MINT && <PriceChart mint={RAW_MINT} symbol="SPEEN" />}

              <div>
                <h2 className="text-md font-bold text-zinc-900 dark:text-zinc-100 mb-2 text-left">
                  Trade Speen Coin
                </h2>
                <div
                  id="integrated-terminal"
                  className="w-full min-h-[600px] h-[600px] rounded-xl overflow-hidden border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900"
                />
              </div>
            </div>
          </div>
        )}
      </div>

      {showWelcomeBonus && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-sm text-center p-6 bg-white dark:bg-zinc-900 rounded-2xl shadow-xl border border-zinc-200 dark:border-zinc-700">
            <div className="w-14 h-14 mx-auto rounded-full bg-indigo-100 dark:bg-indigo-950 flex items-center justify-center text-3xl mb-4">
              🎉
            </div>
            <h2 className="text-lg font-bold text-zinc-900 dark:text-zinc-100 mb-2">Welcome to Speen Coin!</h2>
            <p className="text-sm text-zinc-600 dark:text-zinc-400 mb-6">
              DM <span className="font-semibold text-indigo-600 dark:text-indigo-400">Ricesoul</span> (Speen Coin Manager, Double U 🔥) your address to claim your free starting 1T Speen Coin!
            </p>
            <button
              onClick={() => setShowWelcomeBonus(false)}
              className="w-full py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white font-medium text-sm rounded-xl transition-colors"
            >
              Got it!
            </button>
          </div>
        </div>
      )}
    </div>
  );
}