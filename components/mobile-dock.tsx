"use client";

import Link from "next/link";
import { Bookmark, ChartNoAxesCombined, History, LayoutGrid, Network, Wallet } from "lucide-react";
import { useEffect, useState } from "react";
import { activeTokenChanged, getActiveToken } from "@/lib/active-token";
import { SOL_MINT } from "@/lib/jupiter";

type MobileSection = "markets" | "chart" | "portfolio" | "watchlist" | "history" | "wallets";

export function MobileDock({ active, activeToken }: { active: MobileSection; activeToken?: string }) {
  const [chartToken, setChartToken] = useState(activeToken ?? SOL_MINT);
  const [walletMenuOpen, setWalletMenuOpen] = useState(false);
  useEffect(() => {
    setChartToken(activeToken ?? getActiveToken());
  }, [activeToken]);
  useEffect(() => {
    const update = (event: Event) => setChartToken((event as CustomEvent<string>).detail || getActiveToken());
    window.addEventListener(activeTokenChanged, update);
    return () => window.removeEventListener(activeTokenChanged, update);
  }, []);
  const walletActive = active === "portfolio" || active === "history" || active === "wallets";
  return <nav className="mobile-dock" aria-label="Mobile navigation">
    <Link href="/pairs" className={active === "markets" ? "dock-active" : ""}><LayoutGrid size={17} /><span>Markets</span></Link>
    <Link href={`/token/${chartToken}`} className={active === "chart" ? "dock-active" : ""}><ChartNoAxesCombined size={17} /><span>Chart</span></Link>
    <Link href="/watchlist" className={active === "watchlist" ? "dock-active" : ""}><Bookmark size={17} /><span>Watchlist</span></Link>
    <div className="mobile-wallet-nav">
      {walletMenuOpen && <div id="mobile-wallet-menu" className="mobile-wallet-menu" aria-label="Wallet navigation">
        <Link href="/portfolio" className={active === "portfolio" ? "dock-active" : ""} onClick={() => setWalletMenuOpen(false)}><Wallet size={16} /><span>Portfolio</span></Link>
        <Link href="/history" className={active === "history" ? "dock-active" : ""} onClick={() => setWalletMenuOpen(false)}><History size={16} /><span>Activity</span></Link>
        <Link href={`/wallets?mint=${encodeURIComponent(chartToken)}`} className={active === "wallets" ? "dock-active" : ""} onClick={() => setWalletMenuOpen(false)}><Network size={16} /><span>Token activity</span></Link>
      </div>}
      <button type="button" className={walletActive ? "dock-active" : ""} onClick={() => setWalletMenuOpen(open => !open)} aria-expanded={walletMenuOpen} aria-controls="mobile-wallet-menu">
        <Wallet size={17} /><span>Wallet</span>
      </button>
    </div>
  </nav>;
}
