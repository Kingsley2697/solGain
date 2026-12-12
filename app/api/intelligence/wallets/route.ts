import { PublicKey } from "@solana/web3.js";
import { NextRequest, NextResponse } from "next/server";
import { isRateLimited, isSameOrigin } from "@/lib/api-security";
import { getSolanaRpcUrls } from "@/lib/solana-rpc";
import type { IntelligenceAlert, WalletActivity, WalletCluster, WalletIntelligenceData, WhaleActivity } from "@/lib/wallet-intelligence";

type HeliusTransfer = {
  mint?: unknown;
  fromUserAccount?: unknown;
  toUserAccount?: unknown;
  tokenAmount?: unknown;
};
type HeliusTransaction = {
  signature?: unknown;
  timestamp?: unknown;
  slot?: unknown;
  feePayer?: unknown;
  tokenTransfers?: unknown;
  nativeTransfers?: unknown;
  description?: unknown;
  type?: unknown;
};
type RpcBalance = { owner?: unknown; mint?: unknown; uiTokenAmount?: { uiAmount?: unknown; amount?: unknown; decimals?: unknown } };
type RpcTransaction = {
  slot?: unknown;
  blockTime?: unknown;
  transaction?: { signatures?: unknown; message?: { accountKeys?: unknown } };
  meta?: { err?: unknown; preTokenBalances?: unknown; postTokenBalances?: unknown; preBalances?: unknown; postBalances?: unknown };
};
type CacheEntry = { data: WalletIntelligenceData; savedAt: number };

const cache = new Map<string, CacheEntry>();
const cacheTtlMs = 30_000;
const staleTtlMs = 5 * 60_000;
const maxCacheEntries = 1_000;
const validAddress = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function finite(value: unknown): number | null {
  if (value === null || value === undefined || (typeof value === "string" && value.trim() === "")) return null;
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? number : null;
}

function cacheData(key: string, data: WalletIntelligenceData) {
  if (cache.size >= maxCacheEntries && !cache.has(key)) {
    const now = Date.now();
    for (const [cachedKey, entry] of cache) if (now - entry.savedAt > staleTtlMs) cache.delete(cachedKey);
    while (cache.size >= maxCacheEntries) {
      const oldest = cache.keys().next().value as string | undefined;
      if (!oldest) break;
      cache.delete(oldest);
    }
  }
  cache.set(key, { data, savedAt: Date.now() });
}

function unavailableData(): WalletIntelligenceData {
  return {
    source: "unavailable",
    status: "unavailable",
    message: "Wallet activity is not available for this view. Open a token page to inspect recent mint activity.",
    wallets: [],
    earlyBuyers: [],
    whaleActivity: [],
    clusters: [],
    alerts: [],
    observedAt: Date.now(),
  };
}

function parseHeliusTransactions(value: unknown, mint: string): HeliusTransaction[] {
  return Array.isArray(value) ? value.flatMap(item => {
    const row = object(item) as HeliusTransaction | null;
    return row && typeof row.signature === "string" && Array.isArray(row.tokenTransfers)
      && row.tokenTransfers.some(transfer => object(transfer)?.mint === mint) ? [row] : [];
  }) : [];
}

