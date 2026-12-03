import { NextRequest, NextResponse } from "next/server";
import { isRateLimited, isSameOrigin } from "@/lib/api-security";

type NewsItem = { id: string; title: string; url: string; image: string | null; source_name: string; posted_at: number; related_coin_ids: string[] };
type RecordValue = Record<string, unknown>;

const ANALYST_NEWS = "https://pro-api.coingecko.com/api/v3/news?per_page=15";
const CRYPTOCOMPARE_NEWS = "https://min-api.cryptocompare.com/data/v2/news/?lang=EN";

function record(value: unknown): RecordValue { return value !== null && typeof value === "object" && !Array.isArray(value) ? value as RecordValue : {}; }
function text(value: unknown) { return typeof value === "string" ? value.trim() : ""; }
function unix(value: unknown) { const candidate = typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) / 1000 : NaN; return Number.isFinite(candidate) ? Math.floor(candidate > 10_000_000_000 ? candidate / 1000 : candidate) : Math.floor(Date.now() / 1000); }
function coins(value: unknown) { return (Array.isArray(value) ? value : []).flatMap(item => { const row = record(item); const id = text(row.id ?? row.coin_id ?? item); return id ? [id.toLowerCase()] : []; }); }
function validCoinGeckoSlug(value: string | null) {
  if (!value || value !== value.toLowerCase() || value.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)) return null;
  if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value)) return null;
  return value;
}

function normalizeAnalyst(payload: unknown): NewsItem[] {
  const root = record(payload); const data = root.data ?? payload; const dataRecord = record(data);
  const rows = Array.isArray(data) ? data : Array.isArray(dataRecord.data) ? dataRecord.data : Array.isArray(dataRecord.news) ? dataRecord.news : Array.isArray(root.news) ? root.news : [];
  return rows.flatMap(raw => {
    const row = record(raw); const attributes = record(row.attributes); const publisher = record(attributes.publisher ?? row.publisher);
    const title = text(attributes.title ?? row.title); const url = text(attributes.url ?? attributes.news_url ?? row.url);
    if (!title || !/^https?:\/\//i.test(url)) return [];
    return [{ id: text(row.id ?? attributes.id) || url, title, url, image: text(attributes.image ?? attributes.image_url ?? row.image) || null, source_name: text(publisher.name ?? attributes.source_name ?? attributes.source ?? row.source_name) || "CoinGecko", posted_at: unix(attributes.published_at ?? attributes.created_at ?? row.published_at), related_coin_ids: coins(attributes.related_coin_ids ?? attributes.coins ?? row.related_coin_ids) }];
  });
}

function normalizeCryptoCompare(payload: unknown, focusCoin?: string): NewsItem[] {
  const root = record(payload); const rows = Array.isArray(root.Data) ? root.Data : [];
  const normalized = rows.flatMap(raw => {
    const row = record(raw); const title = text(row.title); const url = text(row.url);
    if (!title || !/^https?:\/\//i.test(url)) return [];
    const categories = text(row.categories).toLowerCase(); const body = text(row.body).toLowerCase();
    const textContent = `${categories} ${title.toLowerCase()} ${body}`;
    const solana = /(^|[ ,|])sol(ana)?([ ,|]|$)/i.test(categories) || /\bsolana\b/i.test(`${title} ${body}`);
    const focus = focusCoin ? textContent.includes(focusCoin.replace(/-/g, " ")) : false;
    const related = [...(solana ? ["solana"] : []), ...(focus && focusCoin && focusCoin !== "solana" ? [focusCoin] : [])];
    return [{ id: text(row.id ?? row.guid) || url, title, url, image: text(row.imageurl ?? row.image) || null, source_name: text(row.source_info && record(row.source_info).name) || text(row.source) || "CryptoCompare", posted_at: unix(row.published_on ?? row.publishedAt), related_coin_ids: related } satisfies NewsItem];
  });
  return normalized.sort((left, right) => {
    const score = (item: NewsItem) => Number(Boolean(focusCoin && item.related_coin_ids.includes(focusCoin))) * 2 + Number(item.related_coin_ids.includes("solana"));
    return score(right) - score(left);
  });
}

export async function GET(request: NextRequest) {
  if (!isSameOrigin(request)) return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
  if (isRateLimited(request.headers, "coingecko-news", 30, 60_000)) return NextResponse.json({ error: "Too many news requests." }, { status: 429 });
  const coinId = validCoinGeckoSlug(request.nextUrl.searchParams.get("coin_id"));
  const key = (process.env.COINGECKO_PRO_API_KEY || "").trim();
  const headers = { "x-cg-pro-api-key": key };
  const fetchCoinGecko = async (slug?: string) => {
    const url = new URL(ANALYST_NEWS);
    if (slug) url.searchParams.set("coin_id", slug);
    try {
      const response = await fetch(url, { headers, next: { revalidate: 120 }, signal: AbortSignal.timeout(9_000) });
      if (!response.ok) return [];
      return normalizeAnalyst(await response.json());
    } catch {
      return [];
    }
  };
  const coinArticles = coinId ? await fetchCoinGecko(coinId) : [];
  if (coinArticles.length) return NextResponse.json({ articles: coinArticles, source: "coingecko" }, { headers: { "Cache-Control": "s-maxage=120, stale-while-revalidate=240" } });
  const generalArticles = await fetchCoinGecko();
  if (generalArticles.length) return NextResponse.json({ articles: generalArticles, source: "coingecko" }, { headers: { "Cache-Control": "s-maxage=120, stale-while-revalidate=240" } });
  try {
    const response = await fetch(CRYPTOCOMPARE_NEWS, { next: { revalidate: 120 }, signal: AbortSignal.timeout(9_000) });
    if (!response.ok) throw new Error("CryptoCompare unavailable");
    const articles = normalizeCryptoCompare(await response.json(), coinId ?? undefined);
    if (articles.length) return NextResponse.json({ articles, source: "cryptocompare" }, { headers: { "Cache-Control": "s-maxage=120, stale-while-revalidate=240" } });
    throw new Error("CryptoCompare returned no news");
  } catch {
    return NextResponse.json({ articles: [], source: "unavailable", error: "Live news is temporarily unavailable." }, { status: 502 });
  }
}
