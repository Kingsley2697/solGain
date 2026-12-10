"use client";

import { useEffect, useState } from "react";
import Image from "next/image";
import { ExternalLink, Newspaper } from "lucide-react";

type Article = { id: string; title: string; url: string; image: string | null; source_name: string; posted_at: number; related_coin_ids: string[] };
type Filter = "all" | "solana";
type NewsSource = "coingecko" | "coindesk" | "unavailable";

function relativeTime(timestamp: number) {
  const minutes = Math.max(0, Math.floor((Date.now() - timestamp * 1_000) / 60_000));
  if (minutes < 1) return "now"; if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60); return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
}

export function LiveCryptoNews() {
  const [filter, setFilter] = useState<Filter>("all");
  const [articles, setArticles] = useState<Article[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [source, setSource] = useState<NewsSource>("coingecko");
  useEffect(() => {
    let active = true; const load = async () => {
      setLoading(true);
      try {
        const response = await fetch(`/api/coingecko/news${filter === "solana" ? "?coin_id=solana" : ""}`);
        const payload = await response.json() as { articles?: Article[]; error?: string; source?: NewsSource };
        if (!response.ok) throw new Error(payload.error || `News request failed (${response.status}).`);
        if (active) {
          setArticles((payload.articles ?? []).slice(0, 5));
          setSource(payload.source ?? "unavailable");
          setLoadError(false);
        }
      } catch {
        if (active) {
          setLoadError(true);
          setSource("unavailable");
        }
      }
      finally { if (active) setLoading(false); }
    };
    setArticles([]);
    setLoadError(false);
    void load(); const timer = window.setInterval(load, 120_000); return () => { active = false; window.clearInterval(timer); };
  }, [filter]);
  const sourceLabel = source === "coindesk" ? "Data by CoinDesk" : source === "unavailable" ? "News source unavailable" : "Data by CoinGecko";
  return <section className="live-news" aria-label="Live Crypto News">
    <div className="live-news-heading"><strong><Newspaper size={15} /> Live Crypto News</strong><span>{sourceLabel}</span></div>
    <div className="news-filters" role="tablist" aria-label="News filter"><button className={filter === "all" ? "selected" : ""} onClick={() => setFilter("all")} role="tab" aria-selected={filter === "all"}>All Crypto</button><button className={filter === "solana" ? "selected" : ""} onClick={() => setFilter("solana")} role="tab" aria-selected={filter === "solana"}>Solana</button></div>
    {loading && !articles.length ? <p className="news-state">Loading market headlines…</p> : articles.length ? <div className="news-list">{articles.map(article => <a key={article.id} href={article.url} target="_blank" rel="noreferrer" className="news-item"><span className="news-image">{article.image ? <Image src={article.image} alt="" width={30} height={30} unoptimized /> : <Newspaper size={16} />}</span><span className="news-copy"><strong>{article.title}</strong><small><b>{article.source_name}</b> · {relativeTime(article.posted_at)}</small></span><ExternalLink size={13} /></a>)}</div> : loadError ? <p className="news-state">The news feed is temporarily unavailable. Please try again shortly.</p> : <p className="news-state">No {filter === "solana" ? "Solana " : ""}headlines are available right now.</p>}
  </section>;
}
