/** Server-only CoinGecko / GeckoTerminal access. Do not import this module in client components. */
export type DataSource = "coingecko-pro" | "coingecko-demo" | "geckoterminal";

type ApiResult<T> = { data: T; source: DataSource };
type Json = Record<string, unknown>;

const PRO_URL = "https://pro-api.coingecko.com/api/v3";
const DEMO_URL = "https://api.coingecko.com/api/v3";
const GECKO_URL = "https://api.geckoterminal.com/api/v2";

function geckoPath(path: string) {
  return path.replace(/^\/onchain/, "");
}

async function request<T>(url: string, headers: HeadersInit, revalidate: number): Promise<{ ok: boolean; status: number; data: T }> {
  const response = await fetch(url, { headers, next: { revalidate }, signal: AbortSignal.timeout(9_000) });
  return { ok: response.ok, status: response.status, data: await response.json().catch(() => ({})) as T };
}

/**
 * Uses Pro first, Demo if Pro cannot be used, then the public GeckoTerminal v2
 * shape. This makes all Solana pool/price/candle features work after a keyed
 * hackathon plan ends without ever sending a key to a browser.
 */
export async function coinGeckoOnchain<T>(path: string, revalidate = 20): Promise<ApiResult<T>> {
  const proKey = process.env.COINGECKO_PRO_API_KEY;
  const demoKey = process.env.COINGECKO_DEMO_API_KEY;
  let proStatus: number | null = null;
  if (proKey) {
    const result = await request<T>(`${PRO_URL}${path}`, { "x-cg-pro-api-key": proKey }, revalidate);
    if (result.ok) return { data: result.data, source: "coingecko-pro" };
    proStatus = result.status;
    // Continue on all upstream failures; the documented auth/quota failures are
    // the common case, and the keyless source is safer than surfacing an outage.
  }
  if (demoKey && (!proKey || proStatus === 401 || proStatus === 403 || proStatus === 429 || proStatus !== null)) {
    const result = await request<T>(`${DEMO_URL}${path}`, { "x-cg-demo-api-key": demoKey }, revalidate);
    if (result.ok) return { data: result.data, source: "coingecko-demo" };
  }
  const result = await request<T>(`${GECKO_URL}${geckoPath(path)}`, { Accept: "application/json" }, revalidate);
  if (!result.ok) throw new Error(`Market data is temporarily unavailable (${result.status}).`);
  return { data: result.data, source: "geckoterminal" };
}

export type PoolAudit = {
  source: DataSource;
  referencePriceUsd: number | null;
  pools: { address: string; venue: string; reserveUsd: number; volume24hUsd: number; priceUsd: number | null; spreadPct: number | null }[];
};

function object(value: unknown): Json { return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Json : {}; }
function number(value: unknown): number | null { const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN; return Number.isFinite(parsed) ? parsed : null; }
function valueAt(item: Json, ...keys: string[]) { for (const key of keys) { const value = item[key]; if (value !== undefined) return value; } return undefined; }

function priceFromResponse(payload: unknown): number | null {
  const root = object(payload); const data = object(root.data); const attrs = object(data.attributes);
  const values = [attrs.token_prices, attrs.price_usd, attrs.price, root.price_usd, root.price];
  for (const candidate of values) {
    if (typeof candidate === "object" && candidate !== null) { const first = Object.values(candidate as Json)[0]; const parsed = number(first); if (parsed !== null) return parsed; }
    const parsed = number(candidate); if (parsed !== null) return parsed;
  }
  return null;
}

