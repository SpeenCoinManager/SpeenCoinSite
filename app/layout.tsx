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
        {/* v4 defaults to Jupiter's "Ultra" swap API, which returns an empty `transaction`
            field (rather than an error Terminal handles gracefully) whenever a pool has too
            little liquidity to build a real swap - crashing Terminal's own quote formatter.
            Verified directly against Jupiter's APIs that SPEEN's pool (~$5 liquidity) hits
            this exact case, while the classic (non-Ultra) quote+swap endpoints v3 uses still
            return a real, buildable transaction for the same pair. */}
        <Script
          src="https://terminal.jup.ag/main-v3.js"
          strategy="afterInteractive"
        />
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}