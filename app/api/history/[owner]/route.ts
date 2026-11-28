import { PublicKey } from "@solana/web3.js";
import { NextRequest, NextResponse } from "next/server";
import { isRateLimited, isSameOrigin } from "@/lib/api-security";
import type { WalletTransaction } from "@/lib/helius";

type CachedHistory = { transactions: WalletTransaction[]; nextBefore: string | null; hasMore: boolean; cachedAt: number };
type ProviderTransaction = {
  signature?: unknown;
  timestamp?: unknown;
  type?: unknown;
  source?: unknown;
  description?: unknown;
  transactionError?: unknown;
};

const cache = new Map<string, CachedHistory>();
const pageSize = 20;
const freshCacheMs = 30_000;
const staleCacheMs = 5 * 60_000;

function record(value: unknown): ProviderTransaction | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as ProviderTransaction : null;
}

function json(payload: CachedHistory | Omit<CachedHistory, "cachedAt">, cacheStatus: "MISS" | "HIT" | "STALE") {
  const { transactions, nextBefore, hasMore } = payload;
  return NextResponse.json({ transactions, nextBefore, hasMore }, {
    headers: { "Cache-Control": "no-store, max-age=0", "X-History-Cache": cacheStatus },
  });
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ owner: string }> }) {
  const { owner: requestedOwner } = await params;
  if (!isSameOrigin(request)) return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
  if (isRateLimited(request.headers, "wallet-history", 20, 60_000)) return NextResponse.json({ error: "Too many history requests." }, { status: 429 });

  const apiKey = process.env.HELIUS_API_KEY;
  if (!apiKey) return NextResponse.json({ error: "Wallet history is not configured." }, { status: 503 });

  let owner: string;
  try { owner = new PublicKey(requestedOwner).toBase58(); } catch { return NextResponse.json({ error: "Invalid Solana address." }, { status: 400 }); }
  const before = request.nextUrl.searchParams.get("before");
  if (before && (before.length > 100 || !/^[1-9A-HJ-NP-Za-km-z]+$/.test(before))) return NextResponse.json({ error: "Invalid history cursor." }, { status: 400 });
  const cacheKey = `${owner}:${before ?? ""}`;
  const previous = cache.get(cacheKey);
  if (previous && Date.now() - previous.cachedAt < freshCacheMs) return json(previous, "HIT");

  try {
    const url = new URL(`https://api.helius.xyz/v0/addresses/${encodeURIComponent(owner)}/transactions`);
    url.searchParams.set("api-key", apiKey);
    url.searchParams.set("limit", String(pageSize));
    if (before) url.searchParams.set("before", before);
    const response = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(10_000) });
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) throw new Error(`Helius history request failed (${response.status}).`);
    if (!Array.isArray(payload)) throw new Error("Helius returned an invalid wallet history response.");

    const transactions = payload.flatMap((item): WalletTransaction[] => {
      const transaction = record(item);
      if (typeof transaction?.signature !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{32,100}$/.test(transaction.signature)) return [];
      const type = typeof transaction.type === "string" && transaction.type ? transaction.type : "TRANSACTION";
      return [{
        signature: transaction.signature,
        timestamp: typeof transaction.timestamp === "number" && Number.isFinite(transaction.timestamp) ? transaction.timestamp : null,
        type,
        source: typeof transaction.source === "string" && transaction.source ? transaction.source : "Solana",
        description: typeof transaction.description === "string" && transaction.description ? transaction.description : type.replace(/_/g, " "),
        succeeded: transaction.transactionError == null,
      }];
    });
    const result = {
      transactions,
      nextBefore: transactions.length === pageSize ? transactions[transactions.length - 1].signature : null,
      hasMore: transactions.length === pageSize,
    };
    cache.set(cacheKey, { ...result, cachedAt: Date.now() });
    return json(result, "MISS");
  } catch {
    if (previous && Date.now() - previous.cachedAt < staleCacheMs) return json(previous, "STALE");
    return NextResponse.json({ error: "Wallet transaction history is temporarily unavailable." }, { status: 502 });
  }
}