export async function getSolanaPoolAudit(tokenAddress: string): Promise<PoolAudit> {
  const poolsRequest = coinGeckoOnchain<{ data?: unknown[] }>(`/onchain/networks/solana/tokens/${encodeURIComponent(tokenAddress)}/pools`, 20);
  const priceRequest = coinGeckoOnchain(`/onchain/simple/networks/solana/token_price/${encodeURIComponent(tokenAddress)}`, 20);
  const [poolsResponse, priceResult] = await Promise.all([poolsRequest, priceRequest.then(value => ({ value })).catch(() => ({ value: null }))]);
  const referencePriceUsd = priceResult.value ? priceFromResponse(priceResult.value.data) : null;
  const rows = Array.isArray(poolsResponse.data.data) ? poolsResponse.data.data : [];
  const pools = rows.map(raw => {
    const row = object(raw); const attributes = object(row.attributes); const relationships = object(row.relationships);
    const dex = object(object(relationships.dex).data).id;
    const venueRaw = valueAt(attributes, "dex_id", "dex_name") ?? dex ?? "Solana DEX";
    const reserveUsd = number(valueAt(attributes, "reserve_in_usd", "reserve_usd")) ?? 0;
    const volume = object(valueAt(attributes, "volume_usd", "volume"));
    const volume24hUsd = number(valueAt(volume, "h24", "24h")) ?? number(valueAt(attributes, "volume_usd_24h")) ?? 0;
    const priceUsd = number(valueAt(attributes, "base_token_price_usd", "price_usd"));
    const spreadPct = priceUsd !== null && referencePriceUsd && referencePriceUsd > 0 ? ((priceUsd - referencePriceUsd) / referencePriceUsd) * 100 : null;
    return { address: typeof row.id === "string" ? row.id : "", venue: String(venueRaw).replace(/^solana_/, ""), reserveUsd, volume24hUsd, priceUsd, spreadPct };
  }).filter(pool => pool.address && pool.reserveUsd > 0).sort((a, b) => b.reserveUsd - a.reserveUsd);
  return { source: poolsResponse.source, referencePriceUsd, pools: pools.slice(0, 3) };
}

export type ExecutionTrade = { signature: string; timestamp: number; tokenAddress: string; side: "buy" | "sell"; fillPriceUsd: number; marketPriceUsd: number | null; slippagePct: number | null; executionDragUsd: number | null; executionDragSol: number | null };

async function candlePrice(tokenAddress: string, timestamp: number): Promise<number | null> {
  // GeckoTerminal OHLCV is pool-based. Locate the top pool first and use its
  // one-minute close as the timestamp reference.
  const audit = await getSolanaPoolAudit(tokenAddress);
  const pool = audit.pools[0];
  if (!pool) return audit.referencePriceUsd;
  const response = await coinGeckoOnchain<{ data?: { attributes?: { ohlcv_list?: unknown[][] } } }>(`/onchain/networks/solana/pools/${encodeURIComponent(pool.address)}/ohlcv/minute?aggregate=1&before_timestamp=${timestamp}`, 300);
  const candles = response.data.data?.attributes?.ohlcv_list;
  if (!Array.isArray(candles) || !candles.length) return audit.referencePriceUsd;
  // GeckoTerminal returns [timestamp, open, high, low, close, volume].
  return number(candles[0]?.[4]) ?? audit.referencePriceUsd;
}

type ParsedTrade = { signature: string; timestamp: number; side: "buy" | "sell"; fillPriceUsd: number; notionalUsd: number | null };

function parseTrades(payload: unknown): ParsedTrade[] {
  const root = object(payload); const rows = Array.isArray(root.data) ? root.data : Array.isArray(root.trades) ? root.trades : [];
  return rows.flatMap(raw => {
    const row = object(raw); const attr = object(row.attributes);
    const signature = String(valueAt(attr, "tx_hash", "transaction_hash", "signature") ?? row.id ?? "");
    const timestamp = number(valueAt(attr, "block_timestamp", "timestamp", "executed_at"));
    const fillPriceUsd = number(valueAt(attr, "price_usd", "fill_price_usd", "price"));
    const notionalUsd = number(valueAt(attr, "volume_in_usd", "volume_usd", "trade_volume_in_usd", "amount_usd", "value_usd"));
    if (!signature || timestamp === null || fillPriceUsd === null) return [];
    const side: "buy" | "sell" = String(valueAt(attr, "kind", "side", "trade_type")).toLowerCase() === "sell" ? "sell" : "buy";
    return [{ signature, timestamp: timestamp > 10_000_000_000 ? Math.floor(timestamp / 1_000) : timestamp, side, fillPriceUsd, notionalUsd }];
  }).slice(0, 20);
}

type RpcSignature = { signature?: string; blockTime?: number | null };
type RpcTokenBalance = { accountIndex?: number; mint?: string; owner?: string; uiTokenAmount?: { amount?: string; decimals?: number } };
type RpcTransaction = { blockTime?: number | null; meta?: { err?: unknown; fee?: number; preBalances?: number[]; postBalances?: number[]; preTokenBalances?: RpcTokenBalance[]; postTokenBalances?: RpcTokenBalance[] }; transaction?: { message?: { accountKeys?: Array<{ pubkey?: string } | string> } } };

