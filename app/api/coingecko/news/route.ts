import { NextRequest, NextResponse } from "next/server";
import { isRateLimited, isSameOrigin } from "@/lib/api-security";

type NewsItem = { id: string; title: string; url: string; image: string | null; source_name: string; posted_at: number; related_coin_ids: string[] };
type RecordValue = Record<string, unknown>;

const ANALYST_NEWS = "https://pro-api.coingecko.com/api/v3/news?per_page=15";
const COINDESK_RSS = "https://www.coindesk.com/arc/outboundfeeds/rss/";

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

function decodeXml(value: string) {
  return value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#x([0-9a-f]+);/gi, (_match, code: string) => {
      const point = Number.parseInt(code, 16);
      return point <= 0x10ffff ? String.fromCodePoint(point) : "";
    })
    .replace(/&#(\d+);/g, (_match, code: string) => {
      const point = Number.parseInt(code, 10);
      return point <= 0x10ffff ? String.fromCodePoint(point) : "";
    })
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .trim();
}

function xmlTag(item: string, tag: string) {
  const escapedTag = tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`<${escapedTag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escapedTag}>`, "i").exec(item);
  return match ? decodeXml(match[1]) : "";
}

function normalizeCoinDeskRss(payload: string, focusCoin?: string): NewsItem[] {
  const items = payload.match(/<item(?:\s[^>]*)?>[\s\S]*?<\/item>/gi) ?? [];
  return items.flatMap(item => {
    const title = xmlTag(item, "title");
    const url = xmlTag(item, "link");
    if (!title || !/^https?:\/\//i.test(url)) return [];
    const description = xmlTag(item, "description");
    const categories = (item.match(/<category(?:\s[^>]*)?>[\s\S]*?<\/category>/gi) ?? [])
      .map(category => decodeXml(category.replace(/^<category(?:\s[^>]*)?>|<\/category>$/gi, "")))
      .join(" ");
    const searchable = `${title} ${description} ${categories}`.toLowerCase();
    const normalizedFocus = focusCoin?.replace(/-/g, " ").toLowerCase();
    const matchesFocus = !normalizedFocus || (normalizedFocus === "solana"
      ? /\bsolana\b|\bsol\b/i.test(searchable)
      : searchable.includes(normalizedFocus));
    if (!matchesFocus) return [];
    const media = /<media:content\b[^>]*\burl=(?:"([^"]+)"|'([^']+)')[^>]*\/?>/i.exec(item);
    const id = xmlTag(item, "guid") || url;
    return [{
      id,
      title,
      url,
      image: media ? decodeXml(media[1] ?? media[2]) : null,
      source_name: "CoinDesk",
      posted_at: unix(xmlTag(item, "pubDate")),
      related_coin_ids: normalizedFocus === "solana" ? ["solana"] : [],
    }];
  });
}

export async function GET(request: NextRequest) {
  if (!isSameOrigin(request)) return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
  if (isRateLimited(request.headers, "coingecko-news", 30, 60_000)) return NextResponse.json({ error: "Too many news requests." }, { status: 429 });
  const coinId = validCoinGeckoSlug(request.nextUrl.searchParams.get("coin_id"));
  const coingeckoKey = (process.env.COINGECKO_PRO_API_KEY ?? "").trim();
  if (!coingeckoKey) {
    console.warn("[news] CoinGecko Pro API key is not configured; trying CoinDesk RSS.");
  } else {
    const url = new URL(ANALYST_NEWS);
    if (coinId) url.searchParams.set("coin_id", coinId);
    try {
      const response = await fetch(url, {
        headers: { "x-cg-pro-api-key": coingeckoKey },
        next: { revalidate: 120 },
        signal: AbortSignal.timeout(3_500),
      });
      if (response.ok) {
        const articles = normalizeAnalyst(await response.json());
        if (articles.length) return NextResponse.json({ articles, source: "coingecko" }, { headers: { "Cache-Control": "s-maxage=120, stale-while-revalidate=240" } });
        console.warn("[news] CoinGecko Analyst news returned no usable articles; trying CoinDesk RSS.");
      } else {
        console.warn(`[news] CoinGecko Analyst news returned ${response.status}; trying CoinDesk RSS.`);
      }
    } catch (error) {
      console.warn("[news] CoinGecko Analyst news request failed; trying CoinDesk RSS.", error);
    }
  }

  try {
    const response = await fetch(COINDESK_RSS, { next: { revalidate: 300 }, signal: AbortSignal.timeout(4_000) });
    if (!response.ok) throw new Error(`CoinDesk RSS returned ${response.status}`);
    const articles = normalizeCoinDeskRss(await response.text(), coinId ?? undefined);
    return NextResponse.json({ articles, source: "coindesk" }, { headers: { "Cache-Control": "s-maxage=300, stale-while-revalidate=600" } });
  } catch (error) {
    console.warn("[news] CoinDesk RSS fallback failed.", error);
    return NextResponse.json({ articles: [], source: "unavailable", error: "Live news providers are temporarily unavailable." }, { status: 502, headers: { "Cache-Control": "no-store" } });
  }
}
