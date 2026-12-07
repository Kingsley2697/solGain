export type ProviderVerification = "verified" | "unverified" | "unknown" | "native";

export type MarketToken = {
  address: string;
  name: string;
  symbol: string;
  price: number;
  change: number;
  changeWindow: "1h" | "24h";
  volume24h: number;
  marketCap: number;
  fdv?: number;
  circulatingSupply?: number;
  totalSupply?: number;
  holders?: number;
  liquidity?: number;
  providerVerification: ProviderVerification;
  registryVerified?: boolean;
  impersonates?: string;
  officialMint?: string;
  unstableMarketCap?: boolean;
  createdAt?: number;
  logoURI?: string;
  color: string;
};
