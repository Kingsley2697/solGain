import { NATIVE_SOL_MINT } from "@/lib/token-identity";
import type { MarketToken } from "@/lib/market";
import { classifyTokenRisk } from "@/lib/token-risk";

export type TokenVerificationStatus = "verified" | "unverified_checks_loaded" | "unverified" | "unknown" | "registry_unavailable" | "impersonator";
export type TokenVerificationRiskData = {
  mintAuthorityDisabled?: boolean;
  freezeAuthorityDisabled?: boolean;
  topHolderPct?: number;
  topTenPct?: number;
  liquidityLocked?: boolean;
  liquidityLockedPct?: number;
};

export type TokenVerificationState = {
  status: TokenVerificationStatus;
  label: string;
  verified: boolean;
  requiresAcknowledgement: boolean;
  checksLoaded: boolean;
};

function hasResolvedRiskChecks(risk: TokenVerificationRiskData | null | undefined) {
  const validPercentage = (value: number | undefined) => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100;
  return risk !== null && risk !== undefined
    && typeof risk.mintAuthorityDisabled === "boolean"
    && typeof risk.freezeAuthorityDisabled === "boolean"
    && validPercentage(risk.topHolderPct)
    && validPercentage(risk.topTenPct)
    && typeof risk.liquidityLocked === "boolean"
    && validPercentage(risk.liquidityLockedPct);
}

export function getTokenVerificationState(
  token: Pick<MarketToken, "address" | "providerVerification" | "registryVerified" | "impersonates">,
  risk?: TokenVerificationRiskData | null,
): TokenVerificationState {
  const checksLoaded = hasResolvedRiskChecks(risk);
  if (token.address === NATIVE_SOL_MINT || token.registryVerified === true || token.providerVerification === "verified") {
    return { status: "verified", label: "Verified", verified: true, requiresAcknowledgement: false, checksLoaded };
  }
  if (token.impersonates) return { status: "impersonator", label: "Impersonator", verified: false, requiresAcknowledgement: true, checksLoaded };
  if (classifyTokenRisk(risk, { verifiedToken: false }).level === "high") {
    return { status: "unverified", label: "Unverified — High risk", verified: false, requiresAcknowledgement: true, checksLoaded };
  }
  if (checksLoaded && (token.registryVerified === false || token.providerVerification === "unverified")) {
    return { status: "unverified_checks_loaded", label: "Unverified (Checks loaded)", verified: false, requiresAcknowledgement: true, checksLoaded };
  }
  if (checksLoaded) return { status: "registry_unavailable", label: "Verification unavailable (checks loaded)", verified: false, requiresAcknowledgement: true, checksLoaded };
  return { status: "unknown", label: "Community / Unverified", verified: false, requiresAcknowledgement: true, checksLoaded: false };
}
