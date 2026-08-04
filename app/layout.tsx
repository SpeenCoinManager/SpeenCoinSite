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
        {/* v4 (Ultra mode) crashes fetching a quote for SPEEN's ~$5-liquidity pool, but its
            UI otherwise works. v3 was tried as a fix for that crash but broke the widget's
            UI entirely - a worse regression - so staying on v4 despite the quote-fetch issue.
            See the "Send Funds" flow for a working transfer path that doesn't depend on
            Jupiter's routing at all. */}
        <Script
          src="https://terminal.jup.ag/main-v4.js"
          strategy="afterInteractive"
        />
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}