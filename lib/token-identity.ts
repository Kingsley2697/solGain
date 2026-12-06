type TokenIdentityInput = { address: string; symbol: string; providerVerified?: boolean };
export type TokenIdentity = { verified: boolean; impersonates?: string };

// Ticker matches are not identity checks. Only a matching, allowlisted mint is.
const protectedSymbols: Record<string, { name: string; officialMints: readonly string[] }> = {
  ZEC: { name: "Zcash", officialMints: [] },
  BTC: { name: "Bitcoin", officialMints: [] },
  SOL: { name: "Solana", officialMints: ["So11111111111111111111111111111111111111112"] },
  TRUMP: { name: "Official Trump", officialMints: ["6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN"] },
  ETH: { name: "Ethereum", officialMints: [] },
  DOGE: { name: "Dogecoin", officialMints: [] },
  XRP: { name: "XRP", officialMints: [] },
};

export function getTokenIdentity({ address, symbol, providerVerified }: TokenIdentityInput): TokenIdentity {
  const claimed = protectedSymbols[symbol.trim().toUpperCase()];
  if (!claimed) return { verified: providerVerified === true };
  return claimed.officialMints.includes(address) ? { verified: true } : { verified: false, impersonates: claimed.name };
}
