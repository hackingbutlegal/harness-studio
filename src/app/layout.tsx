import { Geist_Mono, Hanken_Grotesk } from "next/font/google";
import Link from "next/link";
import type { ReactNode } from "react";

import { TokenControl, TokenProvider } from "@/ui/token-context";

import "@/app/globals.css";

const sans = Hanken_Grotesk({ subsets: ["latin"], variable: "--font-sans" });
const mono = Geist_Mono({ subsets: ["latin"], variable: "--font-mono" });

export const metadata = {
  title: "Harness Studio",
  description:
    "Generate Claude harness components into a studio folder beside a repo and prove each " +
    "one with a live check.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${sans.variable} ${mono.variable}`}>
      <body>
        <a href="#main" className="skip-link">
          Skip to content
        </a>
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
          <main className="page" id="main">
            {children}
          </main>
        </TokenProvider>
      </body>
    </html>
  );
}