function summarizeHelius(transactions: HeliusTransaction[], mint: string) {
  const wallets = new Map<string, WalletActivity>();
  const whaleActivity: WhaleActivity[] = [];
  const slots = new Map<number, Set<string>>();
  const fundingSources = new Map<string, Set<string>>();

  for (const tx of transactions) {
    const timestamp = finite(tx.timestamp);
    const slot = finite(tx.slot);
    const nativeTransfers = Array.isArray(tx.nativeTransfers) ? tx.nativeTransfers : [];
    for (const transferValue of Array.isArray(tx.tokenTransfers) ? tx.tokenTransfers : []) {
      const transfer = object(transferValue) as HeliusTransfer | null;
      if (!transfer || transfer.mint !== mint) continue;
      const sender = typeof transfer.fromUserAccount === "string" ? transfer.fromUserAccount : null;
      const receiver = typeof transfer.toUserAccount === "string" ? transfer.toUserAccount : null;
      const feePayer = typeof tx.feePayer === "string" ? tx.feePayer : null;
      const amount = finite(transfer.tokenAmount);
      if (amount === null || amount <= 0) continue;
      const side = sender && receiver
        ? feePayer === receiver ? "buy" : feePayer === sender ? "sell" : null
        : receiver ? "buy" : sender ? "sell" : null;
      const actor = side === "buy" ? receiver : side === "sell" ? sender : null;
      if (actor && side) {
        const row = wallets.get(actor) ?? {
          address: actor, trades: 0, lastActiveAt: null, entryAt: null, buys: 0, sells: 0, entryAmount: null, entryUnit: "tokens" as const, slot, source: null,
        };
        row.trades += 1;
        if (side === "buy") {
          row.buys += 1;
          row.entryAmount = (row.entryAmount ?? 0) + amount;
          if (slot !== null) slots.set(slot, (slots.get(slot) ?? new Set()).add(actor));
        } else {
          row.sells += 1;
        }
        if (timestamp !== null) {
          const observedAt = timestamp * 1000;
          row.lastActiveAt = row.lastActiveAt === null ? observedAt : Math.max(row.lastActiveAt, observedAt);
          if (side === "buy") row.entryAt = row.entryAt === null ? observedAt : Math.min(row.entryAt, observedAt);
        }
        row.slot = slot ?? row.slot;
        wallets.set(actor, row);
        const solTransfer = nativeTransfers.map(object).find(item => item && (side === "buy" ? item.fromUserAccount === actor : item.toUserAccount === actor));
        const solAmount = solTransfer ? finite(solTransfer.amount) : null;
        whaleActivity.push({
          address: actor, side, amount: solAmount === null ? amount : solAmount / 1e9,
          unit: solAmount === null ? "tokens" : "SOL",
          timestamp: timestamp === null ? null : timestamp * 1000, slot,
          ...(typeof tx.signature === "string" ? { signature: tx.signature } : {}),
        });
        if (sender && receiver) {
          const funder = nativeTransfers.map(object).find(item => item && item.toUserAccount === receiver)?.fromUserAccount;
          if (typeof funder === "string" && funder !== receiver) {
            fundingSources.set(funder, (fundingSources.get(funder) ?? new Set()).add(receiver));
          }
        }
      }
    }
  }

  const clusters: WalletCluster[] = [];
  for (const [slot, members] of slots) if (members.size > 1) {
    clusters.push({ id: `slot-${slot}`, wallets: Array.from(members), reason: `Multiple early buys in slot ${slot}`, combinedShare: null });
  }
  for (const [funder, members] of fundingSources) if (members.size > 1) {
    clusters.push({ id: `funder-${funder}`, wallets: Array.from(members), reason: `Shared SOL funding source ${funder.slice(0, 5)}…${funder.slice(-4)}`, combinedShare: null });
  }
  const earlyBuyers = Array.from(wallets.values()).filter(row => row.buys > 0).sort((a, b) => (a.entryAt ?? Number.MAX_SAFE_INTEGER) - (b.entryAt ?? Number.MAX_SAFE_INTEGER)).slice(0, 20);
  const alerts: IntelligenceAlert[] = [];
  const bundled = clusters.filter(cluster => cluster.id.startsWith("slot-"));
  if (bundled.length) alerts.push({ type: "bundle", severity: "moderate", title: "Same-slot buy cluster", detail: `${bundled.length} slot-level cluster${bundled.length === 1 ? "" : "s"} found in the recent transaction sample.` });
  if (clusters.some(cluster => cluster.id.startsWith("funder-"))) alerts.push({ type: "related", severity: "moderate", title: "Possible related wallets", detail: "Some buyers in the recent sample share a SOL funding source. This does not establish shared ownership or coordination." });
  return {
    wallets: Array.from(wallets.values()),
    earlyBuyers,
    whaleActivity: whaleActivity.slice(0, 40),
    clusters,
    alerts,
  };
}

async function rpcRequest(endpoint: string, method: string, params: unknown[], timeoutMs = 2_500) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    cache: "no-store",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`RPC returned ${response.status}`);
  const payload = await response.json() as { result?: unknown; error?: { message?: string } };
  if (payload.error) throw new Error(payload.error.message ?? "RPC request failed.");
  return payload.result;
}

