import { PublicKey } from "@solana/web3.js";
import { NextRequest, NextResponse } from "next/server";
import { isRateLimited, isSameOrigin } from "@/lib/api-security";
import { birdeyeQuotaError, markBirdeyeQuota } from "@/lib/birdeye-server";
import { dexToken } from "@/lib/market-providers";
import { resolveTokenRegistry } from "@/lib/token-registry";
import { isNativeSolAddress } from "@/lib/token-identity";

type RegistrySnapshot = Awaited<ReturnType<typeof resolveTokenRegistry>> & { observedAt: number };
type CachedToken = { payload: unknown; cachedAt: number; verification?: { verified: boolean; observedAt: number }; registry?: RegistrySnapshot };
const tokenCache = new Map<string, CachedToken>();
const freshCacheMs = 60_000;
const staleCacheMs = 10 * 60_000;

function json(payload: unknown, status = 200, cache = "MISS") {
  return NextResponse.json(payload, { status, headers: { "Cache-Control": "no-store, max-age=0", "X-Token-Cache": cache } });
}

function providerVerification(payload: unknown) {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return undefined;
  const data = (payload as { data?: unknown }).data;
  if (data === null || typeof data !== "object" || Array.isArray(data)) return undefined;
  const token = data as Record<string, unknown>;
  if (typeof token.verified === "boolean") return token.verified;
  if (typeof token.isVerified === "boolean") return token.isVerified;
  if (typeof token.is_verified === "boolean") return token.is_verified;
  return undefined;
}

function preserveVerification(payload: unknown, verification: CachedToken["verification"]) {
  if (!verification || payload === null || typeof payload !== "object" || Array.isArray(payload)) return payload;
  const response = payload as Record<string, unknown>;
  const data = response.data;
  if (data === null || typeof data !== "object" || Array.isArray(data)) return payload;
  return {
    ...response,
    data: {
      ...(data as Record<string, unknown>),
      verified: verification.verified,
      solgainVerificationObservedAt: verification.observedAt,
    },
  };
}

function withoutVerification(payload: unknown) {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return payload;
  const response = payload as Record<string, unknown>;
  const data = response.data;
  if (data === null || typeof data !== "object" || Array.isArray(data)) return payload;
  const token = { ...(data as Record<string, unknown>) };
  delete token.verified;
  delete token.isVerified;
  delete token.is_verified;
  delete token.solgainVerificationObservedAt;
  return { ...response, data: token };
}

function withoutRegistryVerification(payload: unknown) {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return payload;
  const response = payload as Record<string, unknown>;
  const data = response.data;
  if (data === null || typeof data !== "object" || Array.isArray(data)) return payload;
  const token = { ...(data as Record<string, unknown>) };
  delete token.registryVerified;
  delete token.impersonates;
  delete token.officialMint;
  return { ...response, data: token };
}

function withRegistryVerification(payload: unknown, registry: Awaited<ReturnType<typeof resolveTokenRegistry>>) {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return payload;
  const response = payload as Record<string, unknown>;
  const data = response.data;
  if (data === null || typeof data !== "object" || Array.isArray(data)) return payload;
  const registryData: Record<string, unknown> = {};
  if (registry.verified !== undefined) registryData.registryVerified = registry.verified;
  if (registry.impersonates) registryData.impersonates = registry.impersonates;
  if (registry.officialMint) registryData.officialMint = registry.officialMint;
  return Object.keys(registryData).length ? { ...response, data: { ...(data as Record<string, unknown>), ...registryData } } : payload;
}

function tokenSymbol(payload: unknown) {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return undefined;
  const data = (payload as Record<string, unknown>).data;
  if (data === null || typeof data !== "object" || Array.isArray(data)) return undefined;
  const symbol = (data as Record<string, unknown>).symbol;
  return typeof symbol === "string" ? symbol : undefined;
}

