export type ExitTargetId = "tp1" | "tp2" | "tp3";
export type ExitTarget = { id: ExitTargetId; price: number; allocation: number; triggered?: boolean };
export type ExitOrder = { id: string; wallet: string; tokenAddress: string; tokenSymbol: string; positionAmount: number; entryPrice: number; stopLoss: { price: number; triggered?: boolean }; targets: ExitTarget[]; createdAt: number };

const storageKey = "solgain:exit-orders:v1";
export const exitOrdersChangedEvent = "solgain:exit-orders-changed";

function allOrders(): ExitOrder[] {
  if (typeof window === "undefined") return [];
  try {
    const value = JSON.parse(window.localStorage.getItem(storageKey) ?? "[]") as unknown;
    return Array.isArray(value) ? value.filter((order): order is ExitOrder => Boolean(order && typeof order === "object")) : [];
  } catch { return []; }
}

function save(orders: ExitOrder[]) {
  if (typeof window === "undefined") return;
  try { window.localStorage.setItem(storageKey, JSON.stringify(orders)); window.dispatchEvent(new Event(exitOrdersChangedEvent)); } catch { /* Storage is optional. */ }
}

export function readExitOrders(wallet: string, tokenAddress: string) { return allOrders().filter(order => order.wallet === wallet && order.tokenAddress === tokenAddress); }
export function addExitOrder(order: ExitOrder) { save([...allOrders(), order]); }
export function removeExitOrder(id: string) { save(allOrders().filter(order => order.id !== id)); }
export function updateExitOrder(id: string, update: (order: ExitOrder) => ExitOrder) { const next = allOrders().map(order => order.id === id ? update(order) : order); save(next); return next.find(order => order.id === id) ?? null; }
export function hasActiveExitLevels(order: ExitOrder) { return !order.stopLoss.triggered && order.targets.some(target => !target.triggered); }
