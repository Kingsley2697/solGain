import { PublicKey } from "@solana/web3.js";
import { NextRequest, NextResponse } from "next/server";
import { exceedsContentLength, isRateLimited, isSameOrigin } from "@/lib/api-security";

const base = "https://api.jup.ag/trigger/v1";
const addressPattern = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

function apiHeaders() {
  const apiKey = process.env.JUPITER_API_KEY;
  if (!apiKey) throw new Error("Jupiter Trigger is not configured.");
  return { "Content-Type": "application/json", "x-api-key": apiKey };
}

function validAddress(value: unknown): value is string {
  if (typeof value !== "string" || !addressPattern.test(value)) return false;
  try { new PublicKey(value); return true; } catch { return false; }
}

async function proxy(path: string, method: "GET" | "POST", body?: Record<string, unknown>) {
  const response = await fetch(base + path, { method, headers: apiHeaders(), body: body ? JSON.stringify(body) : undefined, cache: "no-store", signal: AbortSignal.timeout(12_000) });
  const payload = await response.json().catch(() => ({})) as Record<string, unknown>;
  return NextResponse.json(payload, { status: response.status, headers: { "Cache-Control": "no-store" } });
}

export async function GET(request: NextRequest) {
  const user = request.nextUrl.searchParams.get("user");
  if (!validAddress(user)) return NextResponse.json({ error: "Invalid wallet address." }, { status: 400 });
  if (isRateLimited(request.headers, "jupiter-limit-list", 30, 60_000)) return NextResponse.json({ error: "Order refresh is temporarily rate limited." }, { status: 429 });
  try {
    const query = new URLSearchParams({ user, orderStatus: "active" });
    return await proxy(`/getTriggerOrders?${query}`, "GET");
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not load Jupiter limit orders." }, { status: 502 });
  }
}

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
  if (exceedsContentLength(request.headers, 5_000) || isRateLimited(request.headers, "jupiter-limit-create", 6, 60_000)) return NextResponse.json({ error: "Too many limit-order requests. Please wait a minute." }, { status: 429 });
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || !validAddress(body.maker) || !validAddress(body.payer) || !validAddress(body.inputMint) || !validAddress(body.outputMint) || body.inputMint === body.outputMint || typeof body.makingAmount !== "string" || !/^\d{1,20}$/.test(body.makingAmount) || BigInt(body.makingAmount) <= BigInt(0) || typeof body.takingAmount !== "string" || !/^\d{1,20}$/.test(body.takingAmount) || BigInt(body.takingAmount) <= BigInt(0) || (body.expiredAt !== undefined && (!Number.isSafeInteger(body.expiredAt) || Number(body.expiredAt) <= Math.floor(Date.now() / 1000)))) {
    return NextResponse.json({ error: "Invalid Jupiter limit-order details." }, { status: 400 });
  }
  try {
    const payload: Record<string, unknown> = {
      inputMint: body.inputMint,
      outputMint: body.outputMint,
      maker: body.maker,
      payer: body.payer,
      params: { makingAmount: body.makingAmount, takingAmount: body.takingAmount },
      computeUnitPrice: "auto",
    };
    if (body.expiredAt !== undefined) payload.expiredAt = body.expiredAt;
    return await proxy("/createOrder", "POST", payload);
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Jupiter could not prepare this limit order." }, { status: 502 });
  }
}

export async function DELETE(request: NextRequest) {
  if (!isSameOrigin(request)) return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
  if (exceedsContentLength(request.headers, 2_000) || isRateLimited(request.headers, "jupiter-limit-cancel", 12, 60_000)) return NextResponse.json({ error: "Too many cancellation requests. Please wait a minute." }, { status: 429 });
  const body = await request.json().catch(() => null) as { maker?: unknown; order?: unknown } | null;
  if (!body || !validAddress(body.maker) || !validAddress(body.order)) return NextResponse.json({ error: "Invalid limit-order cancellation." }, { status: 400 });
  try {
    return await proxy("/cancelOrder", "POST", { maker: body.maker, order: body.order, computeUnitPrice: "auto" });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Jupiter could not prepare the cancellation." }, { status: 502 });
  }
}
