import { VersionedTransaction } from "@solana/web3.js";
import { jupiterFailureDiagnostic, type JupiterFailureDiagnostic } from "@/lib/jupiter-quote";
import { NATIVE_SOL_MINT } from "@/lib/token-identity";

export const SOL_MINT = NATIVE_SOL_MINT;

export type JupiterQuote = {
  inputMint: string;
  outputMint: string;
  inAmount: string;
  outAmount: string;
  requestId?: string;
  transaction?: string;
  priceImpactPct?: string;
  router?: string;
  mode?: string;
  feeBps?: number;
  feeMint?: string;
  feeAmount?: string;
  platformFee?: { amount?: string; feeBps?: number; feeMint?: string } | null;
  errorMessage?: string;
};

export type SimulationDiagnostics = JupiterFailureDiagnostic | {
  code: "metadata_unavailable" | "simulated" | "rpc_timeout" | "rpc_rate_limited" | "rpc_unavailable" | "simulation_failed" | "wallet_cannot_sign";
  message: string;
  detail?: string;
  rpcAttempts?: { endpoint: string; code: string }[];
};
export type SwapSimulation = { ok: boolean; error: string | null; unitsConsumed: number | null; logs: string[]; diagnostics?: SimulationDiagnostics };

export class JupiterApiError extends Error {
  constructor(message: string, readonly diagnostics: SimulationDiagnostics) { super(message); }
}

async function requestJson(url: string, options?: RequestInit) {
  let response: Response;
  try { response = await fetch(url, options); }
  catch { throw new JupiterApiError("Could not reach the SolGain swap service.", { code: "provider_unavailable", message: "The swap service could not be reached. Check the connection and retry." }); }
  const payload = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) {
    const diagnostics = payload.diagnostics && typeof payload.diagnostics === "object"
      ? payload.diagnostics as SimulationDiagnostics
      : jupiterFailureDiagnostic(payload, response.status);
    throw new JupiterApiError(diagnostics.message, diagnostics);
  }
  return payload;
}

export async function getJupiterQuote(inputMint: string, outputMint: string, amount: string, slippageBps: number) {
  const params = new URLSearchParams({ inputMint, outputMint, amount, slippageBps: String(slippageBps) });
  const payload = await requestJson(`/api/jupiter/quote?${params}`);
  if (typeof payload.outAmount !== "string") throw new Error(typeof payload.errorMessage === "string" ? payload.errorMessage : "Jupiter could not price this swap.");
  return payload as unknown as JupiterQuote;
}

export async function getJupiterSwapOrder(inputMint: string, outputMint: string, amount: string, slippageBps: number, taker: string, signal?: AbortSignal) {
  const params = new URLSearchParams({ inputMint, outputMint, amount, slippageBps: String(slippageBps), taker });
  const payload = await requestJson(`/api/jupiter/order?${params}`, { signal });
  if (!payload.transaction || !payload.requestId) throw new Error(typeof payload.errorMessage === "string" ? payload.errorMessage : "Jupiter could not build this swap.");
  return payload as unknown as JupiterQuote;
}

export async function simulateJupiterSwap(quote: JupiterQuote, signal?: AbortSignal): Promise<SwapSimulation> {
  if (!quote.transaction) throw new Error("An executable Jupiter order is required to simulate a swap.");
  try {
    return await requestJson("/api/jupiter/simulate", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ transaction: quote.transaction }), signal }) as SwapSimulation;
  } catch (error) {
    if (error instanceof JupiterApiError) {
      return { ok: false, error: error.message, unitsConsumed: null, logs: [], diagnostics: error.diagnostics };
    }
    throw error;
  }
}

export function getSwapErrorDiagnostics(error: unknown): SimulationDiagnostics {
  if (error instanceof JupiterApiError) return error.diagnostics;
  const message = error instanceof Error ? error.message : "The swap request failed.";
  if (/insufficient.?funds|insufficient (?:balance|lamports)|not enough.*(?:balance|funds|lamports)|attempt to debit|found no record of a prior credit/i.test(message)) return { code: "insufficient_funds", message: "The connected wallet does not have enough balance for this swap." };
  if (/token account|accountnotfound/i.test(message)) return { code: "missing_token_account", message: "A required token account is missing or cannot be created." };
  if (/rpc|network|timed out|timeout|temporarily unavailable|fetch failed/i.test(message)) return { code: "provider_unavailable", message: "The swap service or its RPC connection is unavailable. Please retry." };
  return { code: "provider_rejected", message };
}

function bytesToBase64(bytes: Uint8Array) {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 1) binary += String.fromCharCode(bytes[index]);
  return btoa(binary);
}

export async function executeJupiterSwap(quote: JupiterQuote, signTransaction: (transaction: VersionedTransaction) => Promise<VersionedTransaction>) {
  if (!quote.transaction || !quote.requestId) throw new Error("The Jupiter order expired. Request a new quote before signing.");
  const bytes = Uint8Array.from(atob(quote.transaction), character => character.charCodeAt(0));
  const transaction = VersionedTransaction.deserialize(bytes);
  const signed = await signTransaction(transaction);
  const payload = await requestJson("/api/jupiter/execute", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ signedTransaction: bytesToBase64(signed.serialize()), requestId: quote.requestId }),
  });
  if (payload.status !== "Success" || typeof payload.signature !== "string") throw new Error(typeof payload.error === "string" ? payload.error : "Jupiter could not confirm this swap.");
  return payload.signature;
}
