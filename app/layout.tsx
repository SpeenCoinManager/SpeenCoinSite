// app/layout.tsx
import type { Metadata } from "next";
import { Inter } from "next/font/google";
import "./globals.css";
import Providers from "./Providers";
import Script from "next/script"; 

const inter = Inter({ subsets: ["latin"] });

export const metadata: Metadata = {
  title: "Speen Coin Portal",
  description: "Get your free wallet and use Speen Coin to buy things",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className={inter.className} suppressHydrationWarning>
        {/* v4 defaults to Jupiter's "Ultra" swap API, which crashes formatting a quote for
            SPEEN's low-liquidity pool (confirmed via browser console: useQuoteQuery / conver
            FormattedUltraQuoteResponse Error, thrown inside Jupiter's own bundle). v3 was
            tried as a fix and broke the whole widget UI instead - worse. This original
            plugin-v1.js build (v1.0.16) has zero references to Ultra mode anywhere in its
            bundle - it predates that feature entirely, so it structurally cannot hit this
            crash, and it's confirmed to still support the same passthroughWalletContextState/
            enableWalletPassthrough/onRequestConnectWallet contract the auto-connect fix in
            Portal.tsx relies on. */}
        <Script
          src="https://plugin.jup.ag/plugin-v1.js"
          strategy="afterInteractive"
        />
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}