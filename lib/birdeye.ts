import type { MarketToken, ProviderVerification } from "@/lib/market";
import { getMarketCap } from "@/lib/market-cap";
import { isNativeSolAddress } from "@/lib/token-identity";

type ApiToken = {
  address?: string;
  name?: string;
  symbol?: string;
  price?: number;
  priceChange1hPercent?: number;
  priceChange24hPercent?: number;
  v24hChangePercent?: number;
  v24hUSD?: number;
  mc?: number;
  marketCap?: number;
  fdv?: number;
  fullyDilutedValuation?: number;
  circulatingSupply?: number;
  circulating_supply?: number;
  totalSupply?: number;
  total_supply?: number;
  holder?: number;
  holderCount?: number;
  holder_count?: number;
  holders?: number;
  liquidity?: number;
  verified?: boolean;
  isVerified?: boolean;
  is_verified?: boolean;
  registryVerified?: boolean;
  impersonates?: string;
  officialMint?: string;
  solgainVerificationObservedAt?: number;
  creationTime?: number | string;
  createdAt?: number | string;
  logoURI?: string;
};

type ApiResponse = { success?: boolean; data?: { tokens?: ApiToken[] }; fallback?: boolean; source?: string };
type OverviewResponse = { success?: boolean; data?: ApiToken & { liquidity?: number; mc?: number } };
export type BirdeyeSearchToken = { address: string; name: string; symbol: string; logoURI?: string };
export type BirdeyeDiscovery = { tokens: MarketToken[]; fallback: boolean; source: string };
type SearchResponse = { items?: BirdeyeSearchToken[]; error?: string };
type CachedValue<T> = { value: T; savedAt: number };
const colors = ["#86a9d8", "#e1a56f", "#9b8acb", "#76b7a5", "#c78091", "#a5a663"];
const marketCacheKey = "solgain:market-cache:v5";
const tokenCachePrefix = "solgain:token-cache:v4:";
const tokenVerificationCachePrefix = "solgain:token-verification-cache:v1:";
const browserCacheMs = 10 * 60_000;
const tokenRequests = new Map<string, Promise<MarketToken | null>>();
const requestTimeoutMs = 10_000;

async function fetchJson(url: string) {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), requestTimeoutMs);
  try { return await fetch(url, { cache: "no-store", signal: controller.signal }); }
  catch (error) { throw new Error(error instanceof DOMException && error.name === "AbortError" ? "The live data request timed out. Please retry." : "The live data request failed. Please retry."); }
  finally { window.clearTimeout(timeout); }
}

async function responsePayload(response: Response) {
  const payload = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) {
    const message = typeof payload.error === "string" ? payload.error : typeof payload.message === "string" ? payload.message : `Birdeye request failed (${response.status})`;
    throw new Error(message);
  }
  return payload;
}

