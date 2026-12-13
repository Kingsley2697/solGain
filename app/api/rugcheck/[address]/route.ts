import { Connection, PublicKey } from "@solana/web3.js";
import { NextResponse } from "next/server";
import { isRateLimited } from "@/lib/api-security";
import { isNativeSolAddress } from "@/lib/token-identity";
import { getSolanaRpcUrls } from "@/lib/solana-rpc";
import { createSupabaseServiceClient } from "@/lib/supabase-server";

type RugCheckReport = {
  score_normalized?: number;
  score_normalised?: number;
  risks?: { name?: string; level?: string; value?: string; description?: string }[];
  topHolders?: { address?: string; amount?: number; decimals?: number; pct?: number; uiAmount?: number; owner?: string }[];
  markets?: { lp?: { lpLockedPct?: unknown; lpBurnedPct?: unknown; lpLockedUSD?: unknown } }[];
};
type CheckDiagnostic = { code: "rpc_rate_limited" | "rpc_unavailable" | "provider_rate_limited" | "provider_unavailable"; message: string };
type RiskSnapshot = Record<string, unknown>;
type StoredRiskSnapshot = { explanations_json?: unknown; updated_at?: string | null };
const snapshotTtlMs = 5 * 60_000;

class InvalidMintAccountError extends Error {}

async function getMintInfo(mint: PublicKey) {
  let lastError: unknown;
  const endpoints = getSolanaRpcUrls();
  for (const endpoint of endpoints) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2_500);
    try {
      const connection = new Connection(endpoint, {
        commitment: "confirmed",
        disableRetryOnRateLimit: true,
        fetch: (input, init) => fetch(input, { ...init, signal: controller.signal }),
      });
      const response = await connection.getParsedAccountInfo(mint);
      const data = response.value?.data;
      if (data && "parsed" in data && data.parsed?.type === "mint") return data.parsed.info as { mintAuthority?: unknown; freezeAuthority?: unknown; decimals?: unknown };
      throw new InvalidMintAccountError("The supplied address is not an SPL token mint.");
    } catch (error) {
      if (error instanceof InvalidMintAccountError) throw error;
      lastError = error;
    } finally { clearTimeout(timer); }
  }
  throw new Error(`Mint account lookup failed on all ${endpoints.length} configured RPC endpoints: ${lastError instanceof Error ? lastError.message : "RPC request failed."}`);
}

function providerPercent(value: unknown) {
  const number = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isFinite(number) && number >= 0 && number <= 100 ? number : undefined;
}

function mintDecimals(value: unknown) {
  const decimals = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isInteger(decimals) && decimals >= 0 && decimals <= 255 ? decimals : undefined;
}

function rpcDiagnostic(error: unknown): CheckDiagnostic {
  const detail = error instanceof Error ? error.message : String(error);
  return /429|rate limit|too many requests/i.test(detail)
    ? { code: "rpc_rate_limited", message: "Solana RPC rate-limited the mint-authority lookup." }
    : { code: "rpc_unavailable", message: "Solana RPC did not complete the mint-authority lookup." };
}

function reportDiagnostic(response: Response | null, failed: boolean): CheckDiagnostic | undefined {
  if (!failed && response?.ok) return undefined;
  if (response?.status === 429) return { code: "provider_rate_limited", message: "RugCheck rate-limited the liquidity and holder lookup." };
  return { code: "provider_unavailable", message: "RugCheck did not complete the liquidity and holder lookup." };
}

