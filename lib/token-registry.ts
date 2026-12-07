type RegistryResult = { verified: boolean | undefined; source?: "jupiter" | "coingecko"; impersonates?: string; officialMint?: string };
type CacheEntry = { result: RegistryResult; expiresAt: number };
type RecordValue = Record<string, unknown>;

const cache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<RegistryResult>>();
const cacheTtlMs = 30 * 60_000;

function asRecord(value: unknown): RecordValue | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as RecordValue : null;
}

function records(payload: unknown): RecordValue[] {
  const root = asRecord(payload);
  const candidates = Array.isArray(payload) ? payload : Array.isArray(root?.data) ? root.data : [];
  return candidates.map(asRecord).filter((record): record is RecordValue => record !== null);
}

function isJupiterVerifiedToken(token: RecordValue) {
  const tags = Array.isArray(token.tags) ? token.tags : [];
  return token.verified === true || token.isVerified === true || tags.some(tag => tag === "verified");
}

function jupiterVerified(payload: unknown, mint: string): boolean | undefined {
  const match = records(payload).find(token => token.address === mint || token.id === mint);
  if (!match) return false;
  return isJupiterVerifiedToken(match);
}

async function checkJupiter(mint: string): Promise<boolean | undefined> {
  const apiKey = process.env.JUPITER_API_KEY;
  if (!apiKey) return undefined;
  try {
    const response = await fetch(`https://api.jup.ag/tokens/v2/search?query=${encodeURIComponent(mint)}`, {
      headers: { "x-api-key": apiKey },
      cache: "no-store",
      signal: AbortSignal.timeout(5_000),
    });
    if (response.status === 404) return false;
    if (!response.ok) return undefined;
    return jupiterVerified(await response.json(), mint);
  } catch {
    return undefined;
  }
}

async function findJupiterImpersonator(mint: string, symbol: string | undefined): Promise<{ name: string; address: string } | undefined> {
  const apiKey = process.env.JUPITER_API_KEY;
  const normalizedSymbol = symbol?.trim().toLowerCase();
  if (!apiKey || !normalizedSymbol) return undefined;
  try {
    const response = await fetch(`https://api.jup.ag/tokens/v2/search?query=${encodeURIComponent(normalizedSymbol)}`, {
      headers: { "x-api-key": apiKey },
      cache: "no-store",
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) return undefined;
    const candidate = records(await response.json()).find(token =>
      typeof token.address === "string"
      && token.address !== mint
      && typeof token.symbol === "string"
      && token.symbol.trim().toLowerCase() === normalizedSymbol
      && isJupiterVerifiedToken(token)
      && typeof token.name === "string",
    );
    if (!candidate || typeof candidate.name !== "string" || typeof candidate.address !== "string") return undefined;
    return { name: candidate.name, address: candidate.address };
  } catch {
    return undefined;
  }
}

async function checkCoinGecko(mint: string): Promise<boolean | undefined> {
  const proKey = process.env.COINGECKO_PRO_API_KEY;
  const demoKey = process.env.COINGECKO_DEMO_API_KEY;
  const requests: { url: string; headers: HeadersInit }[] = [];
  if (proKey) requests.push({ url: `https://pro-api.coingecko.com/api/v3/coins/solana/contract/${encodeURIComponent(mint)}`, headers: { "x-cg-pro-api-key": proKey } });
  if (demoKey) requests.push({ url: `https://api.coingecko.com/api/v3/coins/solana/contract/${encodeURIComponent(mint)}`, headers: { "x-cg-demo-api-key": demoKey } });
  requests.push({ url: `https://api.coingecko.com/api/v3/coins/solana/contract/${encodeURIComponent(mint)}`, headers: {} });

  for (const request of requests) {
    try {
      const response = await fetch(request.url, { headers: request.headers, cache: "no-store", signal: AbortSignal.timeout(5_000) });
      if (response.status === 404) return false;
      if (!response.ok) continue;
      const payload = asRecord(await response.json());
      const platforms = asRecord(payload?.platforms);
      const registeredMint = platforms?.solana;
      return typeof payload?.id === "string" && (typeof registeredMint !== "string" || registeredMint === mint);
    } catch {
      continue;
    }
  }
  return undefined;
}

async function lookup(mint: string, symbol?: string): Promise<RegistryResult> {
  const [jupiter, coingecko, impersonator] = await Promise.all([checkJupiter(mint), checkCoinGecko(mint), findJupiterImpersonator(mint, symbol)]);
  if (jupiter === true) return { verified: true, source: "jupiter" };
  if (coingecko === true) return { verified: true, source: "coingecko" };
  if (impersonator) return { verified: false, impersonates: impersonator.name, officialMint: impersonator.address };
  if (jupiter === false || coingecko === false) return { verified: false };
  return { verified: undefined };
}

export function resolveTokenRegistry(mint: string, symbol?: string): Promise<RegistryResult> {
  const cacheKey = `${mint}:${symbol?.trim().toLowerCase() ?? ""}`;
  const existing = cache.get(cacheKey);
  if (existing && existing.expiresAt > Date.now()) return Promise.resolve(existing.result);
  const pending = inFlight.get(cacheKey);
  if (pending) return pending;
  const request = lookup(mint, symbol).then(result => {
    cache.set(cacheKey, { result, expiresAt: Date.now() + cacheTtlMs });
    return result;
  }).finally(() => inFlight.delete(cacheKey));
  inFlight.set(cacheKey, request);
  return request;
}
