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

function parseTrades(payload: unknown, tokenAddress: string): ParsedTrade[] {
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

async function rpcFallbackTrades(wallet: string, tokenAddress: string) {
  // A deliberately conservative RPC fallback: it proves public wallet access
  // is available without guessing token amounts from opaque instructions.
  const response = await fetch("https://api.mainnet-beta.solana.com", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getSignaturesForAddress", params: [wallet, { limit: 20 }] }), cache: "no-store", signal: AbortSignal.timeout(9_000) });
  const json = await response.json().catch(() => ({})) as { result?: { signature?: string; blockTime?: number | null }[] };
  return (json.result ?? []).filter(item => item.blockTime).map(item => ({ signature: item.signature ?? "", timestamp: item.blockTime!, tokenAddress, side: "buy" as const, fillPriceUsd: 0, notionalUsd: null }));
}

export async function getExecutionReport(wallet: string, tokenAddress: string, solPriceUsd: number | null): Promise<{ source: DataSource | "solana-rpc"; trades: ExecutionTrade[]; pnl: unknown | null; note?: string }> {
  let source: DataSource | "solana-rpc" = "geckoterminal"; let pnl: unknown | null = null;
  let rawTrades: ParsedTrade[] = [];
  try {
    const tradesResponse = await coinGeckoOnchain(`/onchain/networks/solana/wallets/${encodeURIComponent(wallet)}/trades`, 20);
    source = tradesResponse.source; rawTrades = parseTrades(tradesResponse.data, tokenAddress);
    try { const pnlResponse = await coinGeckoOnchain(`/onchain/wallets/${encodeURIComponent(wallet)}/pnl`, 20); pnl = pnlResponse.data; } catch { /* PnL is optional on non-Analyst plans. */ }
  } catch { rawTrades = await rpcFallbackTrades(wallet, tokenAddress); source = "solana-rpc"; }
  const matching = rawTrades.filter(trade => trade.fillPriceUsd > 0);
  const trades = await Promise.all(matching.map(async trade => {
    const marketPriceUsd = await candlePrice(tokenAddress, trade.timestamp).catch(() => null);
    const slippagePct = marketPriceUsd && marketPriceUsd > 0 ? ((trade.fillPriceUsd - marketPriceUsd) / marketPriceUsd) * (trade.side === "sell" ? -1 : 1) * 100 : null;
    const executionDragUsd = marketPriceUsd && trade.notionalUsd !== null && slippagePct !== null ? Math.abs(slippagePct / 100) * trade.notionalUsd : null;
    return { ...trade, tokenAddress, marketPriceUsd, slippagePct, executionDragUsd, executionDragSol: executionDragUsd !== null && solPriceUsd ? executionDragUsd / solPriceUsd : null };
  }));
  return { source, trades, pnl, note: trades.length ? undefined : "Analyst wallet trades were unavailable; connect an Analyst plan or use a wallet with indexed swaps." };
}
