"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowDownRight, ArrowUpRight, Check, ChevronDown, Copy, ExternalLink, Flame, Search, ShieldAlert, ShieldCheck, SlidersHorizontal, Sparkles, Wallet } from "lucide-react";
import { fetchBirdeyeDiscovery, fetchBirdeyeToken, fetchBirdeyeTokens, prefetchBirdeyeToken, readCachedBirdeyeTokens, searchBirdeyeTokens, type BirdeyeSearchToken } from "@/lib/birdeye";
import type { MarketToken } from "@/lib/market";
import { WatchlistButton } from "@/components/watchlist-button";
import { InstallAppButton } from "@/components/install-app-button";
import { ThemeToggle } from "@/components/theme-toggle";
import { useSolanaWallet } from "@/components/wallet-provider";
import { scoreMarketToken } from "@/lib/market-score";
import { setActiveToken } from "@/lib/active-token";
import { MobileDock } from "@/components/mobile-dock";
import { LiveCryptoNews } from "@/components/live-crypto-news";
import { ShareAppButton } from "@/components/share-app-button";

type MarketTab = "Trending" | "Top Gainers" | "Top Losers" | "New Launches" | "Memecoins";
const tabs: MarketTab[] = ["Trending", "Top Gainers", "Top Losers", "New Launches", "Memecoins"];
const marketFeedSize = 50;
const solanaAddress = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const price = (value: number) => value >= 1 ? `$${value.toLocaleString("en-US", { maximumFractionDigits: 2 })}` : value >= 0.01 ? `$${value.toFixed(4)}` : `$${value.toPrecision(3)}`;
const compact = (value: number) => new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1, style: "currency", currency: "USD" }).format(value);

function LivePrice({ value }: { value: number }) {
  const [displayed, setDisplayed] = useState(value);
  const displayedRef = useRef(value);

  useEffect(() => {
    const from = displayedRef.current;
    if (from === value || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      displayedRef.current = value;
      setDisplayed(value);
      return;
    }
    const start = performance.now();
    const duration = 850;
    let frame = 0;
    const animate = (now: number) => {
      const progress = Math.min(1, (now - start) / duration);
      const eased = 1 - (1 - progress) ** 3;
      const next = from + (value - from) * eased;
      displayedRef.current = next;
      setDisplayed(next);
      if (progress < 1) frame = window.requestAnimationFrame(animate);
    };
    frame = window.requestAnimationFrame(animate);
    return () => window.cancelAnimationFrame(frame);
  }, [value]);

  return <>{price(displayed)}</>;
}

function VerificationListBadge({ token }: { token: MarketToken }) {
  if (token.impersonates) return <span className="impersonator-list-badge"><ShieldAlert size={10} /> Impersonator</span>;
  if (token.providerVerification === "verified") return <span className="verified-list-badge" role="img" aria-label="Verified token" title="Verified"><Check size={10} /></span>;
  return null;
}

function TokenRow({ token, index, pinned, tick }: { token: MarketToken; index: number; pinned: boolean; tick?: "up" | "down" }) {
  const up = token.change >= 0;
  return <div className={`token-row${pinned ? " pinned-token" : ""}`}>
    <Link href={`/token/${token.address}`} className="token-identity" aria-label={`Open ${token.name} token page`} onClick={() => setActiveToken(token.address)} onMouseEnter={() => void prefetchBirdeyeToken(token.address)} onFocus={() => void prefetchBirdeyeToken(token.address)}><span className="rank">{String(index + 1).padStart(2, "0")}</span><span className="token-mark" style={{ "--token-color": token.color } as React.CSSProperties}>{token.symbol.slice(0, 2)}</span><span className="token-name"><strong>{token.name}</strong><small>{token.symbol} · {token.address.slice(0, 2)}…{token.address.slice(-3)} <VerificationListBadge token={token} /></small></span></Link>
    <div className={`metric price-metric ${tick ? `price-tick-${tick}` : ""}`}><strong><LivePrice value={token.price} /></strong><small>USD</small></div>
    <div className={`metric change ${up ? "positive" : "negative"}`}><strong>{up ? <ArrowUpRight size={13} /> : <ArrowDownRight size={13} />}{Math.abs(token.change).toFixed(1)}%</strong><small>{token.changeWindow.toUpperCase()}</small></div>
    <div className={`metric ${tick ? `price-tick-${tick}` : ""}`}><strong>{compact(token.volume24h)}</strong><small>24H VOL</small></div>
    <div className={`metric ${tick ? `price-tick-${tick}` : ""}`}><strong>{compact(token.marketCap)}</strong><small>MARKET CAP{token.unstableMarketCap ? " · ⚠️ Unstable Data" : ""}</small></div>
    <div className="metric liquidity"><strong>{token.liquidity === undefined ? "—" : compact(token.liquidity)}</strong><small>LIQUIDITY</small></div>
    <Link href={`/token/${token.address}`} className="market-detail" onClick={() => setActiveToken(token.address)}>Live chart</Link><div className="row-actions"><WatchlistButton address={token.address} /><Link href={`/token/${token.address}`} className="row-open" aria-label={`Open ${token.name}`} onClick={() => setActiveToken(token.address)}><ExternalLink size={14} /></Link></div>
  </div>;
}

