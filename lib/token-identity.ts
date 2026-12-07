export const NATIVE_SOL_MINT = "So11111111111111111111111111111111111111112";

export function isNativeSolAddress(address: string) {
  return address === NATIVE_SOL_MINT;
}