function numberOrUndefined(value: unknown) {
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

function timestampOrUndefined(value: unknown) {
  if (typeof value === "string" && !/^\d+(\.\d+)?$/.test(value)) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  const timestamp = Number(value);
  if (!Number.isFinite(timestamp) || timestamp <= 0) return undefined;
  return timestamp < 10_000_000_000 ? timestamp * 1000 : timestamp;
}

function providerVerification(token: ApiToken): ProviderVerification {
  if (token.address && isNativeSolAddress(token.address)) return "native";
  if (token.registryVerified === true) return "verified";
  const value = typeof token.verified === "boolean" ? token.verified
    : typeof token.isVerified === "boolean" ? token.isVerified
      : typeof token.is_verified === "boolean" ? token.is_verified
        : undefined;
  return value === true ? "verified" : value === false ? "unverified" : "unknown";
}

function readCache<T>(key: string): CachedValue<T> | null {
  if (typeof window === "undefined") return null;
  try {
    const cached = JSON.parse(sessionStorage.getItem(key) ?? "null") as CachedValue<T> | null;
    return cached && Date.now() - cached.savedAt < browserCacheMs ? cached : null;
  } catch { return null; }
}

function writeCacheAt<T>(key: string, value: T, savedAt: number) {
  if (typeof window === "undefined") return;
  try { sessionStorage.setItem(key, JSON.stringify({ value, savedAt } satisfies CachedValue<T>)); } catch { /* Storage is an optional speed-up. */ }
}

function writeCache<T>(key: string, value: T) {
  writeCacheAt(key, value, Date.now());
}

function mapToken(token: ApiToken, index = 0): MarketToken | null {
  if (!token.address || !token.name || !token.symbol) return null;
  // Raw mint supply is decimals-scaled. Only use provider circulating supply,
  // which is already in display units, for every market-cap calculation.
  const circulatingSupply = numberOrUndefined(token.circulatingSupply ?? token.circulating_supply);
  const marketCap = getMarketCap(token.address, {
    price: Number(token.price) || 0,
    circulatingSupply,
    reportedMarketCap: numberOrUndefined(token.mc ?? token.marketCap),
  });
  return {
    address: token.address,
    name: token.name,
    symbol: token.symbol,
    price: Number(token.price) || 0,
    change: Number(token.priceChange1hPercent ?? token.v24hChangePercent ?? token.priceChange24hPercent) || 0,
    changeWindow: token.priceChange1hPercent === undefined ? "24h" : "1h",
    volume24h: Number(token.v24hUSD) || 0,
    marketCap: marketCap.value,
    fdv: numberOrUndefined(token.fdv ?? token.fullyDilutedValuation),
    circulatingSupply: marketCap.circulatingSupply,
    totalSupply: numberOrUndefined(token.totalSupply ?? token.total_supply),
    holders: numberOrUndefined(token.holder ?? token.holderCount ?? token.holder_count ?? token.holders),
    liquidity: numberOrUndefined(token.liquidity),
    providerVerification: providerVerification(token),
    registryVerified: token.registryVerified,
    impersonates: token.impersonates,
    officialMint: token.officialMint,
    unstableMarketCap: marketCap.unstable,
    createdAt: timestampOrUndefined(token.creationTime ?? token.createdAt),
    logoURI: token.logoURI,
    color: colors[index % colors.length],
  };
}

export function readCachedBirdeyeTokens() { return readCache<MarketToken[]>(marketCacheKey); }
export function readCachedBirdeyeToken(address: string) { return readCache<MarketToken>(tokenCachePrefix + address); }

export async function fetchBirdeyeTokens({ offset = 0, limit = 50 }: { offset?: number; limit?: number } = {}): Promise<MarketToken[]> {
  const params = new URLSearchParams({ offset: String(offset), limit: String(limit) });
  const response = await fetchJson(`/api/market/tokens?${params}`);
  const payload = await responsePayload(response) as ApiResponse;
  if (!payload.success) throw new Error("Birdeye rejected the market request.");
  const tokens = (payload.data?.tokens ?? []).flatMap((token, index) => {
    const mapped = mapToken({ ...token, priceChange1hPercent: undefined }, index);
    return mapped ? [mapped] : [];
  });
  if (offset === 0) writeCache(marketCacheKey, tokens);
  return tokens;
}

export async function fetchBirdeyeToken(address: string): Promise<MarketToken | null> {
  const response = await fetchJson(`/api/market/token/${encodeURIComponent(address)}`);
  const payload = await responsePayload(response) as OverviewResponse;
  if (!payload.success) throw new Error("Birdeye rejected the token request.");
  const mapped = payload.data ? mapToken(payload.data) : null;
  if (!mapped) return null;
  const cachedVerification = readCache<ProviderVerification>(tokenVerificationCachePrefix + address);
  const token = mapped.providerVerification === "unknown" && cachedVerification && cachedVerification.value !== "unknown"
    ? { ...mapped, providerVerification: cachedVerification.value }
    : mapped;
  if (mapped.providerVerification !== "unknown") {
    const observedAt = payload.data?.solgainVerificationObservedAt;
    writeCacheAt(tokenVerificationCachePrefix + address, mapped.providerVerification, Number.isFinite(observedAt) ? Number(observedAt) : Date.now());
  }
  writeCache(tokenCachePrefix + address, token);
  return token;
}

export function prefetchBirdeyeToken(address: string) {
  const existing = tokenRequests.get(address);
  if (existing) return existing;
  const request = fetchBirdeyeToken(address).catch(() => null).finally(() => tokenRequests.delete(address));
  tokenRequests.set(address, request);
  return request;
}

export async function searchBirdeyeTokens(query: string): Promise<BirdeyeSearchToken[]> {
  const response = await fetchJson(`/api/market/search?q=${encodeURIComponent(query)}`);
  const payload = await responsePayload(response) as SearchResponse;
  return payload.items ?? [];
}

export async function fetchBirdeyeDiscovery(feed: "launches" | "memecoins"): Promise<BirdeyeDiscovery> {
  const response = await fetchJson(`/api/market/discovery?feed=${feed}`);
  const payload = await responsePayload(response) as ApiResponse;
  if (!payload.success) throw new Error("Birdeye rejected the discovery request.");
  const tokens = (payload.data?.tokens ?? []).flatMap((token, index) => {
    const mapped = mapToken(token, index);
    return mapped ? [mapped] : [];
  });
  return { tokens, fallback: payload.fallback === true, source: payload.source ?? "Birdeye live feed" };
}
