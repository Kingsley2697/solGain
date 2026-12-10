"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, BarChart3, Check, ChevronRight, ShieldCheck, Zap } from "lucide-react";
import { useEffect, useState } from "react";
import { fetchBirdeyeTokens } from "@/lib/birdeye";
import { ThemeToggle } from "@/components/theme-toggle";

const skipKey = "solgain:skip-onboarding";

export default function LandingPage() {
  const router = useRouter();
  const [loadingLiveToken, setLoadingLiveToken] = useState(false);
  const [liveTokenError, setLiveTokenError] = useState("");

  useEffect(() => {
    try {
      if (window.localStorage.getItem(skipKey) === "true") router.replace("/pairs");
    } catch {
      // The landing page remains available when browser storage is disabled.
    }
  }, [router]);

  const skipOnboarding = () => {
    try {
      window.localStorage.setItem(skipKey, "true");
    } catch {
      // Navigation still works when browser storage is disabled.
    }
    router.push("/pairs");
  };

  const exploreLiveToken = async () => {
    setLoadingLiveToken(true);
    setLiveTokenError("");
    try {
      const tokens = await fetchBirdeyeTokens({ limit: 50 });
      const token = tokens.find(item => !item.impersonates && item.providerVerification !== "unverified");
      if (token) router.push(`/token/${token.address}`);
      else setLiveTokenError("No verified live tokens are available right now. Launch the terminal to browse all pairs.");
    } catch (error) {
      setLiveTokenError(error instanceof Error ? error.message : "Live token discovery is unavailable. Launch the terminal to retry.");
    } finally {
      setLoadingLiveToken(false);
    }
  };

  return <main className="onboarding-page">
    <header className="onboarding-header">
      <Link href="/" className="brand" aria-label="SolGain home"><span className="brand-mark"><i /></span><span>SOL<span>GAIN</span></span></Link>
      <div className="onboarding-header-actions">
        <button type="button" className="onboarding-skip" onClick={skipOnboarding}>Don&apos;t show onboarding again <ChevronRight size={14} /></button>
        <ThemeToggle />
      </div>
    </header>
    <section className="onboarding-hero">
      <div className="onboarding-copy">
        <p className="onboarding-eyebrow"><i /> SOLANA MARKET INTELLIGENCE</p>
        <h1>Trade with <span>clarity.</span><br />Not guesswork.</h1>
        <p className="onboarding-description">Real-time Solana token discovery, deterministic on-chain rug and bundle auditing, and non-custodial Jupiter execution — powered by CoinGecko market data.</p>
        <div className="onboarding-actions">
          <button type="button" className="onboarding-primary" onClick={skipOnboarding}>Launch Terminal <ArrowRight size={16} /></button>
          <button type="button" className="onboarding-secondary" onClick={() => void exploreLiveToken()} disabled={loadingLiveToken}><BarChart3 size={15} />{loadingLiveToken ? "Finding a live token…" : "Explore Live Token"}</button>
        </div>
        {liveTokenError && <p className="onboarding-live-error" role="status">{liveTokenError} <Link href="/pairs">Open pairs</Link></p>}
        <div className="onboarding-trust"><span><Check size={13} /> Non-custodial by design</span><span><Check size={13} /> You approve every transaction</span></div>
      </div>
      <div className="onboarding-visual" aria-label="SolGain market terminal preview">
        <div className="onboarding-terminal">
          <div className="onboarding-terminal-top"><span><i /> LIVE SOLANA MARKETS</span><span>MAINNET</span></div>
          <div className="onboarding-terminal-price"><div><small>MARKET SIGNAL</small><strong>Discover with context</strong></div><span className="onboarding-sparkline">▁▂▁▃▂▄▃▅▄▆▅▇</span></div>
          <div className="onboarding-signal"><ShieldCheck size={16} /><div><strong>Pre-sign safety checks</strong><small>Mint · Liquidity · Holders · Simulation</small></div><span>READY</span></div>
          <div className="onboarding-execution"><Zap size={15} /><span>JUPITER EXECUTION</span><i>WALLET SIGNED</i></div>
        </div>
        <div className="onboarding-glow" />
      </div>
    </section>
    <section className="onboarding-steps" aria-label="How SolGain works">
      <div className="onboarding-steps-heading"><span>THE WORKFLOW</span><strong>Three steps. One informed decision.</strong></div>
      <div className="onboarding-cards">
        <article><span className="onboarding-card-icon"><BarChart3 size={17} /></span><small>01 / DISCOVER</small><h2>Discover &amp; Filter</h2><p>Explore CoinGecko-backed live market depth and trending Solana pairs. Filter the noise with transparent market signals.</p></article>
        <article><span className="onboarding-card-icon"><ShieldCheck size={17} /></span><small>02 / VERIFY</small><h2>Verify Before Signing</h2><p>Review mint and freeze authorities, liquidity locks, top-holder concentration, and transaction simulation before approving.</p></article>
        <article><span className="onboarding-card-icon"><Zap size={17} /></span><small>03 / EXECUTE</small><h2>Pro Execution</h2><p>Use instant swaps, on-chain limit orders, and TradingView-grade charting while your wallet stays in control.</p></article>
      </div>
    </section>
    <footer className="onboarding-footer"><span>SolGain · Solana market intelligence</span><span>Market data and safety signals may be delayed or incomplete.</span></footer>
  </main>;
}
