import { VersionedTransaction } from "@solana/web3.js";

type Json = Record<string, unknown>;
type WalletSign = (transaction: VersionedTransaction) => Promise<VersionedTransaction>;

async function request(path: string, init?: RequestInit): Promise<Json> {
  const response = await fetch(path, { ...init, cache: "no-store" });
  const payload = await response.json().catch(() => ({})) as Json;
  if (!response.ok) throw new Error(typeof payload.error === "string" ? payload.error : "Jupiter limit orders are unavailable.");
  return payload;
}

function encodeTransaction(transaction: VersionedTransaction) {
  const bytes = transaction.serialize();
  let binary = "";
  for (let index = 0; index < bytes.length; index += 1) binary += String.fromCharCode(bytes[index]);
  return btoa(binary);
}

async function signAndExecute(payload: Json, signTransaction: WalletSign) {
  if (typeof payload.transaction !== "string" || typeof payload.requestId !== "string") throw new Error(typeof payload.error === "string" ? payload.error : "Jupiter did not return a signable transaction.");
  const bytes = Uint8Array.from(atob(payload.transaction), character => character.charCodeAt(0));
  const signedTransaction = encodeTransaction(await signTransaction(VersionedTransaction.deserialize(bytes)));
  const result = await request("/api/jupiter/limit-orders/execute", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ requestId: payload.requestId, signedTransaction }) });
  if (result.status === "Failed" || result.error) throw new Error(typeof result.error === "string" ? result.error : "Jupiter could not confirm the signed order transaction.");
  return result;
}

export async function createJupiterLimitOrder(order: { maker: string; payer: string; inputMint: string; outputMint: string; makingAmount: string; takingAmount: string; expiredAt?: number }, signTransaction: WalletSign) {
  const prepared = await request("/api/jupiter/limit-orders", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(order) });
  return signAndExecute(prepared, signTransaction);
}

export async function getJupiterLimitOrders(user: string) {
  return request(`/api/jupiter/limit-orders?user=${encodeURIComponent(user)}`);
}

export async function cancelJupiterLimitOrder(order: string, maker: string, signTransaction: WalletSign) {
  const prepared = await request("/api/jupiter/limit-orders", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ order, maker }) });
  return signAndExecute(prepared, signTransaction);
}
