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
    .select("target_wallet").eq("owner_wallet", owner).order("created_at", { ascending: true });
  if (error) return NextResponse.json({ error: error.message }, { status: 502 });
  return NextResponse.json({ wallets: (data ?? []).map(row => row.target_wallet) }, { headers: { "Cache-Control": "no-store" } });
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
  // The hosted table uses an `id` primary key and does not require a composite
  // unique index for owner/target pairs. Check first so repeated UI actions do
  // not create duplicates.
  const { data: existing, error: existingError } = await access.supabase.from("watched_wallets")
    .select("id").eq("owner_wallet", owner).eq("target_wallet", address).maybeSingle();
  if (existingError) return NextResponse.json({ error: existingError.message }, { status: 502 });
  if (existing) return NextResponse.json({ ok: true });
  const { error } = await access.supabase.from("watched_wallets")
    .insert({ owner_wallet: owner, target_wallet: address });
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
  const { error } = await access.supabase.from("watched_wallets").delete().eq("owner_wallet", owner).eq("target_wallet", address);
  return error ? NextResponse.json({ error: error.message }, { status: 502 }) : NextResponse.json({ ok: true });
}
