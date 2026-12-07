export type TokenRiskEvidence = {
  mintAuthorityDisabled?: boolean;
  freezeAuthorityDisabled?: boolean;
  topHolderPct?: number;
  topTenPct?: number;
  liquidityLocked?: boolean;
  liquidityLockedPct?: number;
};

export type TokenRiskClassification = {
  level: "high" | "moderate" | "low" | "unknown";
  label: "High risk" | "Moderate risk" | "Low risk" | "Risk data incomplete";
};

export const deepVerifiedPoolTvlUsd = 100_000;

export function classifyTokenRisk(
  risk: TokenRiskEvidence | null | undefined,
  options: { verifiedToken: boolean; poolTvlUsd?: number | null },
): TokenRiskClassification {
  if (!risk) return { level: "unknown", label: "Risk data incomplete" };

  const mintAuthorityEnabled = risk.mintAuthorityDisabled === false;
  const freezeAuthorityEnabled = risk.freezeAuthorityDisabled === false;
  const topHolderPct = typeof risk.topHolderPct === "number" && Number.isFinite(risk.topHolderPct) ? risk.topHolderPct : undefined;
  const topTenPct = typeof risk.topTenPct === "number" && Number.isFinite(risk.topTenPct) ? risk.topTenPct : undefined;
  const liquidityLockedPct = typeof risk.liquidityLockedPct === "number" && Number.isFinite(risk.liquidityLockedPct) ? risk.liquidityLockedPct : undefined;

  if (mintAuthorityEnabled || freezeAuthorityEnabled || (topHolderPct !== undefined && topHolderPct >= 50)
    || (topTenPct !== undefined && topTenPct >= 80 && liquidityLockedPct === 0)) {
    return { level: "high", label: "High risk" };
  }

  const authoritiesDisabled = risk.mintAuthorityDisabled === true && risk.freezeAuthorityDisabled === true;
  const topHolderBelowHighRisk = topHolderPct !== undefined && topHolderPct < 50;
  const lowLiquidityLock = liquidityLockedPct !== undefined && liquidityLockedPct < 50;
  const concentratedTopTen = topTenPct !== undefined && topTenPct >= 40 && topTenPct <= 80;
  if (authoritiesDisabled && topHolderBelowHighRisk && (lowLiquidityLock || concentratedTopTen)) {
    return { level: "moderate", label: "Moderate risk" };
  }

  const deepVerifiedPool = options.verifiedToken
    && typeof options.poolTvlUsd === "number"
    && Number.isFinite(options.poolTvlUsd)
    && options.poolTvlUsd >= deepVerifiedPoolTvlUsd;
  if (authoritiesDisabled && topTenPct !== undefined && topTenPct < 40 && (risk.liquidityLocked === true || deepVerifiedPool)) {
    return { level: "low", label: "Low risk" };
  }

  return { level: "unknown", label: "Risk data incomplete" };
}
