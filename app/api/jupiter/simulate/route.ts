import { Connection, VersionedTransaction } from "@solana/web3.js";
import { NextRequest, NextResponse } from "next/server";
import { exceedsContentLength, isRateLimited, isSameOrigin } from "@/lib/api-security";
import type { SimulationDiagnostics } from "@/lib/jupiter";
import { getSolanaRpcUrls } from "@/lib/solana-rpc";

export const runtime = "nodejs";

type RpcAttempt = { endpoint: string; code: "rpc_timeout" | "rpc_rate_limited" | "rpc_unavailable" };

class RpcFallbackError extends Error {
  constructor(readonly attempts: RpcAttempt[]) { super("Simulation is temporarily unavailable across all configured RPC endpoints."); }
}

function rpcFailureCode(error: unknown): RpcAttempt["code"] {
  const message = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
  if (message.includes("timed out") || message.includes("abort")) return "rpc_timeout";
  if (message.includes("429") || message.includes("rate limit") || message.includes("too many requests")) return "rpc_rate_limited";
  return "rpc_unavailable";
}

async function simulateWithFallbacks(transaction: VersionedTransaction) {
  const attempts: RpcAttempt[] = [];
  for (const [index, endpoint] of getSolanaRpcUrls().entries()) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2_500);
    try {
      const connection = new Connection(endpoint, {
        commitment: "confirmed",
        disableRetryOnRateLimit: true,
        fetch: (input, init) => fetch(input, { ...init, signal: controller.signal }),
      });
      const simulation = await connection.simulateTransaction(transaction, { sigVerify: false, replaceRecentBlockhash: true, commitment: "processed" });
      return { simulation, attempts, endpoint: `RPC ${index + 1}` };
    } catch (error) { attempts.push({ endpoint: `RPC ${index + 1}`, code: rpcFailureCode(error) }); }
    finally { clearTimeout(timer); }
  }
  throw new RpcFallbackError(attempts);
}

function simulationDiagnostics(error: unknown, logs: string[] | null | undefined): SimulationDiagnostics {
  const detail = `${JSON.stringify(error)} ${(logs ?? []).join(" ")}`.toLowerCase();
  if (/insufficient.?funds|insufficient (?:balance|lamports)|attempt to debit|not enough.*(?:balance|funds|lamports)|balance.*too low|found no record of a prior credit/.test(detail)) return { code: "insufficient_funds", message: "The connected wallet does not have enough SOL or token balance to simulate this route." };
  if (/accountnotfound|account not found|could not find account|associated token account|token account.*(?:missing|not found)/.test(detail)) return { code: "missing_token_account", message: "A required token account is missing or cannot be created with the wallet's current balance." };
  return { code: "simulation_failed", message: "The route was rejected during simulation. Review the program logs before signing." };
}

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
  if (exceedsContentLength(request.headers, 25_000)) return NextResponse.json({ error: "Simulation request is too large." }, { status: 413 });
  if (isRateLimited(request.headers, "jupiter-simulate", 15, 60_000)) {
    const diagnostics: SimulationDiagnostics = { code: "provider_rate_limited", message: "SolGain is limiting simulation requests. Please retry shortly." };
    return NextResponse.json({ error: diagnostics.message, diagnostics }, { status: 429 });
  }
  const body = await request.json().catch(() => null) as { transaction?: unknown } | null;
  if (!body || typeof body.transaction !== "string" || body.transaction.length > 20_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(body.transaction)) return NextResponse.json({ error: "Invalid swap transaction." }, { status: 400 });
  try {
    const transaction = VersionedTransaction.deserialize(Buffer.from(body.transaction, "base64"));
    const { simulation, attempts, endpoint } = await simulateWithFallbacks(transaction);
    const error = simulation.value.err ? JSON.stringify(simulation.value.err) : null;
    const logs = simulation.value.logs?.slice(-8) ?? [];
    return NextResponse.json({ ok: !error, error, unitsConsumed: simulation.value.unitsConsumed ?? null, logs, diagnostics: error ? simulationDiagnostics(simulation.value.err, logs) : { code: "simulated", message: `Simulation completed on ${endpoint}.`, rpcAttempts: attempts } }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const attempts = error instanceof RpcFallbackError ? error.attempts : [];
    const code = attempts.some(attempt => attempt.code === "rpc_timeout") ? "rpc_timeout" : attempts.some(attempt => attempt.code === "rpc_rate_limited") ? "rpc_rate_limited" : "rpc_unavailable";
    return NextResponse.json({ error: "Simulation is temporarily unavailable across all configured RPC endpoints. Route details remain available; retry simulation before signing.", diagnostics: { code, message: "No RPC endpoint completed the simulation request.", rpcAttempts: attempts } satisfies SimulationDiagnostics }, { status: 503 });
  }
}