function validSnapshot(value: unknown): value is RiskSnapshot {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function cachedSnapshot(value: unknown): RiskSnapshot | null {
  if (!validSnapshot(value)) return null;
  const snapshot = value.snapshot;
  return validSnapshot(snapshot) ? snapshot : null;
}

function riskLevel(score: number | null) {
  if (score === null) return "unknown";
  if (score >= 80) return "critical";
  if (score >= 60) return "high";
  if (score >= 30) return "moderate";
  return "low";
}

function developerStatus(mintAuthority: unknown, freezeAuthority: unknown) {
  const mintDisabled = mintAuthority === null;
  const freezeDisabled = freezeAuthority === null;
  if (mintDisabled && freezeDisabled) return "mint-and-freeze-disabled";
  if (mintDisabled) return "mint-disabled";
  if (freezeDisabled) return "freeze-disabled";
  if (typeof mintAuthority === "string" || typeof freezeAuthority === "string") return "authority-enabled";
  return "unknown";
}

export async function GET(request: Request, { params }: { params: Promise<{ address: string }> }) {
  const { address } = await params;
  try {
    if (isNativeSolAddress(address)) return NextResponse.json({
      assetKind: "native", scanStatus: "native", score: null, decimals: 9,
      holders: [],
    }, { headers: { "Cache-Control": "no-store" } });
    let mint: PublicKey;
    try { mint = new PublicKey(address); }
    catch { return NextResponse.json({ error: "Invalid Solana address.", diagnostics: { code: "invalid_address" } }, { status: 400 }); }
    if (isRateLimited(request.headers, "rugcheck", 30, 60_000)) return NextResponse.json({ error: "Too many safety scans. Please wait a minute." }, { status: 429 });
    const supabase = createSupabaseServiceClient();
    let staleSnapshot: RiskSnapshot | null = null;
    if (supabase) {
      const { data } = await supabase.from("token_risk_snapshots")
        .select("explanations_json,updated_at").eq("mint_address", mint.toBase58()).maybeSingle<StoredRiskSnapshot>();
      const cached = cachedSnapshot(data?.explanations_json);
      if (cached) {
        staleSnapshot = cached;
        const observedAt = new Date(data?.updated_at ?? "").getTime();
        if (Number.isFinite(observedAt) && Date.now() - observedAt < snapshotTtlMs) {
          return NextResponse.json(staleSnapshot, { headers: { "Cache-Control": "private, max-age=60", "X-Risk-Snapshot": "fresh" } });
        }
      }
    }
    const [mintResult, reportResult] = await Promise.allSettled([
      getMintInfo(mint),
      fetch(`https://api.rugcheck.xyz/v1/tokens/${mint.toBase58()}/report`, { cache: "no-store", signal: AbortSignal.timeout(8_000) }),
    ]);
    const parsed = mintResult.status === "fulfilled" ? mintResult.value : undefined;
    const reportResponse = reportResult.status === "fulfilled" ? reportResult.value : null;
    const report = reportResponse?.ok ? await reportResponse.json().catch(() => null) as RugCheckReport | null : null;
    const authorityDiagnostic = mintResult.status === "rejected" ? rpcDiagnostic(mintResult.reason) : undefined;
    const liquidityDiagnostic = reportDiagnostic(reportResponse, reportResult.status === "rejected" || report === null);
    // Do not discard a successful source when the other source is temporarily
    // unavailable. Authority status and LP status describe different data and
    // must stay independently observable in the UI.
    if (!parsed && !report) {
      if (staleSnapshot) return NextResponse.json(staleSnapshot, { headers: { "Cache-Control": "private, max-age=30", "X-Risk-Snapshot": "stale" } });
      const diagnostic = authorityDiagnostic ?? liquidityDiagnostic ?? { code: "rpc_unavailable" as const, message: "Neither safety data source returned a result." };
      return NextResponse.json({ error: "Safety data is temporarily unavailable.", diagnostics: diagnostic }, { status: 503 });
    }
    const holders = (report?.topHolders ?? []).slice(0, 10).map(holder => ({
      address: holder.owner || holder.address || "Unknown account",
      amount: Number(holder.uiAmount) || (Number(holder.amount) || 0) / 10 ** (Number(holder.decimals) || 0),
      percentage: Number(holder.pct) || 0,
    }));
    const topTenHolders = report?.topHolders?.slice(0, 10) ?? [];
    const holderPercentages = topTenHolders.map(holder => holder.pct);
    const holderPercentagesKnown = holderPercentages.length > 0 && holderPercentages.every((percentage): percentage is number => typeof percentage === "number" && Number.isFinite(percentage));
    const topHolderPct = typeof topTenHolders[0]?.pct === "number" && Number.isFinite(topTenHolders[0].pct) ? topTenHolders[0].pct : undefined;
    const topTenPct = holderPercentagesKnown ? holderPercentages.reduce((sum, percentage) => sum + percentage, 0) : undefined;
    const mintAuthority = parsed?.mintAuthority;
    const freezeAuthority = parsed?.freezeAuthority;
    const decimals = mintDecimals(parsed?.decimals);
    const securedLiquidity = (report?.markets ?? []).flatMap(market => {
      const locked = providerPercent(market.lp?.lpLockedPct);
      const burned = providerPercent(market.lp?.lpBurnedPct);
      const pct = locked === undefined ? burned : burned === undefined ? locked : Math.max(locked, burned);
      return pct === undefined ? [] : [pct];
    });
    const lockedPct = securedLiquidity.length ? Math.max(...securedLiquidity) : undefined;
    const reportedScore = report?.score_normalized ?? report?.score_normalised;
    const score = typeof reportedScore === "number" && Number.isFinite(reportedScore) ? Math.max(0, Math.min(100, Math.round(reportedScore))) : null;
    const bundleDetected = (report?.risks ?? []).some(risk => /bundle/i.test(`${risk.name ?? ""} ${risk.description ?? ""}`));
    const snapshot = {
      assetKind: "spl-token", scanStatus: parsed && report ? "complete" : parsed ? "mint-only" : "report-only",
      score,
      liquidityLocked: lockedPct === undefined ? undefined : lockedPct >= 95,
      liquidityLockedPct: lockedPct,
      mintAuthorityDisabled: typeof mintAuthority === "string" ? false : mintAuthority === null ? true : undefined,
      freezeAuthorityDisabled: typeof freezeAuthority === "string" ? false : freezeAuthority === null ? true : undefined,
      decimals,
      topHolderPct,
      topTenPct,
      holders,
      risks: report?.risks ?? [],
      diagnostics: {
        ...(authorityDiagnostic ? { authority: authorityDiagnostic } : {}),
        ...(liquidityDiagnostic ? { liquidity: liquidityDiagnostic } : {}),
      },
    };
    if (supabase) {
      // Await this write before completing the request so the next scan can
      // consistently use the persisted snapshot instead of racing a detached
      // promise.
      const { error } = await supabase.from("token_risk_snapshots").upsert({
        mint_address: mint.toBase58(),
        risk_score: score,
        risk_level: riskLevel(score),
        top10_pct: topTenPct ?? null,
        liquidity_locked_pct: lockedPct ?? null,
        dev_status: developerStatus(mintAuthority, freezeAuthority),
        bundle_detected: bundleDetected,
        explanations_json: { snapshot },
        updated_at: new Date().toISOString(),
      }, { onConflict: "mint_address" });
      if (error) console.error("Could not cache token risk snapshot.", error.message);
    }
    return NextResponse.json(snapshot, { headers: { "Cache-Control": "private, max-age=60" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to scan token risk.";
    const invalidMint = error instanceof InvalidMintAccountError;
    const rateLimited = /429|rate limit|too many requests/i.test(message);
    return NextResponse.json({
      error: invalidMint ? message : rateLimited ? "The Solana RPC is rate-limited. Mint authority data could not be checked." : "Mint authority data could not be retrieved from the configured Solana RPC endpoints.",
      diagnostics: { code: invalidMint ? "invalid_mint" : rateLimited ? "rpc_rate_limited" : "rpc_unavailable" },
    }, { status: invalidMint ? 422 : rateLimited ? 503 : 503 });
  }
}
