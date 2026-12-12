-- Run after the existing Supabase migrations. Browser clients never access
-- these tables directly: same-origin routes authenticate the wallet first and
-- use the server-only Supabase service-role key.

create table if not exists public.watched_wallets (
  owner_wallet text not null,
  watched_wallet text not null,
  created_at timestamptz not null default now(),
  primary key (owner_wallet, watched_wallet),
  constraint watched_wallets_owner_length check (char_length(owner_wallet) between 32 and 44),
  constraint watched_wallets_address_length check (char_length(watched_wallet) between 32 and 44)
);

create index if not exists watched_wallets_watched_wallet_idx
  on public.watched_wallets (watched_wallet);

alter table public.watched_wallets enable row level security;
revoke all on table public.watched_wallets from public, anon, authenticated;
grant select, insert, delete on table public.watched_wallets to service_role;
drop policy if exists watched_wallets_service_role on public.watched_wallets;
create policy watched_wallets_service_role on public.watched_wallets
  for all to service_role using (true) with check (true);

create index if not exists watched_wallets_owner_wallet_created_at_idx
  on public.watched_wallets (owner_wallet, created_at desc);

create table if not exists public.user_alerts (
  id uuid primary key default gen_random_uuid(),
  wallet_address text not null,
  token_address text not null,
  condition_type text not null check (condition_type in ('price_above', 'price_below', 'liquidity_below', 'volume_above', 'risk_below')),
  target_value numeric not null check (target_value >= 0),
  channels jsonb not null default '{"push":true}'::jsonb,
  destination_ciphertext text,
  active boolean not null default true,
  last_observed_value numeric,
  last_triggered_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint user_alerts_wallet_address_length check (char_length(wallet_address) between 32 and 44),
  constraint user_alerts_token_address_length check (char_length(token_address) between 32 and 44)
);

create index if not exists user_alerts_wallet_created_at_idx
  on public.user_alerts (wallet_address, created_at desc);
create index if not exists user_alerts_active_token_idx
  on public.user_alerts (active, token_address) where active;

alter table public.user_alerts enable row level security;
revoke all on table public.user_alerts from public, anon, authenticated;
grant select, insert, update, delete on table public.user_alerts to service_role;
drop policy if exists user_alerts_service_role on public.user_alerts;
create policy user_alerts_service_role on public.user_alerts
  for all to service_role using (true) with check (true);

create table if not exists public.user_alert_deliveries (
  id bigint generated always as identity primary key,
  alert_id uuid not null references public.user_alerts(id) on delete cascade,
  channel text not null,
  observed_value numeric not null,
  status text not null check (status in ('sent', 'failed')),
  detail text,
  created_at timestamptz not null default now()
);

create index if not exists user_alert_deliveries_alert_created_at_idx
  on public.user_alert_deliveries (alert_id, created_at desc);

alter table public.user_alert_deliveries enable row level security;
revoke all on table public.user_alert_deliveries from public, anon, authenticated;
grant select, insert on table public.user_alert_deliveries to service_role;
drop policy if exists user_alert_deliveries_service_role on public.user_alert_deliveries;
create policy user_alert_deliveries_service_role on public.user_alert_deliveries
  for all to service_role using (true) with check (true);

-- Preserve existing alert rows when upgrading from the original table.
do $$
begin
  if to_regclass('public.wallet_alerts') is not null then
    insert into public.user_alerts (id, wallet_address, token_address, condition_type, target_value, channels, destination_ciphertext, active, last_observed_value, last_triggered_at, created_at, updated_at)
    select id, wallet_address, token_address, condition_type, target_value, channels, destination_ciphertext, active, last_observed_value, last_triggered_at, created_at, updated_at
    from public.wallet_alerts
    on conflict (id) do nothing;
  end if;
end $$;

create table if not exists public.token_risk_snapshots (
  token_address text primary key,
  snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object'),
  observed_at timestamptz not null default now(),
  constraint token_risk_snapshots_token_address_length check (char_length(token_address) between 32 and 44)
);

create index if not exists token_risk_snapshots_observed_at_idx
  on public.token_risk_snapshots (observed_at desc);

alter table public.token_risk_snapshots enable row level security;
revoke all on table public.token_risk_snapshots from public, anon, authenticated;
grant select, insert, update on table public.token_risk_snapshots to service_role;
drop policy if exists token_risk_snapshots_service_role on public.token_risk_snapshots;
create policy token_risk_snapshots_service_role on public.token_risk_snapshots
  for all to service_role using (true) with check (true);

