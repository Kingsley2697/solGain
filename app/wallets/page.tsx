"use client";

import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { useEffect, useState } from "react";
import { MobileDock } from "@/components/mobile-dock";
import { ThemeToggle } from "@/components/theme-toggle";
import { WalletIntelligence } from "@/components/wallet-intelligence";

export default function WalletsPage() {
  const [mint, setMint] = useState<string>();
  useEffect(() => {
    const value = new URLSearchParams(window.location.search).get("mint");
    setMint(value || undefined);
  }, []);
  return <main className="wallets-page">
    <header className="wallets-topbar">
      <Link href="/" className="brand"><span className="brand-mark"><i /></span><span>SOL<span>GAIN</span></span></Link>
      <nav aria-label="Main navigation"><Link href="/pairs">Markets</Link><Link href="/portfolio">Portfolio</Link><Link href="/watchlist">Watchlist</Link><Link className="active" href="/wallets">Wallets</Link></nav>
      <ThemeToggle />
      <Link href="/pairs" className="back-markets"><ArrowLeft size={14} /> Markets</Link>
    </header>
    <div className="wallets-main"><WalletIntelligence mint={mint} /></div>
    <MobileDock active="wallets" activeToken={mint} />
  </main>;
}
