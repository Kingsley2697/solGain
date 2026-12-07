type TokenIdentityInput = { address: string; symbol: string };
export type TokenIdentity = { impersonates?: string };
export const NATIVE_SOL_MINT = "So11111111111111111111111111111111111111112";
export const NATIVE_SOL_ADDRESS = "11111111111111111111111111111111";

// Ticker matches are not identity checks. Only a matching, allowlisted mint is.
const protectedSymbols: Record<string, { name: string; officialMints: readonly string[] }> = {
  ZEC: { name: "Zcash", officialMints: [] },
  BTC: { name: "Bitcoin", officialMints: [] },
  SOL: { name: "Solana", officialMints: [NATIVE_SOL_MINT] },
  TRUMP: { name: "Official Trump", officialMints: ["6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN"] },
  ETH: { name: "Ethereum", officialMints: [] },
  DOGE: { name: "Dogecoin", officialMints: [] },
  XRP: { name: "XRP", officialMints: [] },
};

export function getTokenIdentity({ address, symbol }: TokenIdentityInput): TokenIdentity {
  const claimed = protectedSymbols[symbol.trim().toUpperCase()];
  if (!claimed || claimed.officialMints.includes(address)) return {};
  return { impersonates: claimed.name };
}

export function getOfficialTokenMint(symbol: string): string | null {
  return protectedSymbols[symbol.trim().toUpperCase()]?.officialMints[0] ?? null;
}

export function isNativeSolAddress(address: string) {
  return address === NATIVE_SOL_MINT || address === NATIVE_SOL_ADDRESS;
}

export function normalizeNativeSolAddress(address: string) {
  return address === NATIVE_SOL_ADDRESS ? NATIVE_SOL_MINT : address;
}
