/** Normalizes the small subset of a Jupiter order response consumed by clients. */
export type JupiterFailureDiagnostic = {
  code: "configuration_missing" | "insufficient_funds" | "missing_token_account" | "provider_rate_limited" | "provider_unavailable" | "provider_rejected";
  message: string;
  detail?: string;
  rpcAttempts?: { endpoint: string; code: string }[];
};

export function jupiterFailureDiagnostic(payload: unknown, status: number): JupiterFailureDiagnostic {
  const record = payload !== null && typeof payload === "object" && !Array.isArray(payload)
    ? payload as Record<string, unknown>
    : {};
  const message = [record.errorMessage, record.error, record.message, record.detail]
    .find(value => typeof value === "string" && value.trim()) as string | undefined;
  const detail = message?.trim() ?? `Jupiter rejected the request (HTTP ${status}).`;
  const normalized = detail.toLowerCase();
  if (/insufficient.?funds|insufficient (?:balance|lamports)|not enough.*(?:balance|funds|lamports)|attempt to debit|found no record of a prior credit/.test(normalized)) {
    return { code: "insufficient_funds", message: "The connected wallet does not have enough balance for this swap." };
  }
  if (/associated token account|token account.*(?:missing|not found)|accountnotfound/.test(normalized)) {
    return { code: "missing_token_account", message: "A required token account is missing or cannot be created." };
  }
  if (status === 429 || /rate.?limit|too many requests/.test(normalized)) {
    return { code: "provider_rate_limited", message: "Jupiter is rate-limiting swap requests. Please retry shortly." };
  }
  if (status >= 500 || /timed out|timeout|network|fetch failed|temporarily unavailable/.test(normalized)) {
    return { code: "provider_unavailable", message: "Jupiter could not complete the swap request. Please retry shortly." };
  }
  return { code: "provider_rejected", message: detail };
}

export function getPriceImpactPercent(value: string | undefined) {
  if (value === undefined || !value.trim()) return null;
  const ratio = Number(value);
  return Number.isFinite(ratio) && ratio >= 0 && ratio <= 1 ? ratio * 100 : null;
}

export function getEstimatedPriceImpactPercent(orderValueUsd: number, poolTvlUsd: number | null | undefined) {
  if (!Number.isFinite(orderValueUsd) || orderValueUsd <= 0 || typeof poolTvlUsd !== "number" || !Number.isFinite(poolTvlUsd) || poolTvlUsd <= 0) return null;
  return orderValueUsd / poolTvlUsd * 100;
}

export function normalizeJupiterQuote(payload: unknown) {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return payload;
  const quote = { ...(payload as Record<string, unknown>) };
  // Swap V2 identifies `priceImpact` as the canonical field and retains
  // `priceImpactPct` for compatibility. Some incomplete quotes carry -1 in
  // the compatibility field, so it must not override a valid canonical value.
  const impact = [quote.priceImpact, quote.priceImpactPct]
    .map(value => typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN)
    .find(value => Number.isFinite(value) && value >= 0 && value <= 1);
  // Jupiter encodes price impact as a fraction (0.01 = 1%). Negative values,
  // including its -1 incomplete-route sentinel, are not a usable metric.
  if (impact !== undefined) quote.priceImpactPct = String(impact);
  else delete quote.priceImpactPct;
  delete quote.priceImpact;
  return quote;
}