async function getRpcSignatures(mint: string) {
  let lastError: unknown;
  const deadline = Date.now() + 1_500;
  for (const endpoint of getSolanaRpcUrls()) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    try {
      const result = await rpcRequest(endpoint, "getSignaturesForAddress", [mint, { limit: 8, commitment: "confirmed" }], Math.min(1_000, remaining)) as unknown;
      if (Array.isArray(result)) return { endpoint, signatures: result.flatMap(item => {
        const row = object(item);
        return typeof row?.signature === "string" && row.err == null ? [row.signature] : [];
      }) };
    } catch (error) { lastError = error; }
  }
  throw lastError instanceof Error ? lastError : new Error("All configured Solana RPC endpoints failed.");
}

function tokenBalanceAmount(row: RpcBalance | null) {
  if (!row) return 0;
  const uiAmount = finite(row.uiTokenAmount?.uiAmount);
  if (uiAmount !== null) return uiAmount;
  const amount = finite(row.uiTokenAmount?.amount);
  const decimals = finite(row.uiTokenAmount?.decimals) ?? 0;
  return amount === null ? 0 : amount / 10 ** decimals;
}

async function fetchRpcTransactions(mint: string) {
  const { endpoint, signatures } = await getRpcSignatures(mint);
  const transactions: RpcTransaction[] = [];
  let cursor = 0;
  async function worker() {
    while (cursor < signatures.length) {
      const signature = signatures[cursor++];
      try {
        const tx = await rpcRequest(endpoint, "getTransaction", [signature, { encoding: "jsonParsed", commitment: "confirmed", maxSupportedTransactionVersion: 0 }], 1_000) as RpcTransaction | null;
        if (tx?.meta && tx.meta.err == null) transactions.push(tx);
      } catch { /* A partial set of recent transactions is still useful. */ }
    }
  }
  await Promise.all(Array.from({ length: 5 }, () => worker()));
  const wallets = new Map<string, WalletActivity>();
  const whaleActivity: WhaleActivity[] = [];
  const slots = new Map<number, Set<string>>();
  for (const tx of transactions) {
    const before = Array.isArray(tx.meta?.preTokenBalances) ? tx.meta?.preTokenBalances as RpcBalance[] : [];
    const after = Array.isArray(tx.meta?.postTokenBalances) ? tx.meta?.postTokenBalances as RpcBalance[] : [];
    const owners = new Set([...before, ...after].filter(row => row.mint === mint && typeof row.owner === "string").map(row => String(row.owner)));
    const signature = Array.isArray(tx.transaction?.signatures) && typeof tx.transaction.signatures[0] === "string" ? tx.transaction.signatures[0] : undefined;
    for (const owner of owners) {
      const pre = before.filter(row => row.owner === owner && row.mint === mint).reduce((sum, row) => sum + tokenBalanceAmount(row), 0);
      const post = after.filter(row => row.owner === owner && row.mint === mint).reduce((sum, row) => sum + tokenBalanceAmount(row), 0);
      const delta = post - pre;
      if (!delta) continue;
      const side = delta > 0 ? "buy" : "sell";
      const observedAt = finite(tx.blockTime) === null ? null : Number(tx.blockTime) * 1000;
      const row = wallets.get(owner) ?? { address: owner, trades: 0, lastActiveAt: observedAt, entryAt: null, buys: 0, sells: 0, entryAmount: null, entryUnit: "tokens" as const, slot: finite(tx.slot), source: null };
      row.trades += 1;
      if (side === "buy") { row.buys += 1; row.entryAmount = (row.entryAmount ?? 0) + delta; row.entryAt = row.entryAt === null ? observedAt : observedAt === null ? row.entryAt : Math.min(row.entryAt, observedAt); }
      else row.sells += 1;
      if (observedAt !== null) row.lastActiveAt = row.lastActiveAt === null ? observedAt : Math.max(row.lastActiveAt, observedAt);
      wallets.set(owner, row);
      if (side === "buy" && finite(tx.slot) !== null) slots.set(Number(tx.slot), (slots.get(Number(tx.slot)) ?? new Set()).add(owner));
      whaleActivity.push({ address: owner, side, amount: Math.abs(delta), unit: "tokens", timestamp: finite(tx.blockTime) === null ? null : Number(tx.blockTime) * 1000, slot: finite(tx.slot), ...(signature ? { signature } : {}) });
    }
  }
  const clusters: WalletCluster[] = Array.from(slots.entries()).filter(([, members]) => members.size > 1)
    .map(([slot, members]) => ({ id: `slot-${slot}`, wallets: Array.from(members), reason: `Multiple buys in slot ${slot}`, combinedShare: null }));
  const bundled = clusters.length ? [{ type: "bundle" as const, severity: "moderate" as const, title: "Same-slot buy cluster", detail: `${clusters.length} cluster${clusters.length === 1 ? "" : "s"} detected in recent mint transactions.` }] : [];
  const rows = Array.from(wallets.values());
  return {
    wallets: rows, earlyBuyers: rows.filter(row => row.buys > 0).sort((a, b) => (a.entryAt ?? Number.MAX_SAFE_INTEGER) - (b.entryAt ?? Number.MAX_SAFE_INTEGER)).slice(0, 20),
    whaleActivity: whaleActivity.sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0)).slice(0, 40), clusters,
    alerts: bundled,
  };
}

