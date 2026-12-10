import { NextRequest, NextResponse } from "next/server";
import { exceedsContentLength, isRateLimited, isSameOrigin } from "@/lib/api-security";

const base = "https://api.jup.ag/trigger/v1";

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
  if (exceedsContentLength(request.headers, 30_000) || isRateLimited(request.headers, "jupiter-limit-execute", 8, 60_000)) return NextResponse.json({ error: "Too many signed order submissions. Please wait a minute." }, { status: 429 });
  const body = await request.json().catch(() => null) as { requestId?: unknown; signedTransaction?: unknown } | null;
  if (!body || typeof body.requestId !== "string" || body.requestId.length > 200 || typeof body.signedTransaction !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(body.signedTransaction) || body.signedTransaction.length > 25_000) {
    return NextResponse.json({ error: "Invalid signed Jupiter transaction." }, { status: 400 });
  }
  const apiKey = process.env.JUPITER_API_KEY;
  if (!apiKey) return NextResponse.json({ error: "Jupiter Trigger is not configured." }, { status: 503 });
  try {
    const upstream = await fetch(`${base}/execute`, { method: "POST", headers: { "Content-Type": "application/json", "x-api-key": apiKey }, body: JSON.stringify(body), cache: "no-store", signal: AbortSignal.timeout(15_000) });
    const payload = await upstream.json().catch(() => ({}));
    return NextResponse.json(payload, { status: upstream.status, headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "Jupiter could not submit the wallet-signed transaction." }, { status: 502 });
  }
}