function MobileTokenRow({ token, index, pinned, tick }: { token: MarketToken; index: number; pinned: boolean; tick?: "up" | "down" }) {
  const up = token.change >= 0;
  return <Link href={`/token/${token.address}`} className={`mobile-token-row${pinned ? " pinned-token" : ""}`} aria-label={`Open ${token.name} token page`} onClick={() => setActiveToken(token.address)} onMouseEnter={() => void prefetchBirdeyeToken(token.address)} onFocus={() => void prefetchBirdeyeToken(token.address)}>
    <span className="mobile-token-identity"><span className="mobile-token-icon"><span className="token-mark" style={{ "--token-color": token.color } as React.CSSProperties}>{token.symbol.slice(0, 2)}</span><span className="mobile-rank">{index + 1}</span></span><span className="mobile-token-copy"><span className="mobile-token-title"><strong>{token.name}</strong><VerificationListBadge token={token} /></span><small>{token.symbol}</small><em>{compact(token.marketCap)} MC{token.unstableMarketCap ? " · ⚠️ Unstable Data" : ""}</em></span></span>
    <span className={`mobile-token-quote ${tick ? `price-tick-${tick}` : ""}`}><strong><LivePrice value={token.price} /></strong><em className={up ? "positive" : "negative"}>{up ? "+" : ""}{token.change.toFixed(1)}% <small>24H</small></em></span>
  </Link>;
}

function EmptyTokenState({ error, onRelaxFilters }: { error: string; onRelaxFilters: () => void }) {
  return <div className="empty-state"><Search size={19} /><strong>{error ? "Live market data unavailable" : "No tokens match these filters"}</strong><span>{error ? "No cached or simulated prices are shown. Check your market-data connection and retry." : "Try less restrictive discovery filters to see more live tokens."}</span>{!error && <button type="button" className="relax-filters" onClick={onRelaxFilters}>Relax Filters</button>}</div>;
}

function SearchResults({ results, loading, error, onSelect }: { results: BirdeyeSearchToken[]; loading: boolean; error: string; onSelect: (token: BirdeyeSearchToken) => void }) {
  if (!loading && !error && !results.length) return null;
  return <div className="search-results" role="status" aria-live="polite">{loading ? <span className="search-result-status">Searching market data…</span> : error ? <span className="search-result-status">{error}</span> : results.length ? results.map(token => <button key={token.address} type="button" className="search-result" onMouseEnter={() => void prefetchBirdeyeToken(token.address)} onFocus={() => void prefetchBirdeyeToken(token.address)} onClick={() => onSelect(token)}><span className="token-mark" style={{ "--token-color": "#86a9d8" } as React.CSSProperties}>{token.symbol.slice(0, 2)}</span><span><strong>{token.name}</strong><small>{token.symbol} · {token.address.slice(0, 5)}…{token.address.slice(-5)}</small></span><em>Open token</em></button>) : <span className="search-result-status">No Solana tokens found.</span>}</div>;
}

