import { PublicKey } from "@solana/web3.js";
import { NextRequest, NextResponse } from "next/server";
import { exceedsContentLength, isRateLimited, isSameOrigin } from "@/lib/api-security";
import { createSupabaseServiceClient } from "@/lib/supabase-server";
import { readWalletSession, SESSION_COOKIE } from "@/lib/wallet-auth";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ owner: string }> };

function authorizedClient(request: NextRequest, owner: string) {
  try { new PublicKey(owner); }
  catch { return { error: NextResponse.json({ error: "Invalid Solana wallet address." }, { status: 400 }) }; }
  try {
    const session = readWalletSession(request.cookies.get(SESSION_COOKIE)?.value);
    if (!session || session.address !== owner) return { error: NextResponse.json({ error: "Wallet signature is required." }, { status: 401 }) };
  } catch { return { error: NextResponse.json({ error: "Wallet sign-in is not configured." }, { status: 503 }) }; }
  const supabase = createSupabaseServiceClient();
  if (!supabase) return { error: NextResponse.json({ error: "Watched-wallet sync is not configured." }, { status: 503 }) };
  return { supabase };
}

function watchedAddress(body: unknown) {
  const value = body as { watchedWallet?: unknown };
  if (typeof value?.watchedWallet !== "string") return null;
  try { return new PublicKey(value.watchedWallet).toBase58(); }
  catch { return null; }
}

export async function GET(request: NextRequest, { params }: RouteContext) {
  const { owner } = await params;
  const access = authorizedClient(request, owner);
  if ("error" in access) return access.error;
  const { data, error } = await access.supabase.from("watched_wallets")
    .select("watched_wallet").eq("owner_wallet", owner).order("created_at", { ascending: true });
  if (error) return NextResponse.json({ error: error.message }, { status: 502 });
  return NextResponse.json({ wallets: (data ?? []).map(row => row.watched_wallet) }, { headers: { "Cache-Control": "no-store" } });
}

export async function PUT(request: NextRequest, { params }: RouteContext) {
  const { owner } = await params;
  if (!isSameOrigin(request)) return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
  if (exceedsContentLength(request.headers, 2_048)) return NextResponse.json({ error: "Request is too large." }, { status: 413 });
  if (isRateLimited(request.headers, "watched-wallet-write", 40, 60_000)) return NextResponse.json({ error: "Too many watched-wallet changes. Please wait a minute." }, { status: 429 });
  const access = authorizedClient(request, owner);
  if ("error" in access) return access.error;
  const address = watchedAddress(await request.json().catch(() => null));
  if (!address) return NextResponse.json({ error: "Invalid watched wallet address." }, { status: 400 });
  const { error } = await access.supabase.from("watched_wallets")
    .upsert({ owner_wallet: owner, watched_wallet: address }, { onConflict: "owner_wallet,watched_wallet", ignoreDuplicates: true });
  return error ? NextResponse.json({ error: error.message }, { status: 502 }) : NextResponse.json({ ok: true });
}

export async function DELETE(request: NextRequest, { params }: RouteContext) {
  const { owner } = await params;
  if (!isSameOrigin(request)) return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
  if (exceedsContentLength(request.headers, 2_048)) return NextResponse.json({ error: "Request is too large." }, { status: 413 });
  const access = authorizedClient(request, owner);
  if ("error" in access) return access.error;
  const address = watchedAddress(await request.json().catch(() => null));
  if (!address) return NextResponse.json({ error: "Invalid watched wallet address." }, { status: 400 });
  const { error } = await access.supabase.from("watched_wallets").delete().eq("owner_wallet", owner).eq("watched_wallet", address);
  return error ? NextResponse.json({ error: error.message }, { status: 502 }) : NextResponse.json({ ok: true });
}
