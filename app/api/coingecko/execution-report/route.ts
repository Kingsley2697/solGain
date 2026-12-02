import { NextRequest, NextResponse } from "next/server";
import { PublicKey } from "@solana/web3.js";
import { isRateLimited, isSameOrigin } from "@/lib/api-security";
import { getExecutionReport } from "@/lib/coingecko";

export async function GET(request: NextRequest) {
  if (!isSameOrigin(request)) return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
  if (isRateLimited(request.headers, "coingecko-execution-report", 12, 60_000)) return NextResponse.json({ error: "Too many report requests." }, { status: 429 });
  const wallet = request.nextUrl.searchParams.get("address") ?? "";
  const tokenAddress = request.nextUrl.searchParams.get("token_address") ?? "";
  const solPriceUsd = Number(request.nextUrl.searchParams.get("sol_price_usd"));
  try { new PublicKey(wallet); new PublicKey(tokenAddress); } catch { return NextResponse.json({ error: "A public Solana wallet and token address are required." }, { status: 400 }); }
  try { return NextResponse.json(await getExecutionReport(wallet, tokenAddress, Number.isFinite(solPriceUsd) ? solPriceUsd : null), { headers: { "Cache-Control": "no-store" } }); }
  catch { return NextResponse.json({ error: "Execution report is temporarily unavailable." }, { status: 502 }); }
}
