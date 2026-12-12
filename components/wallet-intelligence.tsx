"use client";

import Link from "next/link";
import { ArrowDownRight, ArrowUpRight, RefreshCw, ShieldAlert, Star, Users } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useSolanaWallet } from "@/components/wallet-provider";
import { ensureWalletSession } from "@/lib/wallet-auth-client";
import { fetchWalletIntelligence, type WalletActivity, type WalletIntelligenceData, type WhaleActivity } from "@/lib/wallet-intelligence";

type WhaleSide = "all" | "buy" | "sell";
type WhaleUnit = "SOL" | "tokens";
const legacyWatchlistKey = "solgain:wallet-watchlist:v1";
const watchlistKey = (owner: string | null) => `solgain:watched-wallets:${owner ?? "local"}`;
const shortAddress = (address: string) => address.length > 22 ? `${address.slice(0, 7)}…${address.slice(-5)}` : address;

function readWatchlist(owner: string | null): string[] {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(watchlistKey(owner)) ?? window.localStorage.getItem(legacyWatchlistKey) ?? "[]");
    return Array.isArray(stored) ? stored.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function writeWatchlist(owner: string | null, wallets: string[]) {
  window.localStorage.setItem(watchlistKey(owner), JSON.stringify(wallets));
}

function WalletAddress({ address }: { address: string }) {
  return <a className="intelligence-address" href={`https://solscan.io/account/${encodeURIComponent(address)}`} target="_blank" rel="noreferrer">{shortAddress(address)}</a>;
}

function WalletTable({ rows, watched, onToggle, emptyText }: { rows: WalletActivity[]; watched: Set<string>; onToggle: (address: string) => void; emptyText: string }) {
  if (!rows.length) return <p className="intelligence-empty">{emptyText}</p>;
  return <div className="intelligence-table-wrap"><table className="intelligence-table">
    <thead><tr><th>Wallet</th><th>Buys</th><th>Sells</th><th>Recent activity</th><th>Watch</th></tr></thead>
    <tbody>{rows.map(row => <tr key={row.address}>
      <td><WalletAddress address={row.address} /></td>
      <td>{row.buys}</td><td>{row.sells}</td>
      <td>{row.lastActiveAt === null ? "—" : new Date(row.lastActiveAt).toLocaleString()}</td>
      <td><button className={`intelligence-watch ${watched.has(row.address) ? "is-watched" : ""}`} type="button" aria-label={`${watched.has(row.address) ? "Remove" : "Add"} ${row.address} ${watched.has(row.address) ? "from" : "to"} wallet watchlist`} aria-pressed={watched.has(row.address)} onClick={() => onToggle(row.address)}><Star size={14} fill={watched.has(row.address) ? "currentColor" : "none"} /></button></td>
    </tr>)}</tbody>
  </table></div>;
}

function relativeTime(timestamp: number | null) {
  if (timestamp === null) return "Time unavailable";
  const minutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60_000));
  return minutes < 60 ? `${minutes}m ago` : minutes < 1_440 ? `${Math.floor(minutes / 60)}h ago` : `${Math.floor(minutes / 1_440)}d ago`;
}

function WhaleRow({ row }: { row: WhaleActivity }) {
  const isBuy = row.side === "buy";
  return <article className={`intelligence-whale intelligence-${row.side}`}>
    <span className="intelligence-whale-icon">{isBuy ? <ArrowDownRight size={15} /> : <ArrowUpRight size={15} />}</span>
    <div><strong>{isBuy ? "Buy" : "Sell"} · {row.unit === "SOL" ? `${row.amount.toLocaleString(undefined, { maximumFractionDigits: 2 })} SOL` : `${row.amount.toLocaleString(undefined, { maximumFractionDigits: 2 })} tokens`}</strong><small><WalletAddress address={row.address} /> · {relativeTime(row.timestamp)}{row.slot ? ` · slot ${row.slot}` : ""}</small></div>
    <span className="intelligence-whale-time">{relativeTime(row.timestamp)}</span>
  </article>;
}

