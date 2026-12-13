import * as webpush from "web-push";
import { NextRequest, NextResponse } from "next/server";
import type { AlertCondition, AlertDestination } from "@/lib/alerts";
import { createSupabaseServiceClient } from "@/lib/supabase-server";

export const runtime = "nodejs";
type ThresholdHistoryEntry = { observed_value?: unknown; observed_at?: unknown; fired?: unknown };
type AlertRow = { id: string; owner_wallet: string; mint_address: string; alert_type: AlertCondition; threshold_value: number; is_active: boolean; channel: string; push_subscription: unknown; threshold_history: unknown };
type Market = { price: number; liquidity: number; volume: number };

async function market(address: string): Promise<Market | null> {
  const key = process.env.BIRDEYE_API_KEY;
  if (!key) return null;
  const response = await fetch(`https://public-api.birdeye.so/defi/token_overview?address=${encodeURIComponent(address)}`, { headers: { "X-API-KEY": key, "x-chain": "solana" }, cache: "no-store", signal: AbortSignal.timeout(8_000) });
  const payload = await response.json().catch(() => ({})) as { data?: { price?: unknown; liquidity?: unknown; v24hUSD?: unknown } };
  if (!response.ok || !payload.data) return null;
  return { price: Number(payload.data.price) || 0, liquidity: Number(payload.data.liquidity) || 0, volume: Number(payload.data.v24hUSD) || 0 };
}

async function risk(address: string) {
  const response = await fetch(`https://api.rugcheck.xyz/v1/tokens/${encodeURIComponent(address)}/report`, { cache: "no-store", signal: AbortSignal.timeout(8_000) });
  const payload = await response.json().catch(() => ({})) as { score_normalized?: unknown; score_normalised?: unknown };
  return response.ok ? Number(payload.score_normalized ?? payload.score_normalised) : NaN;
}

function matched(condition: AlertCondition, value: number, target: number, previous: number | null) {
  if (!Number.isFinite(value)) return false;
  if (condition === "price_above" || condition === "volume_above") return value >= target && (previous === null || previous < target);
  return value <= target && (previous === null || previous > target);
}

function historyEntries(value: unknown): ThresholdHistoryEntry[] {
  return Array.isArray(value) ? value.filter((entry): entry is ThresholdHistoryEntry => Boolean(entry) && typeof entry === "object") : [];
}

function lastObservedValue(history: ThresholdHistoryEntry[]) {
  for (const entry of [...history].reverse()) {
    const value = Number(entry.observed_value);
    if (Number.isFinite(value)) return value;
  }
  return null;
}

function pushDestination(value: unknown): AlertDestination | null {
  if (!value || typeof value !== "object" || !("endpoint" in value) || typeof value.endpoint !== "string") return null;
  return { pushSubscription: value as PushSubscriptionJSON };
}

async function deliverPush(destination: AlertDestination | null, title: string, body: string, url: string) {
  if (!destination?.pushSubscription || !process.env.VAPID_SUBJECT || !process.env.VAPID_PUBLIC_KEY || !process.env.VAPID_PRIVATE_KEY) return { status: "failed" as const, detail: "Push delivery is not configured." };
  try {
    webpush.setVapidDetails(process.env.VAPID_SUBJECT, process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
    await webpush.sendNotification(destination.pushSubscription as Parameters<typeof webpush.sendNotification>[0], JSON.stringify({ title, body, url }));
    return { status: "sent" as const };
  } catch (error) {
    return { status: "failed" as const, detail: error instanceof Error ? error.message.slice(0, 180) : "Push delivery failed." };
  }
}

export async function GET(request: NextRequest) {
  // Vercel Cron sends CRON_SECRET. ALERT_CRON_SECRET remains supported for
  // non-Vercel schedulers and local worker tests.
  const cronSecret = process.env.CRON_SECRET ?? process.env.ALERT_CRON_SECRET;
  if (!cronSecret || request.headers.get("authorization") !== `Bearer ${cronSecret}`) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  const supabase = createSupabaseServiceClient();
  if (!supabase) return NextResponse.json({ error: "Alert storage is not configured." }, { status: 503 });
  const { data, error } = await supabase.from("user_alerts")
    .select("id,owner_wallet,mint_address,alert_type,threshold_value,is_active,channel,push_subscription,threshold_history").eq("is_active", true).limit(200);
  if (error) return NextResponse.json({ error: error.message }, { status: 502 });
  const cache = new Map<string, Market | null>();
  let triggered = 0;
  for (const alert of (data ?? []) as AlertRow[]) {
    let current: number;
    if (alert.alert_type === "risk_below") current = await risk(alert.mint_address);
    else {
      if (!cache.has(alert.mint_address)) cache.set(alert.mint_address, await market(alert.mint_address));
      const value = cache.get(alert.mint_address);
      current = alert.alert_type === "liquidity_below" ? value?.liquidity ?? NaN : alert.alert_type === "volume_above" ? value?.volume ?? NaN : value?.price ?? NaN;
    }
    const history = historyEntries(alert.threshold_history);
    const fires = matched(alert.alert_type, current, Number(alert.threshold_value), lastObservedValue(history));
    const observedAt = new Date().toISOString();
    const nextHistory = [...history, { observed_value: current, observed_at: observedAt, fired: fires }].slice(-50);
    const { error: historyError } = await supabase.from("user_alerts").update({ threshold_history: nextHistory }).eq("id", alert.id).eq("owner_wallet", alert.owner_wallet);
    if (historyError) {
      console.error("Could not update alert threshold history.", historyError.message);
      continue;
    }
    if (!fires) continue;
    triggered += 1;
    const title = "SolGain market alert";
    const body = `${alert.alert_type.replace(/_/g, " ")}: ${current.toLocaleString("en-US", { maximumFractionDigits: 8 })} (target ${Number(alert.threshold_value).toLocaleString()})`;
    const outcome = alert.channel === "push"
      ? await deliverPush(pushDestination(alert.push_subscription), title, body, `/token/${alert.mint_address}`)
      : { status: "failed" as const, detail: `Unsupported alert channel: ${alert.channel}` };
    const { error: deliveryError } = await supabase.from("user_alert_deliveries").insert({
      alert_id: alert.id,
      owner_wallet: alert.owner_wallet,
      mint_address: alert.mint_address,
      payload: {
        alert_type: alert.alert_type,
        threshold_value: Number(alert.threshold_value),
        observed_value: current,
        channel: alert.channel,
        status: outcome.status,
        detail: outcome.detail ?? null,
      },
      delivered_at: observedAt,
    });
    if (deliveryError) console.error("Could not record alert delivery.", deliveryError.message);
  }
  return NextResponse.json({ processed: data?.length ?? 0, triggered }, { headers: { "Cache-Control": "no-store" } });
}
