'use client';

import { PrivyProvider } from '@privy-io/react-auth';
import { toSolanaWalletConnectors } from '@privy-io/react-auth/solana';
import { createSolanaRpc, createSolanaRpcSubscriptions } from '@solana/kit';
import { getRpcProxyUrl } from './rpcProxy';

// The HTTP leg goes through /api/rpc so the real (keyed) RPC URL never reaches the
// client bundle. WebSocket subscriptions can't be proxied through a Vercel serverless
// function, so that leg still needs a directly-reachable URL - keep the key scoped to
// this one endpoint via a domain allowlist on your RPC provider's dashboard.
const SOLANA_WSS_URL = process.env.NEXT_PUBLIC_SOLANA_WSS_URL?.replace(/['"]/g, "").trim() || "wss://api.mainnet-beta.solana.com";

export default function Providers({ children }: { children: React.ReactNode }) {
  return (
    <PrivyProvider
      appId="cmscewe4p007n0cl72s7bd067"
      config={{
        loginMethods: ["email", "wallet", "discord", "google"],
        embeddedWallets: {
          solana: {
            // Defaults to 'off' - without this, a user with no existing wallet never
            // gets one created, and the UI waits forever for a wallet that never appears.
            createOnLogin: "users-without-wallets",
          },
        },
        // Without this, Privy has no way to detect installed Solana wallets (Phantom,
        // Solflare, etc.) even with walletList/walletChainType set below - the login
        // modal falls back to showing "download" for wallets that are actually installed.
        externalWallets: {
          solana: {
            connectors: toSolanaWalletConnectors(),
          },
        },
        solana: {
          rpcs: {
            'solana:mainnet': {
              rpc: createSolanaRpc(getRpcProxyUrl()),
              rpcSubscriptions: createSolanaRpcSubscriptions(SOLANA_WSS_URL),
            },
            'solana:devnet': {
              rpc: createSolanaRpc('https://api.devnet.solana.com'),
              rpcSubscriptions: createSolanaRpcSubscriptions('wss://api.devnet.solana.com'),
            },
          },
        },
        appearance: {
          theme: 'light',
          accentColor: '#676FFF',
          walletChainType: 'solana-only',
          walletList: ['phantom', 'solflare', 'backpack'],
        },
      }}
    >
      {children}
    </PrivyProvider>
  );
}