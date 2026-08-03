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
        {/* Updated script URL and changed strategy to afterInteractive */}
        <Script 
          src="https://plugin.jup.ag/plugin-v1.js" 
          strategy="afterInteractive" 
        />
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}