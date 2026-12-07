import { PublicKey } from "@solana/web3.js";
import { NextRequest, NextResponse } from "next/server";
import { isRateLimited, isSameOrigin } from "@/lib/api-security";
import { birdeyeQuotaError, markBirdeyeQuota } from "@/lib/birdeye-server";
import { dexToken } from "@/lib/market-providers";
import { normalizeNativeSolAddress } from "@/lib/token-identity";

type CachedToken = { payload: unknown; cachedAt: number; verification?: { verified: boolean; observedAt: number } };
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
  try { address = normalizeNativeSolAddress(new PublicKey(requestedAddress).toBase58()); } catch { return NextResponse.json({ error: "Invalid Solana address." }, { status: 400 }); }
  const cached = tokenCache.get(address);
  if (cached && Date.now() - cached.cachedAt < freshCacheMs) {
    const verificationFresh = cached.verification && Date.now() - cached.verification.observedAt < staleCacheMs;
    return json(verificationFresh ? cached.payload : withoutVerification(cached.payload), 200, "HIT");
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
      const enriched = preserveVerification(payload, verification);
      tokenCache.set(address, { payload: enriched, cachedAt: now, verification });
      return json(enriched);
    }
  } catch { /* Continue with the public DexScreener provider. */ }

  try {
    const dexPayload = await dexToken(address);
    const now = Date.now();
    const verification = cached?.verification && now - cached.verification.observedAt < staleCacheMs ? cached.verification : undefined;
    const payload = preserveVerification(dexPayload, verification);
    tokenCache.set(address, { payload, cachedAt: now, verification });
    return json(payload);
  } catch {
    if (cached && Date.now() - cached.cachedAt < staleCacheMs) {
      const verificationFresh = cached.verification && Date.now() - cached.verification.observedAt < staleCacheMs;
      return json(verificationFresh ? cached.payload : withoutVerification(cached.payload), 200, "STALE");
    }
    return NextResponse.json({ error: "Market data is temporarily unavailable." }, { status: 502 });
  }
}
