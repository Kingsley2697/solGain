"use client";

import { useEffect, useMemo, useState } from "react";
import { RefreshCw } from "lucide-react";
import { SOL_MINT } from "@/lib/jupiter";

type Trade = { signature: string; timestamp: number; side: "buy" | "sell"; fillPriceUsd: number; marketPriceUsd: number | null; slippagePct: number | null; executionDragUsd: number | null; executionDragSol: number | null };
type Report = { source: string; trades: Trade[]; note?: string; referencePriceUsd?: number | null };
const addressPattern = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const usd = (value: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 }).format(value);

function grade(average: number | null) { if (average === null) return "—"; const v = Math.abs(average); return v < .15 ? "A" : v < .4 ? "B" : v < .8 ? "C" : v < 1.5 ? "D" : "F"; }

export function ExecutionQuality({ connectedWallet }: { connectedWallet?: string }) {
  const [wallet, setWallet] = useState(connectedWallet ?? "");
  const [tokenAddress, setTokenAddress] = useState(SOL_MINT);
  const [report, setReport] = useState<Report | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { if (connectedWallet) setWallet(connectedWallet); }, [connectedWallet]);
  const load = async (targetWallet = wallet) => {
    const targetToken = tokenAddress || SOL_MINT;
    if (!addressPattern.test(targetWallet) || !addressPattern.test(targetToken)) { setError("Enter a public Solana wallet and token mint."); return; }
    setLoading(true); setError("");
    try {
      const response = await fetch(`/api/coingecko/execution-report?address=${encodeURIComponent(targetWallet)}&token_address=${encodeURIComponent(targetToken)}`);
      const payload = await response.json() as Report & { error?: string };
      if (!response.ok) throw new Error(payload.error ?? "Could not load execution quality.");
      setReport(payload);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not load execution quality."); }
    finally { setLoading(false); }
  };
  useEffect(() => { if (connectedWallet && addressPattern.test(connectedWallet)) void load(connectedWallet); /* connected-wallet automatic load */ // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connectedWallet]);
  const metrics = useMemo(() => {
    const trades = report?.trades ?? []; const values = trades.map(t => t.slippagePct).filter((v): v is number => v !== null);
    const drag = trades.reduce((sum, t) => sum + (t.executionDragUsd ?? 0), 0);
    return { drag, average: values.length ? values.reduce((a, b) => a + b, 0) / values.length : null, best: values.length ? Math.min(...values) : null, worst: values.length ? Math.max(...values) : null };
  }, [report]);
  return <section className="execution-quality" aria-label="Execution Quality">
    <div className="panel-title"><strong>Execution Quality</strong><span>Data by CoinGecko</span></div>
    <p>Inspect a connected wallet automatically, or paste any public Solana wallet for a live, read-only fill analysis.</p>
    <div className="execution-form"><input value={wallet} onChange={e => setWallet(e.target.value.trim())} placeholder="Public Solana wallet address" aria-label="Public Solana wallet address" /><label className="execution-token-filter"><span>Token mint filter <em>(optional; defaults to wSOL)</em></span><input value={tokenAddress} onChange={e => setTokenAddress(e.target.value.trim())} placeholder="Token mint filter (optional, defaults to wSOL)" aria-label="Token mint filter (optional, defaults to wrapped SOL)" /></label><button onClick={() => void load()} disabled={loading}>{loading ? "Analyzing…" : <><RefreshCw size={13} /> Analyze</>}</button></div>
    {error && <div className="history-error" role="alert">{error}</div>}
    {report && <>
      <div className="execution-metrics"><span><small>Total execution drag</small><b>{usd(metrics.drag)}</b></span><span><small>Average slippage</small><b>{metrics.average === null ? "—" : `${metrics.average.toFixed(2)}%`}</b></span><span><small>Best / worst fill</small><b>{metrics.best === null ? "—" : `${metrics.best.toFixed(2)}% / ${metrics.worst!.toFixed(2)}%`}</b></span><span><small>Execution grade</small><b className={`grade-${grade(metrics.average).toLowerCase()}`}>{grade(metrics.average)}</b></span></div>
      {report.note && report.trades.length > 0 && <div className="execution-note">{report.note}</div>}
      {report.trades.length ? <div className="execution-trades"><div><span>TRADE</span><span>FILL PRICE</span><span>MARKET PRICE</span><span>SLIPPAGE</span><span>DRAG</span></div>{report.trades.map(trade => <div key={trade.signature}><a href={`https://solscan.io/tx/${encodeURIComponent(trade.signature)}`} target="_blank" rel="noreferrer">{trade.side} · {trade.signature.slice(0, 7)}…</a><span>{usd(trade.fillPriceUsd)}</span><span>{trade.marketPriceUsd === null ? "—" : usd(trade.marketPriceUsd)}</span><span className={(trade.slippagePct ?? 0) > .5 ? "negative" : "positive"}>{trade.slippagePct === null ? "—" : `${trade.slippagePct.toFixed(2)}%`}</span><span>{trade.executionDragUsd === null ? "—" : usd(trade.executionDragUsd)}</span></div>)}</div> : <div className="execution-empty">{report.note ?? "No indexed swap fills found for this wallet & mint."}{report.referencePriceUsd !== null && report.referencePriceUsd !== undefined && <small>Reference price available: {usd(report.referencePriceUsd)}</small>}</div>}
    </>}
  </section>;
}