function rpcUrls() {
  const helius = process.env.HELIUS_API_KEY ? `https://mainnet.helius-rpc.com/?api-key=${encodeURIComponent(process.env.HELIUS_API_KEY)}` : "";
  const configured = [process.env.SOLANA_RPC_ENDPOINT, process.env.SOLANA_RPC_FALLBACK_URLS]
    .filter((value): value is string => Boolean(value)).flatMap(value => value.split(","));
  return [...new Set([helius, ...configured, "https://api.mainnet-beta.solana.com", "https://solana-rpc.publicnode.com"].filter(Boolean))];
}

async function rpcRequest<T>(method: string, params: unknown[]): Promise<T> {
  let lastError: unknown;
  for (const url of rpcUrls()) {
    try {
      const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), cache: "no-store", signal: AbortSignal.timeout(5_000) });
      const json = await response.json().catch(() => ({})) as { result?: T; error?: { message?: string } };
      if (!response.ok || json.error || json.result === undefined) throw new Error(json.error?.message ?? `RPC ${response.status}`);
      return json.result;
    } catch (error) { lastError = error; }
  }
  throw lastError ?? new Error("Solana RPC is unavailable.");
}

function tokenDelta(transaction: RpcTransaction, wallet: string, mint: string) {
  const deltas = new Map<number, number>();
  for (const [sign, balances] of [[-1, transaction.meta?.preTokenBalances], [1, transaction.meta?.postTokenBalances]] as const) {
    for (const balance of balances ?? []) {
      if (balance.mint !== mint || balance.owner !== wallet || balance.accountIndex === undefined) continue;
      const raw = Number(balance.uiTokenAmount?.amount);
      const decimals = balance.uiTokenAmount?.decimals ?? 0;
      if (!Number.isFinite(raw)) continue;
      deltas.set(balance.accountIndex, (deltas.get(balance.accountIndex) ?? 0) + sign * raw / 10 ** decimals);
    }
  }
  return [...deltas.values()].reduce((total, delta) => total + delta, 0);
}

function largestCounterTokenDelta(transaction: RpcTransaction, wallet: string, excludedMint: string) {
  const deltas = new Map<string, Map<number, number>>();
  for (const [sign, balances] of [[-1, transaction.meta?.preTokenBalances], [1, transaction.meta?.postTokenBalances]] as const) {
    for (const balance of balances ?? []) {
      if (!balance.mint || balance.mint === excludedMint || balance.owner !== wallet || balance.accountIndex === undefined) continue;
      const raw = Number(balance.uiTokenAmount?.amount);
      const decimals = balance.uiTokenAmount?.decimals ?? 0;
      if (!Number.isFinite(raw)) continue;
      const byAccount = deltas.get(balance.mint) ?? new Map<number, number>();
      byAccount.set(balance.accountIndex, (byAccount.get(balance.accountIndex) ?? 0) + sign * raw / 10 ** decimals);
      deltas.set(balance.mint, byAccount);
    }
  }
  return [...deltas.entries()].map(([mint, byAccount]) => ({ mint, amount: [...byAccount.values()].reduce((total, delta) => total + delta, 0) }))
    .filter(item => item.amount !== 0).sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount))[0] ?? null;
}

function nativeSolDelta(transaction: RpcTransaction, wallet: string) {
  const keys = transaction.transaction?.message?.accountKeys ?? [];
  const index = keys.findIndex(key => (typeof key === "string" ? key : key.pubkey) === wallet);
  const before = transaction.meta?.preBalances?.[index]; const after = transaction.meta?.postBalances?.[index];
  if (index < 0 || before === undefined || after === undefined) return 0;
  // The wallet is normally the fee payer. Removing the network fee makes this
  // a closer estimate of the amount exchanged in a native-SOL swap.
  return (after - before + (transaction.meta?.fee ?? 0)) / 1_000_000_000;
}