function WalletButton() {
  const { publicKey: address, disconnect, connecting, openWalletModal } = useSolanaWallet();
  const [menuOpen, setMenuOpen] = useState(false);
  const [copyStatus, setCopyStatus] = useState("");

  const copyAddress = async () => {
    if (!address) return;
    try {
      await navigator.clipboard.writeText(address);
      setCopyStatus("Address copied");
    } catch {
      setCopyStatus("Could not copy address");
    }
  };

  return <div className="wallet-wrap">
    <button
      className={`wallet-button ${address ? "connected" : ""}`}
      onClick={() => {
        if (address) setMenuOpen(open => !open);
        else openWalletModal();
      }}
      disabled={connecting}
      title={address ? "Wallet options" : "Connect a Solana wallet"}
      aria-label={address ? `Wallet ${address.slice(0, 4)}…${address.slice(-4)}` : "Connect wallet"}
      aria-haspopup={address ? "menu" : undefined}
      aria-expanded={address ? menuOpen : undefined}
    >
      <Wallet size={15} />
      <span>{connecting ? "Connecting" : address ? `${address.slice(0, 4)}…${address.slice(-4)}` : "Connect wallet"}</span>
      <ChevronDown size={14} />
    </button>
    {address && menuOpen && <div className="wallet-account-menu" role="menu" aria-label="Connected wallet options">
      <button type="button" role="menuitem" onClick={() => void copyAddress()}>
        {copyStatus === "Address copied" ? <Check size={14} /> : <Copy size={14} />}
        {copyStatus || "Copy address"}
      </button>
      <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); void disconnect(); }}>
        Disconnect
      </button>
    </div>}
  </div>;
}

