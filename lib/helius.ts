export type PortfolioAsset = {
  id: string;
  name: string;
  symbol: string;
  image: string;
  quantity: number;
  price: number;
  value: number;
};

export type WalletTransaction = {
  signature: string;
  timestamp: number | null;
  type: string;
  source: string;
  description: string;
  succeeded: boolean;
};

export async function getAssetsByOwner(owner: string): Promise<PortfolioAsset[]> {
  const response = await fetch(`/api/portfolio/${encodeURIComponent(owner)}`, { cache: "no-store" });
  const payload = await response.json().catch(() => ({})) as { error?: string; assets?: PortfolioAsset[] };
  if (!response.ok) throw new Error(payload.error ?? "Helius could not load this wallet.");
  return payload.assets ?? [];
}

export async function getWalletHistory(owner: string, before?: string) {
  const query = before ? `?before=${encodeURIComponent(before)}` : "";
  const response = await fetch(`/api/history/${encodeURIComponent(owner)}${query}`, { cache: "no-store" });
  const payload = await response.json().catch(() => ({})) as { error?: string; transactions?: WalletTransaction[]; nextBefore?: string | null; hasMore?: boolean };
  if (!response.ok) throw new Error(payload.error ?? "Helius could not load wallet history.");
  return { transactions: payload.transactions ?? [], nextBefore: payload.nextBefore ?? null, hasMore: payload.hasMore ?? false };
}
