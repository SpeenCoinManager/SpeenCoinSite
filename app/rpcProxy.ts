// app/rpcProxy.ts
// Resolves to our own /api/rpc route rather than the real (keyed) RPC URL, so the
// Helius API key never ships in the client bundle. Works both server-side (during
// SSR, where `window` doesn't exist) and client-side.
export function getRpcProxyUrl(): string {
  const override = process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/$/, "");
  if (override) return `${override}/api/rpc`;

  if (typeof window !== "undefined") {
    return `${window.location.origin}/api/rpc`;
  }

  const vercelUrl = process.env.VERCEL_URL;
  return vercelUrl ? `https://${vercelUrl}/api/rpc` : "http://localhost:3000/api/rpc";
}
