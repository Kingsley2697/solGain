import { PublicKey } from "@solana/web3.js";
import { NextRequest, NextResponse } from "next/server";
import { alertConditions, type AlertChannels, type AlertCondition, type AlertDestination } from "@/lib/alerts";
import { exceedsContentLength, isRateLimited, isSameOrigin } from "@/lib/api-security";
import { createSupabaseServiceClient } from "@/lib/supabase-server";
import { readWalletSession, SESSION_COOKIE } from "@/lib/wallet-auth";

export const runtime = "nodejs";

function authorize(request: NextRequest, owner: string) {
  try { new PublicKey(owner); } catch { return null; }
  try { if (readWalletSession(request.cookies.get(SESSION_COOKIE)?.value)?.address !== owner) return null; } catch { return null; }
  return createSupabaseServiceClient();
}

function validDestination(channels: AlertChannels, destination: AlertDestination) {
  return channels.push === true && Boolean(destination.pushSubscription?.endpoint);
}

type RouteContext = { params: Promise<{ owner: string }> };
type ThresholdHistoryEntry = { observed_value?: unknown; observed_at?: unknown; fired?: unknown };
type HostedAlert = { id: string; owner_wallet: string; mint_address: string; alert_type: AlertCondition; threshold_value: number; is_active: boolean; channel: string; push_subscription: unknown; threshold_history: unknown; created_at: string };

function historyEntries(value: unknown): ThresholdHistoryEntry[] {
  return Array.isArray(value) ? value.filter((entry): entry is ThresholdHistoryEntry => Boolean(entry) && typeof entry === "object") : [];
}

function latestNumber(history: ThresholdHistoryEntry[]) {
  for (const entry of [...history].reverse()) {
    const value = Number(entry.observed_value);
    if (Number.isFinite(value)) return value;
  }
  return null;
}

function latestTriggeredAt(history: ThresholdHistoryEntry[]) {
  for (const entry of [...history].reverse()) {
    if (entry.fired === true && typeof entry.observed_at === "string") return entry.observed_at;
  }
  return null;
}

function toWalletAlert(alert: HostedAlert) {
  const history = historyEntries(alert.threshold_history);
  return {
    id: alert.id,
    wallet_address: alert.owner_wallet,
    token_address: alert.mint_address,
    condition_type: alert.alert_type,
    target_value: Number(alert.threshold_value),
    channels: { push: alert.channel === "push" } as AlertChannels,
    active: alert.is_active,
    last_observed_value: latestNumber(history),
    last_triggered_at: latestTriggeredAt(history),
    created_at: alert.created_at,
  };
}

export async function GET(request: NextRequest, { params }: RouteContext) {
  const { owner } = await params;
  const supabase = authorize(request, owner);
  if (!supabase) return NextResponse.json({ error: "Wallet signature and alert storage configuration are required." }, { status: 401 });
  const { data, error } = await supabase.from("user_alerts").select("id,owner_wallet,mint_address,alert_type,threshold_value,is_active,channel,push_subscription,threshold_history,created_at").eq("owner_wallet", owner).order("created_at", { ascending: false });
  return error ? NextResponse.json({ error: error.message }, { status: 502 }) : NextResponse.json({ alerts: (data ?? []).map(toWalletAlert) }, { headers: { "Cache-Control": "no-store" } });
}

export async function PUT(request: NextRequest, { params }: RouteContext) {
  const { owner } = await params;
  if (!isSameOrigin(request) || exceedsContentLength(request.headers, 16_000)) return NextResponse.json({ error: "Invalid alert request." }, { status: 400 });
  if (isRateLimited(request.headers, "alerts-write", 20, 60_000)) return NextResponse.json({ error: "Too many alert updates. Please wait a minute." }, { status: 429 });
  const supabase = authorize(request, owner);
  if (!supabase) return NextResponse.json({ error: "Wallet signature and alert storage configuration are required." }, { status: 401 });
  const body = await request.json().catch(() => null) as { tokenAddress?: unknown; condition?: unknown; target?: unknown; channels?: unknown; destination?: unknown } | null;
  if (!body || typeof body.tokenAddress !== "string" || !alertConditions.includes(body.condition as AlertCondition) || !Number.isFinite(Number(body.target)) || Number(body.target) < 0 || typeof body.channels !== "object" || !body.channels || typeof body.destination !== "object" || !body.destination) return NextResponse.json({ error: "Invalid alert details." }, { status: 400 });
  try { new PublicKey(body.tokenAddress); } catch { return NextResponse.json({ error: "Invalid token address." }, { status: 400 }); }
  const channels = body.channels as AlertChannels;
  const destination = body.destination as AlertDestination;
  if (!validDestination(channels, destination)) return NextResponse.json({ error: "A valid browser-push subscription is required." }, { status: 400 });
  const { data, error } = await supabase.from("user_alerts")
    .insert({ owner_wallet: owner, mint_address: body.tokenAddress, alert_type: body.condition, threshold_value: Number(body.target), is_active: true, channel: "push", push_subscription: destination.pushSubscription, threshold_history: [] })
    .select("id,owner_wallet,mint_address,alert_type,threshold_value,is_active,channel,push_subscription,threshold_history,created_at").single<HostedAlert>();
  return error ? NextResponse.json({ error: error.message }, { status: 502 }) : NextResponse.json({ alert: data ? toWalletAlert(data) : null });
}

export async function DELETE(request: NextRequest, { params }: RouteContext) {
  const { owner } = await params;
  if (!isSameOrigin(request)) return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
  const supabase = authorize(request, owner);
  if (!supabase) return NextResponse.json({ error: "Wallet signature and alert storage configuration are required." }, { status: 401 });
  const id = request.nextUrl.searchParams.get("id");
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: "Invalid alert." }, { status: 400 });
  const { error } = await supabase.from("user_alerts").delete().eq("id", id).eq("owner_wallet", owner);
  return error ? NextResponse.json({ error: error.message }, { status: 502 }) : NextResponse.json({ ok: true });
}
