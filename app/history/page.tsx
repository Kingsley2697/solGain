"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowDownLeft, ArrowLeft, ArrowUpRight, History as HistoryIcon, RefreshCw, Wallet } from "lucide-react";
import { MobileDock } from "@/components/mobile-dock";
import { ThemeToggle } from "@/components/theme-toggle";
import { useSolanaWallet } from "@/components/wallet-provider";
import { getWalletHistory, type WalletTransaction } from "@/lib/helius";
import { ExecutionQuality } from "@/components/execution-quality";

const shortSignature = (signature: string) => `${signature.slice(0, 7)}…${signature.slice(-7)}`;

function transactionDate(timestamp: number | null) {
  if (timestamp === null) return "Time not reported";
  return new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" }).format(new Date(timestamp * 1_000));
}

export default function HistoryPage() {
  const { publicKey: owner, connect, connecting } = useSolanaWallet();
  const [transactions, setTransactions] = useState<WalletTransaction[]>([]);
  const [nextBefore, setNextBefore] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const activeOwner = useRef("");
  const inFlight = useRef(new Set<string>());

  const load = useCallback(async (wallet: string, before?: string) => {
    const requestKey = `${wallet}:${before ?? "latest"}`;
    if (inFlight.current.has(requestKey)) return;
    inFlight.current.add(requestKey);
    setLoading(true);
    setError("");
    try {
      const result = await getWalletHistory(wallet, before);
      if (activeOwner.current !== wallet) return;
      setTransactions(current => {
        const combined = before ? [...current, ...result.transactions] : result.transactions;
        return Array.from(new Map(combined.map(transaction => [transaction.signature, transaction])).values());
      });
      setNextBefore(result.nextBefore);
      setHasMore(result.hasMore);
    } catch (reason) {
      if (activeOwner.current === wallet) setError(reason instanceof Error ? reason.message : "Could not load wallet history.");
    } finally {
      inFlight.current.delete(requestKey);
      if (activeOwner.current === wallet) setLoading(false);
    }
  }, []);

  useEffect(() => {
    activeOwner.current = owner;
    setTransactions([]);
    setNextBefore(null);
    setHasMore(false);
    setError("");
    if (owner) void load(owner);
    return () => { activeOwner.current = ""; };
  }, [load, owner]);

  const promptConnect = async () => {
    setError("");
    try { await connect(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Wallet connection was cancelled."); }
  };

  return (
    <main className="history-page">
      <header className="portfolio-topbar history-topbar">
        <Link href="/" className="brand"><span className="brand-mark"><i /></span><span>SOL<span>GAIN</span></span></Link>
        <ThemeToggle />
        <Link href="/pairs" className="back-markets"><ArrowLeft size={14} /> Markets</Link>
      </header>
      <section className="history-main">
        <div className="portfolio-heading">
          <div><p className="eyebrow">SOLANA MAINNET</p><h1>Transaction history</h1></div>
          {owner && <button className="refresh-button" onClick={() => void load(owner)} disabled={loading} aria-label="Refresh transaction history"><RefreshCw size={15} /></button>}
        </div>
        <ExecutionQuality connectedWallet={owner} />
        {!owner ? (
          <section className="history-empty">
            <span><Wallet size={21} /></span>
            <strong>Connect a wallet to view history</strong>
            <p>Your recent Solana transactions will appear here. Your private keys stay in your wallet.</p>
            <button className="connect-cta" onClick={() => void promptConnect()} disabled={connecting}><Wallet size={15} />{connecting ? "Connecting…" : "Connect wallet"}</button>
            {error && <span className="history-error" role="alert">{error}</span>}
          </section>
        ) : (
          <section className="history-panel" aria-label="Wallet transaction history">
            <div className="panel-title"><strong><HistoryIcon size={16} /> Recent activity</strong><span>{owner.slice(0, 5)}…{owner.slice(-5)}</span></div>
            {error && <div className="history-error" role="alert">{error}<button onClick={() => void load(owner)}>Retry</button></div>}
            {loading && transactions.length === 0 ? (
              <div className="history-loading" role="status">Loading wallet transactions…</div>
            ) : transactions.length ? (
              <div className="history-list">
                {transactions.map(transaction => (
                  <article className="history-row" key={transaction.signature}>
                    <span className={`history-kind ${transaction.succeeded ? "success" : "failed"}`}>
                      {transaction.succeeded ? <ArrowUpRight size={16} /> : <ArrowDownLeft size={16} />}
                    </span>
                    <div className="history-copy">
                      <strong>{transaction.description}</strong>
                      <span>{transactionDate(transaction.timestamp)} · {transaction.source}</span>
                    </div>
                    <div className="history-status">
                      <span className={transaction.succeeded ? "positive" : "negative"}>{transaction.succeeded ? "Success" : "Failed"}</span>
                      <a href={`https://solscan.io/tx/${encodeURIComponent(transaction.signature)}`} target="_blank" rel="noreferrer" aria-label={`View transaction ${shortSignature(transaction.signature)} on Solscan`}>{shortSignature(transaction.signature)}</a>
                    </div>
                  </article>
                ))}
              </div>
            ) : !loading && !error ? (
              <div className="history-empty"><span><HistoryIcon size={20} /></span><strong>No transactions found</strong><p>No recent activity was returned for this wallet.</p></div>
            ) : null}
            {hasMore && nextBefore && <button className="history-more" onClick={() => void load(owner, nextBefore)} disabled={loading}>{loading ? "Loading…" : "Load older transactions"}</button>}
          </section>
        )}
      </section>
      <MobileDock active="history" />
    </main>
  );
}
