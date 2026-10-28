import { Atkinson_Hyperlegible, Red_Hat_Mono } from "next/font/google";
import Link from "next/link";
import type { ReactNode } from "react";

import { TokenControl, TokenProvider } from "@/ui/token-context";

import "@/app/globals.css";

const sans = Atkinson_Hyperlegible({
  subsets: ["latin"],
  weight: ["400", "700"],
  variable: "--font-sans",
});
const mono = Red_Hat_Mono({ subsets: ["latin"], variable: "--font-mono" });

export const metadata = { title: "Harness Studio" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${sans.variable} ${mono.variable}`}>
      <body>
        <p className="desktop-only" role="note">
          Harness Studio is a desktop app. Open it in a wider window on your computer.
        </p>
        <TokenProvider>
          <header className="masthead">
            <Link href="/" className="wordmark">
              Harness Studio
            </Link>
            <TokenControl />
          </header>
          <main className="page">{children}</main>
        </TokenProvider>
      </body>
    </html>
  );
}
