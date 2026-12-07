const publicFallbacks = ["https://api.mainnet-beta.solana.com", "https://solana-rpc.publicnode.com"];

export function getSolanaRpcUrls() {
  const helius = process.env.HELIUS_API_KEY
    ? `https://mainnet.helius-rpc.com/?api-key=${encodeURIComponent(process.env.HELIUS_API_KEY)}`
    : "";
  const alchemy = process.env.ALCHEMY_API_KEY
    ? `https://solana-mainnet.g.alchemy.com/v2/${encodeURIComponent(process.env.ALCHEMY_API_KEY)}`
    : "";
  const configuredPrimary = process.env.SOLANA_RPC_ENDPOINT?.trim();
  const configuredFallbacks = (process.env.SOLANA_RPC_FALLBACK_URLS ?? "")
    .split(",")
    .map(endpoint => endpoint.trim())
    .filter(Boolean);
  return [...new Set([helius, alchemy, configuredPrimary, ...configuredFallbacks, ...publicFallbacks].filter((endpoint): endpoint is string => Boolean(endpoint)))];
}
