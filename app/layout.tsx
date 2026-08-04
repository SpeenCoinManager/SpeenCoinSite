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
        {/* plugin.jup.ag/plugin-v1.js was serving Terminal v1.0.16, a much older build than
            the v4.5.8 API this app is written against (matches @jup-ag/terminal in package.json) */}
        <Script
          src="https://terminal.jup.ag/main-v4.js"
          strategy="afterInteractive"
        />
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}