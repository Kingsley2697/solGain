"use client";

import { Bell, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { useSolanaWallet } from "@/components/wallet-provider";
import { conditionLabel, type AlertCondition, type WalletAlert } from "@/lib/alerts";
import { ensureWalletSession } from "@/lib/wallet-auth-client";
import type { MarketToken } from "@/lib/market";

const localAlertsKey = (owner: string) => `solgain:local-alerts:${owner}`;

function readLocalAlerts(owner: string): WalletAlert[] {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(localAlertsKey(owner)) ?? "[]");
    return Array.isArray(value) ? value.filter((alert): alert is WalletAlert => Boolean(alert && typeof alert === "object" && typeof (alert as WalletAlert).id === "string")) : [];
  } catch { return []; }
}

function writeLocalAlerts(owner: string, alerts: WalletAlert[]) {
  window.localStorage.setItem(localAlertsKey(owner), JSON.stringify(alerts));
}

function applicationServerKey(value: string) {
  const padded = value + "=".repeat((4 - value.length % 4) % 4);
  const raw = atob(padded.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, character => character.charCodeAt(0));
}

export function TokenAlerts({ token }: { token: MarketToken }) {
  const { publicKey, signMessage } = useSolanaWallet();
  const [alerts, setAlerts] = useState<WalletAlert[]>([]);
  const [condition, setCondition] = useState<AlertCondition>("price_above");
  const [target, setTarget] = useState(token.price > 0 ? token.price.toString() : "");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const load = async () => {
    if (!publicKey) return;
    const local = readLocalAlerts(publicKey).filter(alert => alert.token_address === token.address);
    setAlerts(local);
    if (!signMessage) return;
    try {
      if (!await ensureWalletSession(publicKey, signMessage)) return;
      const response = await fetch(`/api/alerts/${encodeURIComponent(publicKey)}`, { cache: "no-store" });
      const payload = await response.json().catch(() => ({})) as { alerts?: WalletAlert[]; error?: string };
      if (!response.ok) throw new Error(payload.error ?? "Could not load alerts.");
      const remote = (payload.alerts ?? []).filter(alert => alert.token_address === token.address);
      setAlerts([...local, ...remote]);
    } catch (error) { setMessage(error instanceof Error ? error.message : "Could not load alerts."); }
  };
  useEffect(() => { void load(); }, [publicKey, signMessage, token.address]); // eslint-disable-line react-hooks/exhaustive-deps
  const create = async () => {
    if (!publicKey) return setMessage("Connect a wallet to save alerts.");
    if (!Number.isFinite(Number(target)) || Number(target) < 0) return setMessage("Enter a non-negative alert target.");
    setBusy(true); setMessage("");
    try {
      if (!("serviceWorker" in navigator) || !process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY) throw new Error("Browser push is not configured on this deployment.");
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: applicationServerKey(process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY) });
      const localAlert: WalletAlert = {
        id: `local-${typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`}`,
        wallet_address: publicKey,
        token_address: token.address,
        condition_type: condition,
        target_value: Number(target),
        channels: { push: true },
        active: true,
        last_observed_value: null,
        last_triggered_at: null,
        created_at: new Date().toISOString(),
      };
      const local = [...readLocalAlerts(publicKey), localAlert];
      writeLocalAlerts(publicKey, local);
      setAlerts(current => [localAlert, ...current]);
      if (!signMessage || !await ensureWalletSession(publicKey, signMessage)) {
        setMessage("Alert saved only in this browser. Sign in to enable server monitoring.");
        return;
      }
      const response = await fetch(`/api/alerts/${encodeURIComponent(publicKey)}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ tokenAddress: token.address, condition, target: Number(target), channels: { push: true }, destination: { pushSubscription: subscription.toJSON() } }) });
      const payload = await response.json().catch(() => ({})) as { alert?: WalletAlert; error?: string };
      if (!response.ok || !payload.alert) throw new Error(payload.error ?? "Could not create alert.");
      writeLocalAlerts(publicKey, local.filter(alert => alert.id !== localAlert.id));
      setAlerts(current => [payload.alert!, ...current.filter(alert => alert.id !== localAlert.id)]);
      setMessage("Browser alert saved. It will notify only when this condition is crossed.");
    } catch (error) { setMessage(`Alert saved only in this browser. ${error instanceof Error ? error.message : "Server monitoring is unavailable."}`); }
    finally { setBusy(false); }
  };
  const remove = async (id: string) => {
    if (!publicKey) return;
    const local = readLocalAlerts(publicKey).filter(alert => alert.id !== id);
    writeLocalAlerts(publicKey, local);
    setAlerts(current => current.filter(alert => alert.id !== id));
    if (id.startsWith("local-")) return;
    const response = await fetch(`/api/alerts/${encodeURIComponent(publicKey)}?id=${encodeURIComponent(id)}`, { method: "DELETE" });
    if (!response.ok) setMessage("The server alert could not be deleted. It may reappear after a refresh.");
  };
  const targetLabel = condition === "risk_below" ? "Risk score" : condition === "volume_above" ? "USD volume" : condition === "liquidity_below" ? "USD liquidity" : "USD price";
  return <section className="alerts-panel"><div className="panel-title"><strong><Bell size={14} /> Browser alerts</strong><span>ALERTS ONLY</span></div><div className="alert-form"><label>Condition<select value={condition} onChange={event => setCondition(event.target.value as AlertCondition)}>{(["price_above", "price_below", "liquidity_below", "volume_above", "risk_below"] as AlertCondition[]).map(item => <option key={item} value={item}>{conditionLabel(item)}</option>)}</select></label><label>{targetLabel}<input type="number" min="0" step="any" value={target} onChange={event => setTarget(event.target.value)} /></label></div><button className="alert-submit" onClick={() => void create()} disabled={busy}>{busy ? "Saving…" : "Create browser alert"}</button>{message && <p className="trade-message" role="status">{message}</p>}<div className="alert-list">{alerts.map(alert => <div key={alert.id}><span>{conditionLabel(alert.condition_type)} {alert.target_value}</span><button className="danger" aria-label="Delete alert" onClick={() => void remove(alert.id)}><Trash2 size={12} /></button></div>)}</div></section>;
}
