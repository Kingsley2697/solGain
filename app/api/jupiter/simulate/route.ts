import { Connection, VersionedTransaction } from "@solana/web3.js";
import { NextRequest, NextResponse } from "next/server";
import { exceedsContentLength, isRateLimited, isSameOrigin } from "@/lib/api-security";

export const runtime = "nodejs";

function rpcUrls() {
  const key = process.env.HELIUS_API_KEY;
  const configured = [process.env.SOLANA_RPC_ENDPOINT, process.env.SOLANA_RPC_FALLBACK_URLS]
    .filter((value): value is string => Boolean(value)).flatMap(value => value.split(",").map(endpoint => endpoint.trim()));
  return [...new Set([key ? `https://mainnet.helius-rpc.com/?api-key=${encodeURIComponent(key)}` : "", ...configured, "https://api.mainnet-beta.solana.com", "https://solana-rpc.publicnode.com"].filter(Boolean))];
}

async function simulateWithFallbacks(transaction: VersionedTransaction) {
  let lastError: unknown;
  for (const endpoint of rpcUrls()) {
    try {
      const connection = new Connection(endpoint, "confirmed");
      // Keep each endpoint bounded so a busy primary cannot consume the
      // entire pre-sign review window before the next RPC is attempted.
      const simulation = await Promise.race([
        connection.simulateTransaction(transaction, { sigVerify: false, replaceRecentBlockhash: true, commitment: "processed" }),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("RPC simulation timed out.")), 2_500)),
      ]);
      return { simulation, attempted: endpoint };
    } catch (error) { lastError = error; }
  }
  throw lastError ?? new Error("All configured Solana RPC endpoints are busy.");
}

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
  if (exceedsContentLength(request.headers, 25_000)) return NextResponse.json({ error: "Simulation request is too large." }, { status: 413 });
  if (isRateLimited(request.headers, "jupiter-simulate", 15, 60_000)) return NextResponse.json({ error: "Too many simulation requests. Please wait a minute." }, { status: 429 });
  const body = await request.json().catch(() => null) as { transaction?: unknown } | null;
  if (!body || typeof body.transaction !== "string" || body.transaction.length > 20_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(body.transaction)) return NextResponse.json({ error: "Invalid swap transaction." }, { status: 400 });
  try {
    const transaction = VersionedTransaction.deserialize(Buffer.from(body.transaction, "base64"));
    const { simulation } = await simulateWithFallbacks(transaction);
    const error = simulation.value.err ? JSON.stringify(simulation.value.err) : null;
    return NextResponse.json({ ok: !error, error, unitsConsumed: simulation.value.unitsConsumed ?? null, logs: simulation.value.logs?.slice(-8) ?? [] }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "Simulation is temporarily unavailable across the configured RPCs. The route details remain available; retry simulation before signing." }, { status: 503 });
  }
}
