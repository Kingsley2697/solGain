"use client";

import { useEffect, useState } from "react";

type AuditResponse = {
  source: string; referencePriceUsd: number | null; orderLiquidityPct: number | null; thinLiquidity: boolean;
  topPool: { venue: string; reserveUsd: number; volume24hUsd: number; priceUsd: number | null; spreadPct: number | null } | null;
};

const usd = (value: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 2 }).format(value);

export function PoolAudit({ tokenAddress, orderSizeUsd, onPoolTvlChange }: { tokenAddress: string; orderSizeUsd: number; onPoolTvlChange?: (tvl: number | null) => void }) {
  const [audit, setAudit] = useState<AuditResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    setAudit(null);
    setError("");
    setLoading(true);
    onPoolTvlChange?.(null);
  }, [tokenAddress, onPoolTvlChange]);

  useEffect(() => {
    let live = true;
    const load = async () => {
      setLoading(true);
      try {
        const response = await fetch(`/api/coingecko/pool-audit?token_address=${encodeURIComponent(tokenAddress)}&order_size_usd=${encodeURIComponent(String(Math.max(0, orderSizeUsd)))}`);
        if (!response.ok) throw new Error(`Pool audit request failed (${response.status}).`);
        const result = await response.json() as AuditResponse;
        if (!result || typeof result !== "object" || !("topPool" in result)) throw new Error("Pool audit returned an invalid response.");
        const reserveUsd = result.topPool ? result.topPool.reserveUsd : null;
        if (result.topPool && (typeof reserveUsd !== "number" || !Number.isFinite(reserveUsd) || reserveUsd <= 0)) throw new Error("Pool audit returned an invalid pool TVL.");
        if (live) {
          setAudit(result);
          setError("");
          onPoolTvlChange?.(reserveUsd);
        }
      } catch (failure) {
        if (live) {
          const message = failure instanceof Error ? failure.message : "Pool audit data could not be loaded.";
          setError(message);
          onPoolTvlChange?.(null);
        }
      }
      finally { if (live) setLoading(false); }
    };
    void load();
    const timer = window.setInterval(load, 20_000);
    return () => { live = false; window.clearInterval(timer); };
  }, [tokenAddress, orderSizeUsd, onPoolTvlChange]);

  const pool = audit?.topPool;
  return <section className="pool-audit" aria-live="polite">
    <div><strong>Execution &amp; Pool Depth Audit</strong><small>Data by CoinGecko</small></div>
    {loading && !audit ? <p>Checking Solana pool depth…</p> : !pool ? <p>{error ? `Pool audit unavailable: ${error}` : "Pool depth is not currently reported. Confirm route liquidity before trading."}</p> : <>
      <span><em>Top venue</em><b>{pool.venue} · {usd(pool.reserveUsd)} TVL</b></span>
      <span><em>Order / liquidity</em><b className={audit?.thinLiquidity ? "negative" : "positive"}>{audit?.orderLiquidityPct === null ? "Enter an order size" : `${audit.orderLiquidityPct.toFixed(3)}%`}</b></span>
      <span><em>DEX vs reference</em><b className={pool.spreadPct !== null && Math.abs(pool.spreadPct) > .5 ? "negative" : ""}>{pool.spreadPct === null ? "Not reported" : `${pool.spreadPct >= 0 ? "+" : ""}${pool.spreadPct.toFixed(2)}%`}</b></span>
      {audit?.thinLiquidity && <mark>Thin liquidity — this order may move the pool price.</mark>}
    </>}
    {error && pool && <p role="status">Pool audit refresh failed: {error} Showing the last successful audit.</p>}
  </section>;
}
