import { NextRequest, NextResponse } from "next/server";
import { PublicKey } from "@solana/web3.js";
import { isRateLimited, isSameOrigin } from "@/lib/api-security";
import { jupiterFailureDiagnostic, normalizeJupiterQuote } from "@/lib/jupiter-quote";

const JUPITER_ORDER_URL = "https://api.jup.ag/swap/v2/order";

// V2 /order deliberately omits taker for a quote-only response (transaction:
// null). Adding taker later through /api/jupiter/order produces the same V2
// order shape with a ready-to-sign transaction.
export async function GET(request: NextRequest) {
  if (!isSameOrigin(request)) return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
  if (isRateLimited(request.headers, "jupiter-quote", 30, 60_000)) {
    const diagnostics = { code: "provider_rate_limited" as const, message: "SolGain is limiting quote requests. Please retry shortly." };
    return NextResponse.json({ error: diagnostics.message, diagnostics }, { status: 429 });
  }
  const apiKey = process.env.JUPITER_API_KEY;
  if (!apiKey) {
    const diagnostics = { code: "configuration_missing" as const, message: "Add JUPITER_API_KEY to enable Jupiter quotes." };
    return NextResponse.json({ error: diagnostics.message, diagnostics }, { status: 503 });
  }

  const { searchParams } = request.nextUrl;
  const inputMint = searchParams.get("inputMint");
  const outputMint = searchParams.get("outputMint");
  const amount = searchParams.get("amount");
  const slippageBps = Number(searchParams.get("slippageBps") ?? "100");
  if (!inputMint || !outputMint || !amount) return NextResponse.json({ error: "Incomplete quote request." }, { status: 400 });
  try { new PublicKey(inputMint); new PublicKey(outputMint); } catch { return NextResponse.json({ error: "Invalid Solana token address." }, { status: 400 }); }
  if (!/^\d{1,20}$/.test(amount) || BigInt(amount) <= BigInt(0)) return NextResponse.json({ error: "Invalid quote amount." }, { status: 400 });
  if (!Number.isInteger(slippageBps) || slippageBps < 1 || slippageBps > 5_000) return NextResponse.json({ error: "Slippage must be between 0.01% and 50%." }, { status: 400 });

  const params = new URLSearchParams({ inputMint, outputMint, amount, slippageBps: String(slippageBps) });
  try {
    const upstream = await fetch(`${JUPITER_ORDER_URL}?${params}`, { headers: { "x-api-key": apiKey }, cache: "no-store", signal: AbortSignal.timeout(8_000) });
    const payload = await upstream.json().catch(() => null);
    if (!upstream.ok) {
      const diagnostics = jupiterFailureDiagnostic(payload, upstream.status);
      return NextResponse.json({ error: diagnostics.message, diagnostics }, { status: upstream.status, headers: { "Cache-Control": "no-store, max-age=0" } });
    }
    const quote = normalizeJupiterQuote(payload) as Record<string, unknown> | null;
    if (!quote || typeof quote.outAmount !== "string") {
      const diagnostics = jupiterFailureDiagnostic(payload, 502);
      return NextResponse.json({ error: diagnostics.message, diagnostics }, { status: 502, headers: { "Cache-Control": "no-store, max-age=0" } });
    }
    return NextResponse.json(quote, { headers: { "Cache-Control": "no-store, max-age=0" } });
  } catch {
    const diagnostics = { code: "provider_unavailable" as const, message: "The Jupiter quote service could not be reached. Please retry." };
    return NextResponse.json({ error: diagnostics.message, diagnostics }, { status: 502 });
  }
}
