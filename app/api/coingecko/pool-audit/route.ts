import { NextRequest, NextResponse } from "next/server";
import { PublicKey } from "@solana/web3.js";
import { isRateLimited, isSameOrigin } from "@/lib/api-security";
import { getSolanaPoolAudit } from "@/lib/coingecko";

export async function GET(request: NextRequest) {
  if (!isSameOrigin(request)) return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
  if (isRateLimited(request.headers, "coingecko-pool-audit", 30, 60_000)) return NextResponse.json({ error: "Too many audit requests." }, { status: 429 });
  const tokenAddress = request.nextUrl.searchParams.get("token_address") ?? "";
  const orderSizeUsd = Number(request.nextUrl.searchParams.get("order_size_usd") ?? "0");
  try { new PublicKey(tokenAddress); } catch { return NextResponse.json({ error: "Invalid Solana token address." }, { status: 400 }); }
  try {
    const audit = await getSolanaPoolAudit(tokenAddress);
    const topPool = audit.pools[0] ?? null;
    const orderLiquidityPct = topPool && orderSizeUsd > 0 ? (orderSizeUsd / topPool.reserveUsd) * 100 : null;
    return NextResponse.json({ ...audit, topPool, orderLiquidityPct, thinLiquidity: Boolean(!topPool || (orderLiquidityPct !== null && orderLiquidityPct >= 1) || topPool.reserveUsd < 100_000) }, { headers: { "Cache-Control": "s-maxage=20, stale-while-revalidate=40" } });
  } catch { return NextResponse.json({ error: "Pool audit is temporarily unavailable." }, { status: 502 }); }
}
