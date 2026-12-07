const defaultPrimary = "https://api.mainnet-beta.solana.com";
const publicFallbacks = ["https://api.mainnet-beta.solana.com", "https://solana-rpc.publicnode.com"];

export function getSolanaRpcUrls() {
  const helius = process.env.HELIUS_API_KEY
    ? `https://mainnet.helius-rpc.com/?api-key=${encodeURIComponent(process.env.HELIUS_API_KEY)}`
    : "";
  const configuredPrimary = process.env.SOLANA_RPC_ENDPOINT?.trim();
  const primary = configuredPrimary || helius || defaultPrimary;
  const configuredFallbacks = (process.env.SOLANA_RPC_FALLBACK_URLS ?? "")
    .split(",")
    .map(endpoint => endpoint.trim())
    .filter(Boolean);
  return [...new Set([primary, ...configuredFallbacks, helius, ...publicFallbacks].filter(Boolean))].slice(0, 4);
}
