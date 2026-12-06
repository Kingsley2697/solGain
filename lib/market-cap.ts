export type MarketCapSource = { price: number; circulatingSupply?: number; reportedMarketCap?: number };
export type MarketCap = { value: number; circulatingSupply?: number; unstable: boolean };
type CachedMarketCap = MarketCap & { observedAt: number };

const cache = new Map<string, CachedMarketCap>();
const cachePrefix = "solgain:market-cap:v1:";
const consistencyWindowMs = 60_000;
const unstableWindowMs = 60 * 60_000;

function read(address: string): CachedMarketCap | undefined {
  const memory = cache.get(address);
  if (memory) return memory;
  if (typeof window === "undefined") return undefined;
  try {
    const saved = JSON.parse(sessionStorage.getItem(cachePrefix + address) ?? "null") as CachedMarketCap | null;
    if (!saved || !Number.isFinite(saved.value) || !Number.isFinite(saved.observedAt)) return undefined;
    cache.set(address, saved);
    return saved;
  } catch { return undefined; }
}

function write(address: string, value: CachedMarketCap) {
  cache.set(address, value);
  if (typeof window === "undefined") return;
  try { sessionStorage.setItem(cachePrefix + address, JSON.stringify(value)); } catch { /* Cache is only a consistency aid. */ }
}

function finite(value: number | undefined) { return value !== undefined && Number.isFinite(value) && value > 0; }

/** The one market-cap resolver for every client market screen; it is keyed by mint address only. */
export function getMarketCap(tokenAddress: string, source: MarketCapSource): MarketCap {
  const address = tokenAddress.trim();
  const now = Date.now();
  const supply = finite(source.circulatingSupply) ? source.circulatingSupply : undefined;
  const candidate = supply && finite(source.price) ? source.price * supply : finite(source.reportedMarketCap) ? source.reportedMarketCap! : 0;
  const previous = read(address);
  if (!candidate && previous) return previous;
  const unstable = Boolean(previous && previous.value > 0 && candidate > 0 && now - previous.observedAt <= unstableWindowMs && Math.abs(candidate - previous.value) / previous.value > 5);
  if (previous && now - previous.observedAt < consistencyWindowMs) {
    const next = { ...previous, unstable: previous.unstable || unstable };
    if (next.unstable !== previous.unstable) write(address, next);
    return next;
  }
  const next: CachedMarketCap = { value: candidate, circulatingSupply: supply ?? previous?.circulatingSupply, unstable, observedAt: now };
  write(address, next);
  return next;
}