function response(data: WalletIntelligenceData, cacheStatus: "MISS" | "HIT" | "STALE") {
  return NextResponse.json(data, { headers: { "Cache-Control": "no-store, max-age=0", "X-Intelligence-Cache": cacheStatus } });
}

export async function GET(request: NextRequest) {
  if (!isSameOrigin(request)) return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
  if (isRateLimited(request.headers, "wallet-intelligence", 20, 60_000)) return NextResponse.json({ error: "Too many wallet intelligence requests." }, { status: 429 });
  const requestedMint = request.nextUrl.searchParams.get("mint");
  if (requestedMint && !validAddress.test(requestedMint)) return NextResponse.json({ error: "Invalid Solana mint address." }, { status: 400 });
  let mint = requestedMint;
  if (mint) {
    try { mint = new PublicKey(mint).toBase58(); } catch { return NextResponse.json({ error: "Invalid Solana mint address." }, { status: 400 }); }
  }
  const key = mint ?? "market";
  const previous = cache.get(key);
  if (previous && Date.now() - previous.savedAt < cacheTtlMs) return response(previous.data, "HIT");
  if (!mint) {
    const data = unavailableData();
    cacheData(key, data);
    return response(data, "MISS");
  }

  const providerTasks: Promise<{ data: ReturnType<typeof summarizeHelius>; source: "helius" | "rpc" }>[] = [];
  const heliusKey = process.env.HELIUS_API_KEY;
  if (heliusKey) {
    const url = new URL(`https://api.helius.xyz/v0/addresses/${encodeURIComponent(mint)}/transactions`);
    url.searchParams.set("api-key", heliusKey);
    url.searchParams.set("limit", "100");
    providerTasks.push(fetch(url, { cache: "no-store", signal: AbortSignal.timeout(3_500) })
      .then(async res => {
        if (!res.ok) throw new Error(`Helius returned ${res.status}`);
        const rows = parseHeliusTransactions(await res.json(), mint as string);
        if (!rows.length) throw new Error("Helius returned no matching mint transfers.");
        return { data: summarizeHelius(rows, mint as string), source: "helius" as const };
      }));
  }
  providerTasks.push(fetchRpcTransactions(mint).then(data => ({ data, source: "rpc" as const })));
  const results = await Promise.allSettled(providerTasks);
  const live = results.find((result): result is PromiseFulfilledResult<{ data: ReturnType<typeof summarizeHelius>; source: "helius" | "rpc" }> => result.status === "fulfilled");
  if (live) {
    const hasActivity = live.value.data.wallets.length > 0 || live.value.data.whaleActivity.length > 0;
    const data: WalletIntelligenceData = {
      ...live.value.data,
      source: live.value.source,
      status: hasActivity ? "live" : "live-partial",
      message: hasActivity
        ? "Recent token transfers from the latest indexed RPC history. This limited sample is not a profitability ranking."
        : "The provider responded, but no recent mint transfers were available.",
      observedAt: Date.now(),
    };
    cacheData(key, data);
    return response(data, "MISS");
  }
  if (previous && Date.now() - previous.savedAt < staleTtlMs) return response(previous.data, "STALE");
  const data = unavailableData();
  data.message = "RPC and Helius providers are unavailable or rate-limited. No sample transactions are displayed.";
  cacheData(key, data);
  return response(data, "MISS");
}
