export type WalletActivity = {
  address: string;
  trades: number;
  lastActiveAt: number | null;
  entryAt: number | null;
  buys: number;
  sells: number;
  entryAmount: number | null;
  entryUnit: "SOL" | "tokens";
  slot: number | null;
  source: string | null;
};

export type WhaleActivity = {
  address: string;
  side: "buy" | "sell";
  amount: number;
  unit: "SOL" | "tokens";
  timestamp: number | null;
  slot: number | null;
  signature?: string;
};

export type WalletCluster = {
  id: string;
  wallets: string[];
  reason: string;
  combinedShare: number | null;
};

export type IntelligenceAlert = {
  type: "bundle" | "related";
  severity: "high" | "moderate" | "info";
  title: string;
  detail: string;
};

export type WalletIntelligenceData = {
  source: "helius" | "rpc" | "unavailable";
  status: "live" | "live-partial" | "unavailable";
  message: string;
  wallets: WalletActivity[];
  earlyBuyers: WalletActivity[];
  whaleActivity: WhaleActivity[];
  clusters: WalletCluster[];
  alerts: IntelligenceAlert[];
  observedAt: number;
};

export type RiskExplanation = {
  label: string;
  detail: string;
  severity: "high" | "moderate" | "info";
};

export function explainTokenRisk(
  risk: {
    mintAuthorityDisabled?: boolean;
    freezeAuthorityDisabled?: boolean;
    topHolderPct?: number;
    topTenPct?: number;
    liquidityLocked?: boolean;
    liquidityLockedPct?: number;
    providerRisks?: { name?: string; level?: string; description?: string }[];
  } | null,
  level: "high" | "moderate" | "low" | "unknown",
  alerts: RiskExplanation[] = [],
): RiskExplanation[] {
  const explanations: RiskExplanation[] = [];
  if (!risk) return [{ label: "Risk data incomplete", detail: "No risk evidence was returned; the rating is not a safety guarantee.", severity: "info" }, ...alerts];

  if (risk.mintAuthorityDisabled === false) explanations.push({ label: "Mint authority active", detail: "The issuer can mint additional supply; this materially increases the risk rating.", severity: "high" });
  else if (risk.mintAuthorityDisabled === true) explanations.push({ label: "Mint authority disabled", detail: "The issuer cannot mint additional supply, which lowers the mint-inflation risk signal.", severity: "info" });
  if (risk.freezeAuthorityDisabled === false) explanations.push({ label: "Freeze authority active", detail: "The issuer can freeze token accounts; this materially increases the risk rating.", severity: "high" });
  else if (risk.freezeAuthorityDisabled === true) explanations.push({ label: "Freeze authority disabled", detail: "The issuer cannot freeze token accounts, lowering the account-control risk signal.", severity: "info" });
  if (risk.topHolderPct !== undefined && risk.topHolderPct >= 50) explanations.push({ label: "Extreme top-holder concentration", detail: `One holder controls ${risk.topHolderPct.toFixed(1)}% of supply and can exert significant sell pressure.`, severity: "high" });
  else if (risk.topHolderPct !== undefined && risk.topHolderPct >= 10) explanations.push({ label: "Elevated top-holder concentration", detail: `The largest holder controls ${risk.topHolderPct.toFixed(1)}% of supply.`, severity: "moderate" });
  if (risk.topTenPct !== undefined && risk.topTenPct >= 40) explanations.push({ label: "Top-10 concentration", detail: `The ten largest holders control ${risk.topTenPct.toFixed(1)}% of supply, increasing coordinated sell risk.`, severity: risk.topTenPct >= 80 ? "high" : "moderate" });
  else if (risk.topTenPct !== undefined) explanations.push({ label: "Top-10 concentration below elevated threshold", detail: `The ten largest holders control ${risk.topTenPct.toFixed(1)}% of supply, reducing the concentration signal.`, severity: "info" });
  if (risk.liquidityLockedPct !== undefined && risk.liquidityLockedPct < 50) explanations.push({ label: "Limited locked liquidity", detail: `Only ${risk.liquidityLockedPct.toFixed(1)}% of reported LP is locked or burned, increasing withdrawal risk.`, severity: "moderate" });
  if (risk.liquidityLocked === true && risk.liquidityLockedPct !== undefined) explanations.push({ label: "Liquidity lock reported", detail: `${risk.liquidityLockedPct.toFixed(1)}% of reported LP is locked or burned; this reduces, but does not eliminate, liquidity risk.`, severity: "info" });

  for (const item of risk.providerRisks ?? []) {
    if (!item.name && !item.description) continue;
    explanations.push({
      label: item.name ?? "RugCheck signal",
      detail: item.description ?? `Provider-reported risk level: ${item.level ?? "unspecified"}.`,
      severity: /danger|high|critical/i.test(item.level ?? "") ? "high" : /warn|moderate/i.test(item.level ?? "") ? "moderate" : "info",
    });
  }
  explanations.push(...alerts);
  if (!explanations.length) explanations.push({
    label: level === "low" ? "No major configured risk threshold was triggered" : "Evidence is incomplete",
    detail: level === "low" ? "The available authority, holder, and liquidity checks met the low-risk rule; this is not an audit." : "One or more checks required for a stronger classification are unavailable or inconclusive.",
    severity: "info",
  });
  return explanations;
}

export async function fetchWalletIntelligence(mint?: string): Promise<WalletIntelligenceData> {
  const query = mint ? `?mint=${encodeURIComponent(mint)}` : "";
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 6_000);
  try {
    const response = await fetch(`/api/intelligence/wallets${query}`, {
      cache: "no-store",
      signal: controller.signal,
    });
    const payload = await response.json().catch(() => ({})) as WalletIntelligenceData & { error?: string };
    if (!response.ok) throw new Error(payload.error ?? "Wallet intelligence is temporarily unavailable.");
    return payload;
  } finally {
    window.clearTimeout(timeout);
  }
}