export function WalletIntelligence({ mint, data: suppliedData, dataLoading, errorMessage, compact = false }: { mint?: string; data?: WalletIntelligenceData | null; dataLoading?: boolean; errorMessage?: string; compact?: boolean }) {
  const { publicKey, signMessage } = useSolanaWallet();
  const [data, setData] = useState<WalletIntelligenceData | null>(suppliedData ?? null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(dataLoading ?? !suppliedData);
  const [refreshing, setRefreshing] = useState(false);
  const [watchlist, setWatchlist] = useState<string[]>([]);
  const [watchedOnly, setWatchedOnly] = useState(false);
  const [side, setSide] = useState<WhaleSide>("all");
  const [sizeUnit, setSizeUnit] = useState<WhaleUnit>("SOL");
  const [minimumSize, setMinimumSize] = useState("");
  const [search, setSearch] = useState("");

  useEffect(() => { setWatchlist(readWatchlist(publicKey)); }, [publicKey]);
  useEffect(() => {
    if (suppliedData !== undefined) {
      setData(suppliedData);
      setLoading(dataLoading ?? false);
      setError(errorMessage ?? "");
      return;
    }
    if (!mint) {
      setData({
        source: "unavailable",
        status: "unavailable",
        message: "Token-specific wallet activity is available from token pages.",
        wallets: [],
        earlyBuyers: [],
        whaleActivity: [],
        clusters: [],
        alerts: [],
        observedAt: Date.now(),
      });
      setLoading(false);
      setError("");
      return;
    }
    let active = true;
    const load = async () => {
      setRefreshing(true);
      try {
        const next = await fetchWalletIntelligence(mint);
        if (active) { setData(next); setError(""); }
      } catch (reason) {
        if (active) setError(reason instanceof Error ? reason.message : "Wallet intelligence request failed.");
      } finally {
        if (active) { setLoading(false); setRefreshing(false); }
      }
    };
    void load();
    return () => { active = false; };
  }, [dataLoading, errorMessage, mint, suppliedData]);

  const watched = useMemo(() => new Set(watchlist), [watchlist]);
  const rows = useMemo(() => {
    const query = search.trim().toLowerCase();
    return (data?.wallets ?? []).filter(row => (!watchedOnly || watched.has(row.address)) && (!query || row.address.toLowerCase().includes(query)))
      .sort((a, b) => (b.lastActiveAt ?? 0) - (a.lastActiveAt ?? 0));
  }, [data, search, watched, watchedOnly]);
  const whaleRows = useMemo(() => (data?.whaleActivity ?? []).filter(row => side === "all" || row.side === side)
    .filter(row => {
      const minimum = Number(minimumSize);
      if (!minimumSize || !Number.isFinite(minimum)) return true;
      return row.unit === sizeUnit && row.amount >= minimum;
    }), [data, minimumSize, side, sizeUnit]);

  const toggleWatch = (address: string) => {
    const next = watched.has(address) ? watchlist.filter(item => item !== address) : [...watchlist, address];
    setWatchlist(next);
    try { writeWatchlist(publicKey, next); }
    catch { setError("Wallet watchlist could not be saved in this browser."); }
    if (!publicKey || !signMessage) return;
    void (async () => {
      try {
        if (!await ensureWalletSession(publicKey, signMessage)) return;
        const response = await fetch(`/api/watched-wallets/${encodeURIComponent(publicKey)}`, {
          method: watched.has(address) ? "DELETE" : "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ watchedWallet: address }),
        });
        if (!response.ok && response.status !== 503) {
          const payload = await response.json().catch(() => ({})) as { error?: string };
          setError(payload.error ?? "Watched wallet was saved only in this browser.");
          return;
        }
        if (response.ok) {
          const remote = await fetch(`/api/watched-wallets/${encodeURIComponent(publicKey)}`, { cache: "no-store" });
          const payload = await remote.json().catch(() => ({})) as { wallets?: string[] };
          if (remote.ok && Array.isArray(payload.wallets)) {
            setWatchlist(current => {
              const merged = Array.from(new Set([...current, ...payload.wallets!]));
              try { writeWatchlist(publicKey, merged); } catch { /* In-memory state remains usable. */ }
              return merged;
            });
          }
        }
      } catch {
        // The local copy was already saved and remains the offline fallback.
      }
    })();
  };

  const refresh = async () => {
    setRefreshing(true);
    try { const next = await fetchWalletIntelligence(mint); setData(next); setError(""); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Wallet intelligence request failed."); }
    finally { setRefreshing(false); }
  };
  return <section className={`wallet-intelligence ${compact ? "wallet-intelligence-compact" : ""}`}>
    <header className="intelligence-heading">
      <div><p className="eyebrow">{mint ? "TOKEN-SPECIFIC ON-CHAIN SIGNALS" : "WALLET ACTIVITY"}</p><h2>{mint ? "Wallet & Early Activity" : "Wallet Intelligence"}</h2><p>{mint ? "Recent indexed transfers, early activity, possible relationships, and watched wallets." : "Token-specific wallet activity is available from token pages."}</p></div>
      <button className="intelligence-refresh" type="button" onClick={() => void refresh()} disabled={refreshing} aria-label="Refresh wallet intelligence"><RefreshCw size={14} className={refreshing ? "intelligence-spinning" : ""} /> Refresh</button>
    </header>
    {data && <div className={`intelligence-source intelligence-source-${data.status}`} role="status"><i />{data.status === "unavailable" ? "NO LIVE DATA" : data.status === "live-partial" ? "LIVE · PARTIAL RPC DATA" : "LIVE DATA"}<span>{data.message}</span></div>}
    {error && <p className="intelligence-error" role="alert">{error}</p>}
    {loading && !data && <div className="intelligence-loading"><i /><i /><i /></div>}

    <div className="intelligence-cards">
      <article><span><Users size={14} /> EARLY BUYERS</span><strong>{data?.earlyBuyers.length ?? "—"}</strong><small>Observed in recent mint history</small></article>
      <article><span><Users size={14} /> POSSIBLE RELATED WALLETS</span><strong>{data?.clusters.length ?? "—"}</strong><small>Same-slot and shared-funding observations only</small></article>
    </div>

    {Boolean(data?.alerts.length) && <div className="intelligence-alerts">{data?.alerts.map((alert, index) => <article className={`intelligence-alert intelligence-alert-${alert.severity}`} key={`${alert.type}-${index}`}><ShieldAlert size={14} /><div><strong>{alert.title}</strong><span>{alert.detail}</span></div></article>)}</div>}

    {data?.clusters.length ? <section className="intelligence-subsection"><h3>Possible related wallets</h3><div className="intelligence-clusters">{data.clusters.map(cluster => <article key={cluster.id}><strong>{cluster.wallets.length} wallets · {cluster.reason}</strong><div>{cluster.wallets.map(wallet => <WalletAddress key={wallet} address={wallet} />)}</div></article>)}</div></section> : null}

    <section className="intelligence-subsection">
      <div className="intelligence-subsection-heading"><h3>Recent wallet activity</h3><span>{watched.size} watched</span></div>
      <div className="intelligence-filters">
        <input aria-label="Search wallets" value={search} onChange={event => setSearch(event.target.value)} placeholder="Search wallet" />
        <label><input type="checkbox" checked={watchedOnly} onChange={event => setWatchedOnly(event.target.checked)} /> Watched wallets only</label>
      </div>
      <WalletTable rows={rows} watched={watched} onToggle={toggleWatch} emptyText={watchedOnly ? "No watched wallets match these filters." : mint ? "No recent wallet activity was returned for this mint." : "Open a token page to load recent wallet activity."} />
    </section>

    {mint && <section className="intelligence-subsection">
      <div className="intelligence-subsection-heading"><h3>Early buyers</h3><span>Earliest observed first</span></div>
      {data?.earlyBuyers.length ? <div className="intelligence-table-wrap"><table className="intelligence-table"><thead><tr><th>Wallet</th><th>Observed entry</th><th>Entry size</th><th>Slot</th><th>Recent activity</th></tr></thead><tbody>
        {data.earlyBuyers.map(row => <tr key={`early-${row.address}`}><td><WalletAddress address={row.address} /></td><td>{row.entryAt === null ? "Time unavailable" : new Date(row.entryAt).toLocaleString()}</td><td>{row.entryAmount === null ? "Unknown" : `${row.entryAmount.toLocaleString(undefined, { maximumFractionDigits: 5 })} ${row.entryUnit}`}</td><td>{row.slot ?? "—"}</td><td>{relativeTime(row.lastActiveAt)}</td></tr>)}
      </tbody></table></div> : <p className="intelligence-empty">No early buyers could be identified in the recent transaction sample.</p>}
    </section>}

    <section className="intelligence-subsection">
      <div className="intelligence-subsection-heading"><h3>Recent buy / sell activity</h3><span>{whaleRows.length} transactions</span></div>
      <div className="intelligence-filters">
        <select aria-label="Filter transfer activity by side" value={side} onChange={event => setSide(event.target.value as WhaleSide)}><option value="all">All sides</option><option value="buy">Buys</option><option value="sell">Sells</option></select>
        <select aria-label="Transfer amount unit" value={sizeUnit} onChange={event => setSizeUnit(event.target.value as WhaleUnit)}><option value="SOL">SOL amounts</option><option value="tokens">Token amounts</option></select>
        <input type="number" min="0" value={minimumSize} onChange={event => setMinimumSize(event.target.value)} placeholder="Any size" aria-label={`Minimum transfer amount in ${sizeUnit}`} />
      </div>
      {whaleRows.length > 0 ? (
        <div className="intelligence-whale-feed">
          {whaleRows.map((row, index) => <WhaleRow key={`${row.signature ?? row.timestamp ?? "transfer"}-${row.address}-${index}`} row={row} />)}
        </div>
      ) : (
        <p className="intelligence-empty">No whale transactions match these filters.</p>
      )}
    </section>

    {mint && <footer className="intelligence-footer"><Link href={`/token/${mint}`}>Back to token market</Link><span>Transfer activity is not a verified profitability signal. Review each wallet independently.</span></footer>}
  </section>;
}