async function birdeyeToken(address: string, apiKey: string) {
  const response = await fetch(`https://public-api.birdeye.so/defi/token_overview?address=${encodeURIComponent(address)}`, { headers: { "X-API-KEY": apiKey, "x-chain": "solana" }, cache: "no-store", signal: AbortSignal.timeout(8_000) });
  const payload = await response.json().catch(() => null);
  if (!response.ok) throw new Error(markBirdeyeQuota(payload, response.status) || `Birdeye ${response.status}`);
  return payload;
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ address: string }> }) {
  const { address: requestedAddress } = await params;
  if (!isSameOrigin(request)) return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
  let address: string;
  try { address = new PublicKey(requestedAddress).toBase58(); } catch { return NextResponse.json({ error: "Invalid Solana address." }, { status: 400 }); }
  const cached = tokenCache.get(address);
  if (cached && Date.now() - cached.cachedAt < freshCacheMs) {
    const verificationFresh = cached.verification && Date.now() - cached.verification.observedAt < staleCacheMs;
    const registryFresh = cached.registry && Date.now() - cached.registry.observedAt < staleCacheMs;
    const payload = verificationFresh ? cached.payload : withoutVerification(cached.payload);
    return json(registryFresh ? payload : withoutRegistryVerification(payload), 200, "HIT");
  }
  if (isRateLimited(request.headers, "market-token", 240, 60_000)) return NextResponse.json({ error: "Too many market requests." }, { status: 429 });

  const apiKey = process.env.BIRDEYE_API_KEY;
  try {
    const payload = apiKey && !birdeyeQuotaError() ? await birdeyeToken(address, apiKey) : null;
    if (payload) {
      const now = Date.now();
      const reportedVerification = providerVerification(payload);
      const cachedVerification = cached?.verification && now - cached.verification.observedAt < staleCacheMs ? cached.verification : undefined;
      const verification = reportedVerification === undefined
        ? cachedVerification
        : { verified: reportedVerification, observedAt: now };
      const resolvedRegistry = isNativeSolAddress(address) ? { verified: true } : await resolveTokenRegistry(address, tokenSymbol(payload));
      const cachedRegistry = cached?.registry && now - cached.registry.observedAt < staleCacheMs ? cached.registry : undefined;
      const registry = (resolvedRegistry.verified !== undefined || resolvedRegistry.impersonates)
        ? { ...resolvedRegistry, observedAt: now }
        : cachedRegistry ?? resolvedRegistry;
      const enriched = preserveVerification(payload, verification);
      const verifiedPayload = withRegistryVerification(enriched, registry);
      tokenCache.set(address, { payload: verifiedPayload, cachedAt: now, verification, registry: "observedAt" in registry ? registry : undefined });
      return json(verifiedPayload);
    }
  } catch { /* Continue with the public DexScreener provider. */ }

  try {
    const dexPayload = await dexToken(address);
    const now = Date.now();
    const verification = cached?.verification && now - cached.verification.observedAt < staleCacheMs ? cached.verification : undefined;
    const resolvedRegistry = isNativeSolAddress(address) ? { verified: true } : await resolveTokenRegistry(address, tokenSymbol(dexPayload));
    const cachedRegistry = cached?.registry && now - cached.registry.observedAt < staleCacheMs ? cached.registry : undefined;
    const registry = (resolvedRegistry.verified !== undefined || resolvedRegistry.impersonates)
      ? { ...resolvedRegistry, observedAt: now }
      : cachedRegistry ?? resolvedRegistry;
    const enriched = preserveVerification(dexPayload, verification);
    const payload = withRegistryVerification(enriched, registry);
    tokenCache.set(address, { payload, cachedAt: now, verification, registry: "observedAt" in registry ? registry : undefined });
    return json(payload);
  } catch {
    if (cached && Date.now() - cached.cachedAt < staleCacheMs) {
      const verificationFresh = cached.verification && Date.now() - cached.verification.observedAt < staleCacheMs;
      const registryFresh = cached.registry && Date.now() - cached.registry.observedAt < staleCacheMs;
      const payload = verificationFresh ? cached.payload : withoutVerification(cached.payload);
      return json(registryFresh ? payload : withoutRegistryVerification(payload), 200, "STALE");
    }
    return NextResponse.json({ error: "Market data is temporarily unavailable." }, { status: 502 });
  }
}