async function rpcFallbackTrades(wallet: string, tokenAddress: string, solPriceUsd: number | null): Promise<ParsedTrade[]> {
  const signatures = await rpcRequest<RpcSignature[]>("getSignaturesForAddress", [wallet, { limit: 20 }]);
  const rows = await Promise.allSettled(signatures.slice(0, 12).map(async row => ({ row, transaction: await rpcRequest<RpcTransaction | null>("getTransaction", [row.signature, { encoding: "jsonParsed", maxSupportedTransactionVersion: 0, commitment: "confirmed" }]) })));
  const parsed = await Promise.all(rows.map(async result => {
    if (result.status !== "fulfilled" || !result.value.transaction || result.value.transaction.meta?.err || !result.value.row.signature) return [];
    const { row, transaction } = result.value;
    const signature = row.signature;
    if (!signature) return [];
    const tokenAmount = tokenDelta(transaction, wallet, tokenAddress);
    const wrappedSolAmount = tokenDelta(transaction, wallet, "So11111111111111111111111111111111111111112");
    const nativeAmount = nativeSolDelta(transaction, wallet);
    const solAmount = Math.abs(wrappedSolAmount) >= Math.abs(nativeAmount) ? wrappedSolAmount : nativeAmount;
    let fillPriceUsd: number | null = null;
    if (tokenAddress === "So11111111111111111111111111111111111111112") {
      const counterpart = largestCounterTokenDelta(transaction, wallet, tokenAddress);
      if (!tokenAmount || !counterpart || tokenAmount * counterpart.amount >= 0) return [];
      const counterpartPriceUsd = await getSolanaPoolAudit(counterpart.mint).then(audit => audit.referencePriceUsd).catch(() => null);
      fillPriceUsd = counterpartPriceUsd ? Math.abs(counterpart.amount / tokenAmount) * counterpartPriceUsd : null;
    } else if (solPriceUsd && tokenAmount && solAmount && tokenAmount * solAmount < 0) {
      fillPriceUsd = Math.abs(solAmount / tokenAmount) * solPriceUsd;
    }
    if (fillPriceUsd === null || !Number.isFinite(fillPriceUsd) || fillPriceUsd <= 0) return [];
    const side: "buy" | "sell" = tokenAmount > 0 ? "buy" : "sell";
    return [{ signature, timestamp: transaction.blockTime ?? row.blockTime ?? Math.floor(Date.now() / 1_000), side, fillPriceUsd, notionalUsd: Math.abs(tokenAmount) * fillPriceUsd }];
  }));
  return parsed.flat();
}

export async function getExecutionReport(wallet: string, tokenAddress: string, solPriceUsd: number | null): Promise<{ source: string; trades: ExecutionTrade[]; pnl: unknown | null; note?: string; referencePriceUsd: number | null }> {
  const tokenAudit = await getSolanaPoolAudit(tokenAddress).catch(() => null);
  const referencePriceUsd = tokenAudit?.referencePriceUsd ?? null;
  const resolvedSolPriceUsd = solPriceUsd ?? (tokenAddress === "So11111111111111111111111111111111111111112" ? referencePriceUsd : await getSolanaPoolAudit("So11111111111111111111111111111111111111112").then(audit => audit.referencePriceUsd).catch(() => null));
  let source: string = "geckoterminal"; let pnl: unknown | null = null; let rawTrades: ParsedTrade[] = []; let usedRpcFallback = false;
  try {
    const tradesResponse = await coinGeckoOnchain(`/onchain/networks/solana/wallets/${encodeURIComponent(wallet)}/trades`, 20);
    source = tradesResponse.source; rawTrades = parseTrades(tradesResponse.data);
    try { const pnlResponse = await coinGeckoOnchain(`/onchain/wallets/${encodeURIComponent(wallet)}/pnl`, 20); pnl = pnlResponse.data; } catch { /* PnL is optional on non-Analyst plans. */ }
  } catch {
    rawTrades = await rpcFallbackTrades(wallet, tokenAddress, resolvedSolPriceUsd).catch(() => []);
    source = "solana-rpc + geckoterminal"; usedRpcFallback = true;
  }
  const matching = rawTrades.filter(trade => trade.fillPriceUsd > 0);
  const trades = await Promise.all(matching.map(async trade => {
    const marketPriceUsd = await candlePrice(tokenAddress, trade.timestamp).catch(() => referencePriceUsd);
    const slippagePct = marketPriceUsd && marketPriceUsd > 0 ? ((trade.fillPriceUsd - marketPriceUsd) / marketPriceUsd) * (trade.side === "sell" ? -1 : 1) * 100 : null;
    const executionDragUsd = marketPriceUsd && trade.notionalUsd !== null && slippagePct !== null ? Math.abs(slippagePct / 100) * trade.notionalUsd : null;
    return { ...trade, tokenAddress, marketPriceUsd, slippagePct, executionDragUsd, executionDragSol: executionDragUsd !== null && resolvedSolPriceUsd ? executionDragUsd / resolvedSolPriceUsd : null };
  }));
  return { source, trades, pnl, referencePriceUsd, note: trades.length ? (usedRpcFallback ? "Estimated from public Solana RPC fills and GeckoTerminal reference prices." : undefined) : "No indexed swap fills found for this wallet & mint." };
}
