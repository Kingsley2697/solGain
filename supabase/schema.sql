-- Current hosted Supabase persistence schema. Browser clients never access
-- these tables directly; wallet-authenticated routes use SUPABASE_SERVICE_ROLE_KEY.

create table if not exists public.token_risk_snapshots (
  mint_address text primary key,
  risk_score numeric,
  risk_level text not null default 'unknown',
  top10_pct numeric,
  liquidity_locked_pct numeric,
  dev_status text not null default 'unknown',
  bundle_detected boolean not null default false,
  explanations_json jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  constraint token_risk_snapshots_mint_address_length check (char_length(mint_address) between 32 and 44)
);

create table if not exists public.watched_wallets (
  id uuid primary key default gen_random_uuid(),
  owner_wallet text not null,
  target_wallet text not null,
  label text,
  created_at timestamptz not null default now(),
  constraint watched_wallets_owner_length check (char_length(owner_wallet) between 32 and 44),
  constraint watched_wallets_target_length check (char_length(target_wallet) between 32 and 44)
);

create table if not exists public.user_alerts (
  id uuid primary key default gen_random_uuid(),
  owner_wallet text not null,
  mint_address text not null,
  alert_type text not null check (alert_type in ('price_above', 'price_below', 'liquidity_below', 'volume_above', 'risk_below')),
  threshold_value numeric not null check (threshold_value >= 0),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  channel text not null default 'push',
  push_subscription jsonb,
  threshold_history jsonb not null default '[]'::jsonb,
  constraint user_alerts_owner_length check (char_length(owner_wallet) between 32 and 44),
  constraint user_alerts_mint_address_length check (char_length(mint_address) between 32 and 44)
);

create table if not exists public.user_alert_deliveries (
  id bigint generated always as identity primary key,
  alert_id uuid not null references public.user_alerts(id) on delete cascade,
  owner_wallet text not null,
  mint_address text not null,
  payload jsonb not null check (jsonb_typeof(payload) = 'object'),
  delivered_at timestamptz not null default now()
);

create index if not exists token_risk_snapshots_updated_at_idx on public.token_risk_snapshots (updated_at desc);
create index if not exists watched_wallets_owner_created_at_idx on public.watched_wallets (owner_wallet, created_at desc);
create unique index if not exists watched_wallets_owner_target_idx on public.watched_wallets (owner_wallet, target_wallet);
create index if not exists user_alerts_owner_created_at_idx on public.user_alerts (owner_wallet, created_at desc);
create index if not exists user_alerts_active_mint_idx on public.user_alerts (mint_address) where is_active;
create index if not exists user_alert_deliveries_alert_delivered_at_idx on public.user_alert_deliveries (alert_id, delivered_at desc);

alter table public.token_risk_snapshots enable row level security;
alter table public.watched_wallets enable row level security;
alter table public.user_alerts enable row level security;
alter table public.user_alert_deliveries enable row level security;

revoke all on public.token_risk_snapshots, public.watched_wallets, public.user_alerts, public.user_alert_deliveries from public, anon, authenticated;
grant select, insert, update on public.token_risk_snapshots to service_role;
grant select, insert, delete on public.watched_wallets to service_role;
grant select, insert, update, delete on public.user_alerts to service_role;
grant select, insert on public.user_alert_deliveries to service_role;