export default function Home() {
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<MarketTab>("Trending");
  const [tokens, setTokens] = useState<MarketToken[]>([]);
  const [additionalTokens, setAdditionalTokens] = useState<MarketToken[]>([]);
  const [pinnedTokens, setPinnedTokens] = useState<MarketToken[]>([]);
  const [visibleCount, setVisibleCount] = useState(marketFeedSize);
  const [nextOffset, setNextOffset] = useState(marketFeedSize);
  const [hasMore, setHasMore] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [paginationError, setPaginationError] = useState("");
  const [query, setQuery] = useState("");
  const [updated, setUpdated] = useState<Date | null>(null);
  const [refreshing, setRefreshing] = useState(true);
  const [error, setError] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [minimumLiquidity, setMinimumLiquidity] = useState("10000");
  const [minimumVolume, setMinimumVolume] = useState("5000");
  const [minimumScore, setMinimumScore] = useState("50");
  const [verifiedOnly, setVerifiedOnly] = useState(true);
  const [newPairsOnly, setNewPairsOnly] = useState(false);
  const [searchResults, setSearchResults] = useState<BirdeyeSearchToken[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [priceTicks, setPriceTicks] = useState<Record<string, "up" | "down">>({});
  const refreshInFlight = useRef(false);
  const loadMoreInFlight = useRef(false);
  const holderRefreshInFlight = useRef(false);
  const providerRetryAt = useRef(0);
  const priceSnapshot = useRef<Record<string, number>>({});
  const priceTickTimer = useRef<number | null>(null);
  const refreshHolders = useCallback(async (addresses: string[]) => {
    if (!addresses.length || holderRefreshInFlight.current) return;
    holderRefreshInFlight.current = true;
    try {
      const controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), 10_000);
      const response = await fetch(`/api/market/holders?addresses=${encodeURIComponent(addresses.join(","))}`, { cache: "no-store", signal: controller.signal }).finally(() => window.clearTimeout(timeout));
      if (!response.ok) return;
      const result = await response.json() as { holders?: Record<string, number> };
      const holders = result.holders ?? {};
      setTokens(current => current.map(token => typeof holders[token.address] === "number" ? { ...token, holders: holders[token.address] } : token));
      setPinnedTokens(current => current.map(token => typeof holders[token.address] === "number" ? { ...token, holders: holders[token.address] } : token));
    } catch { /* The market rows remain usable while holder data retries. */ }
    finally { holderRefreshInFlight.current = false; }
  }, []);
  const refresh = useCallback(async () => {
    if (document.visibilityState === "hidden" || Date.now() < providerRetryAt.current || refreshInFlight.current) return;
    refreshInFlight.current = true;
    setRefreshing(true);
    try {
      const specialized = activeTab === "New Launches" || activeTab === "Memecoins";
      const discovery = specialized ? await fetchBirdeyeDiscovery(activeTab === "New Launches" ? "launches" : "memecoins") : null;
      const live = discovery?.tokens ?? await fetchBirdeyeTokens({ limit: marketFeedSize });
      if (!live.length) throw new Error("The market providers returned no tokens.");
      const ticks: Record<string, "up" | "down"> = {};
      for (const token of live) {
        const previousPrice = priceSnapshot.current[token.address];
        if (previousPrice !== undefined && token.price !== previousPrice) ticks[token.address] = token.price > previousPrice ? "up" : "down";
      }
      priceSnapshot.current = Object.fromEntries(live.map(token => [token.address, token.price]));
      if (Object.keys(ticks).length) {
        setPriceTicks(ticks);
        if (priceTickTimer.current !== null) window.clearTimeout(priceTickTimer.current);
        priceTickTimer.current = window.setTimeout(() => { setPriceTicks({}); priceTickTimer.current = null; }, 900);
      }
      setTokens(previous => live.map(token => ({ ...token, holders: token.holders ?? previous.find(current => current.address === token.address)?.holders })));
      void refreshHolders(live.map(token => token.address));
      setUpdated(new Date()); setError("");
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "Live market data is currently unavailable. Please try again shortly.";
      if (/compute units|rate limit|too many/i.test(message)) {
        providerRetryAt.current = Date.now() + 5 * 60_000;
        setError("Birdeye quota is temporarily exhausted. Live refresh will retry in about five minutes.");
      } else setError(message);
    }
    finally { refreshInFlight.current = false; setRefreshing(false); }
  }, [activeTab, refreshHolders]);
  useEffect(() => {
    if (activeTab === "Trending") {
      const cached = readCachedBirdeyeTokens();
      if (cached) { priceSnapshot.current = Object.fromEntries(cached.value.map(token => [token.address, token.price])); setTokens(cached.value); setUpdated(new Date(cached.savedAt)); setRefreshing(false); }
    }
    const refreshWhenVisible = () => { if (document.visibilityState === "visible") void refresh(); };
    refreshWhenVisible();
    document.addEventListener("visibilitychange", refreshWhenVisible);
    // Ten seconds is responsive for REST data without rapidly exhausting a
    // provider's compute-unit quota. WebSocket streaming is the next step for
    // sub-second feeds on a provider plan that supports it.
    const timer = window.setInterval(refreshWhenVisible, 10_000);
    return () => { document.removeEventListener("visibilitychange", refreshWhenVisible); window.clearInterval(timer); if (priceTickTimer.current !== null) window.clearTimeout(priceTickTimer.current); };
  }, [activeTab, refresh]);

  useEffect(() => {
    const term = query.trim();
    if (!term || (term.length < 2 && !solanaAddress.test(term))) { setSearchResults([]); setSearchError(""); setSearching(false); return; }
    let active = true;
    const timer = window.setTimeout(() => {
      setSearching(true); setSearchError("");
      const lookup = solanaAddress.test(term)
        ? fetchBirdeyeToken(term).then(token => token ? [{ address: token.address, name: token.name, symbol: token.symbol, logoURI: token.logoURI }] : [])
        : searchBirdeyeTokens(term);
      void lookup.then(results => { if (active) setSearchResults(results); }).catch(error => { if (active) { setSearchResults([]); setSearchError(error instanceof Error ? error.message : "Search is unavailable."); } }).finally(() => { if (active) setSearching(false); });
    }, solanaAddress.test(term) ? 120 : 300);
    return () => { active = false; window.clearTimeout(timer); };
  }, [query]);

  const loadMore = async () => {
    if (loadMoreInFlight.current || !hasMore || activeTab === "New Launches" || activeTab === "Memecoins") return;
    loadMoreInFlight.current = true;
    setLoadingMore(true);
    setPaginationError("");
    const offset = nextOffset;
    try {
      const page = await fetchBirdeyeTokens({ offset, limit: marketFeedSize });
      if (!page.length) {
        setHasMore(false);
        return;
      }
      setAdditionalTokens(current => {
        const known = new Set([...tokens, ...current].map(token => token.address));
        return [...current, ...page.filter(token => {
          if (known.has(token.address)) return false;
          known.add(token.address);
          return true;
        })];
      });
      const next = offset + marketFeedSize;
      setNextOffset(next);
      setVisibleCount(current => current + marketFeedSize);
      setHasMore(page.length === marketFeedSize && next <= 5_000);
    } catch (reason) {
      setPaginationError(reason instanceof Error ? reason.message : "Could not load more market tokens.");
    } finally {
      loadMoreInFlight.current = false;
      setLoadingMore(false);
    }
  };

  const { visible } = useMemo(() => {
    const allTokens = Array.from(new Map([...tokens, ...additionalTokens].map(token => [token.address, token])).values());
    const tokensByAddress = new Map(allTokens.map(token => [token.address, token]));
    const filtered = allTokens.filter(token => {
      const score = scoreMarketToken(token);
      const isNew = token.createdAt !== undefined && token.createdAt <= Date.now() && Date.now() - token.createdAt < 7 * 24 * 60 * 60 * 1000;
      const excludedByVerifiedOnly = token.impersonates !== undefined || token.providerVerification === "unverified";
      return (token.liquidity ?? 0) >= Number(minimumLiquidity || 0)
        && token.volume24h >= Number(minimumVolume || 0)
        && score.total >= Number(minimumScore || 0)
        && (!verifiedOnly || !excludedByVerifiedOnly)
        && (!newPairsOnly || isNew);
    });
    const ranked = [...filtered].sort((left, right) => {
      const verificationRank = (token: MarketToken) => token.impersonates ? 3 : token.providerVerification === "unverified" ? 2 : token.providerVerification === "unknown" ? 1 : 0;
      const verificationDifference = verificationRank(left) - verificationRank(right);
      if (verificationDifference) return verificationDifference;
      if (activeTab === "Top Gainers") return right.change - left.change;
      if (activeTab === "Top Losers") return left.change - right.change;
      if (activeTab === "New Launches") return (right.createdAt ?? 0) - (left.createdAt ?? 0);
      return right.volume24h - left.volume24h;
    });
    const filteredAddresses = new Set(filtered.map(token => token.address));
    const pins = pinnedTokens.flatMap(token => {
      const current = tokensByAddress.get(token.address);
      return current && filteredAddresses.has(current.address) ? [current] : [];
    }).slice(0, visibleCount);
    const pinnedAddresses = new Set(pins.map(token => token.address));
    const pinnedRanked = [...pins, ...ranked.filter(token => !pinnedAddresses.has(token.address))];
    const verificationRank = (token: MarketToken) => token.impersonates ? 3 : token.providerVerification === "unverified" ? 2 : token.providerVerification === "unknown" ? 1 : 0;
    const trusted = [...pinnedRanked.filter(token => verificationRank(token) === 0), ...pinnedRanked.filter(token => verificationRank(token) === 1)];
    const untrusted = [...pinnedRanked.filter(token => verificationRank(token) === 2), ...pinnedRanked.filter(token => verificationRank(token) === 3)];
    // Trending may lead with a verified or unknown token, never an explicitly
    // unverified token or an address-based impersonator.
    const entries = activeTab === "Trending" ? trusted.length ? [...trusted, ...untrusted] : [] : [...trusted, ...untrusted];
    return { visible: entries.slice(0, visibleCount) };
  }, [activeTab, additionalTokens, minimumLiquidity, minimumScore, minimumVolume, newPairsOnly, pinnedTokens, tokens, verifiedOnly, visibleCount]);
  const pinnedAddresses = useMemo(() => new Set(pinnedTokens.map(token => token.address)), [pinnedTokens]);
  const totalVolume = visible.reduce((sum, token) => sum + token.volume24h, 0);
  const largestMover = visible.reduce<MarketToken | null>((best, token) => !best || token.change > best.change ? token : best, null);
  const submitSearch = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const term = query.trim();
    const address = solanaAddress.test(term) ? term : searchResults[0]?.address;
    if (!address) return;
    setActiveToken(address); router.push(`/token/${address}`);
  };
  const relaxFilters = () => {
    setMinimumLiquidity("0"); setMinimumVolume("0"); setMinimumScore("0"); setVerifiedOnly(false); setNewPairsOnly(false);
  };

  return <main className="terminal-shell">
    <header className="topbar"><Link href="/" className="brand" aria-label="solGain home"><span className="brand-mark"><i /></span><span>SOL<span>GAIN</span></span></Link><nav className="primary-nav" aria-label="Main navigation"><Link className="active" href="/pairs">Markets</Link><Link href="/portfolio">Portfolio</Link><Link href="/watchlist">Watchlist</Link><Link href="/wallets">Wallets</Link></nav><div className="topbar-actions"><div className="network-status"><i /> SOLANA MAINNET</div><ShareAppButton className="share-app-button" /><InstallAppButton /><ThemeToggle /><WalletButton /></div></header>
    <section className="market-main">
      <div className="market-heading">
        <div>
          <div className="eyebrow">TOKEN SCREENER</div>
          <div className="welcome-marquee" role="region" aria-label="SolGain ecosystem and data providers">
            <div className="welcome-marquee-heading">
              <h1 className="welcome-marquee-pill"><span className="solana-text">Welcome to SolGain</span></h1>
              <span className="welcome-marquee-divider" aria-hidden="true">·</span>
            </div>
            <div className="welcome-marquee-viewport" tabIndex={0}>
              <div className="welcome-marquee-track">
                {[0, 1].map(copy => <div className="welcome-marquee-group" key={copy} aria-hidden={copy === 1}>
                  <a className="welcome-marquee-pill welcome-marquee-link" href="https://www.coingecko.com/en/api" target="_blank" rel="noopener noreferrer" tabIndex={copy === 0 ? undefined : -1}>Powered by CoinGecko API</a>
                  <span className="welcome-marquee-divider" aria-hidden="true">·</span>
                  <span className="welcome-marquee-pill">Built on Solana</span>
                  <span className="welcome-marquee-divider" aria-hidden="true">·</span>
                  <span className="welcome-marquee-pill">Routed via Jupiter</span>
                  <span className="welcome-marquee-divider" aria-hidden="true">·</span>
                  <span className="welcome-marquee-pill">Indexed with Birdeye</span>
                </div>)}
              </div>
            </div>
          </div>
        </div>
        <div className="market-tools">
          <div className="market-search">
            <form className="search-box" onSubmit={submitSearch}>
              <Search size={16} />
              <input value={query} onChange={event => setQuery(event.target.value)} placeholder="Search token or address..." aria-label="Search tokens by name, ticker, or address" autoComplete="off" />
            </form>
            <SearchResults results={searchResults} loading={searching} error={searchError} onSelect={token => { setActiveToken(token.address); router.push(`/token/${token.address}`); }} />
          </div>
          <button className="filter-button" onClick={() => setFiltersOpen(open => !open)} aria-expanded={filtersOpen}><SlidersHorizontal size={14} /> Filters</button>
        </div>
      </div>
      {filtersOpen && <section className="discovery-filters" aria-label="Token discovery filters"><div><label>Min liquidity (USD)<input type="number" min="0" value={minimumLiquidity} onChange={event => setMinimumLiquidity(event.target.value)} /></label><label>Min 24h volume (USD)<input type="number" min="0" value={minimumVolume} onChange={event => setMinimumVolume(event.target.value)} /></label><label>Min transparent score<input type="number" min="0" max="100" value={minimumScore} onChange={event => setMinimumScore(event.target.value)} /></label></div><div className="discovery-toggles"><label><input type="checkbox" checked={verifiedOnly} onChange={event => setVerifiedOnly(event.target.checked)} /> Verified only</label><label><input type="checkbox" checked={newPairsOnly} onChange={event => setNewPairsOnly(event.target.checked)} /> New pairs (under 7 days)</label><button onClick={() => { setMinimumLiquidity("10000"); setMinimumVolume("5000"); setMinimumScore("50"); setVerifiedOnly(true); setNewPairsOnly(false); }}>Reset</button></div><p>Transparent score: liquidity (30), 24h activity (25), holder count (20), verification (15), and market cap (10). Authority and holder-concentration filters remain available on each token&apos;s live safety scan.</p></section>}
      <div className="market-strip"><div className="live-label"><i /> {error ? "MARKET UNAVAILABLE" : "LIVE MARKET"}</div><div className="market-stat"><small>24H VOLUME</small><strong>{compact(totalVolume)}</strong></div><div className="market-stat"><small>TOP 24H MOVER</small><strong>{largestMover?.symbol ?? "—"}</strong><em className={largestMover && largestMover.change >= 0 ? "positive" : "negative"}>{largestMover ? `${largestMover.change >= 0 ? "+" : ""}${largestMover.change.toFixed(1)}%` : "—"}</em></div><div className="market-signal"><span><Sparkles size={14} /></span><small>DATA MODE</small><strong>{error ? "Unavailable" : "Live feed"}</strong></div></div>
      <section className="tokens-section" aria-labelledby="tokens-heading">      <div className="section-topline"><div className="tab-list" role="tablist" aria-label="Token rankings">{tabs.map(tab => <button key={tab} role="tab" data-market-tab={tab} aria-selected={activeTab === tab} className={activeTab === tab ? "selected" : ""} onClick={() => { if (tab !== activeTab) { setRefreshing(true); setAdditionalTokens([]); setVisibleCount(marketFeedSize); setNextOffset(marketFeedSize); setHasMore(tab !== "New Launches" && tab !== "Memecoins"); setPaginationError(""); setActiveTab(tab); } }}>{tab === "Trending" && <Flame size={14} />}{tab}</button>)}</div><div className="table-status"><i className={refreshing ? "refreshing" : ""} />{error ? "Market data unavailable" : refreshing ? `Loading ${activeTab}…` : "Market data live"}<span>·</span>{updated ? `Updated ${updated.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}` : "Syncing market"}</div></div>
        <div className="token-table" role="table" aria-labelledby="tokens-heading"><div className="table-header" role="row"><span id="tokens-heading" role="columnheader">TOKEN <ChevronDown size={12} /></span><span role="columnheader">PRICE</span><span role="columnheader">24H CHANGE</span><span role="columnheader">24H VOLUME</span><span role="columnheader">MARKET CAP</span><span role="columnheader">LIQUIDITY</span><span role="columnheader">DETAILS</span><span role="columnheader" /></div>{visible.length ? visible.map((token, index) => <TokenRow key={token.address} token={token} index={index} pinned={pinnedAddresses.has(token.address)} tick={priceTicks[token.address]} />) : <EmptyTokenState error={error} onRelaxFilters={relaxFilters} />}</div>
        <div className="mobile-token-list" role="list">{visible.length ? visible.map((token, index) => <MobileTokenRow key={token.address} token={token} index={index} pinned={pinnedAddresses.has(token.address)} tick={priceTicks[token.address]} />) : <EmptyTokenState error={error} onRelaxFilters={relaxFilters} />}</div>
        <div className="table-footer">
          {paginationError && <span role="alert">{paginationError}</span>}
          {hasMore && activeTab !== "New Launches" && activeTab !== "Memecoins" && tokens.length >= marketFeedSize && <button type="button" onClick={() => void loadMore()} disabled={loadingMore || refreshing}>{loadingMore ? "Loading next page…" : "Load next 50-token page"}</button>}
          <span>Search results open the selected token terminal.</span>
        </div></section>
      <footer className="page-footer"><span>Live market data from Birdeye, DexScreener, and GeckoTerminal</span><div><span><ShieldCheck size={13} /> Non-custodial</span><span><Sparkles size={13} /> Data may be delayed</span><Link href="/terms">Terms & risk</Link><Link href="/privacy">Privacy</Link></div></footer></section>
    <LiveCryptoNews />
    <MobileDock active="markets" />
  </main>;
}
