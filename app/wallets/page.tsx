"use client";

import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { MobileDock } from "@/components/mobile-dock";
import { ThemeToggle } from "@/components/theme-toggle";
import { WalletIntelligence } from "@/components/wallet-intelligence";

export default function WalletsPage() {
  return <main className="wallets-page">
    <header className="wallets-topbar">
      <Link href="/" className="brand"><span className="brand-mark"><i /></span><span>SOL<span>GAIN</span></span></Link>
      <nav aria-label="Main navigation"><Link href="/pairs">Markets</Link><Link href="/portfolio">Portfolio</Link><Link href="/watchlist">Watchlist</Link><Link className="active" href="/wallets">Wallets</Link></nav>
      <ThemeToggle />
      <Link href="/pairs" className="back-markets"><ArrowLeft size={14} /> Markets</Link>
    </header>
    <div className="wallets-main"><WalletIntelligence /></div>
    <MobileDock active="wallets" />
  </main>;
}
