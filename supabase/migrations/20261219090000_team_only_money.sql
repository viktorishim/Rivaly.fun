-- Mainnet opens to a chosen group first (src/lib/chain/team.ts). While
-- money_team_only is on, only accounts in money_team can stake on mainnet.
-- Withdrawals and claims stay open to everyone. No effect on testnet.

create table if not exists public.money_team (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  added_by uuid references public.profiles(id) on delete set null,
  added_at timestamptz not null default now()
);
alter table public.money_team enable row level security;
revoke all on public.money_team from public, anon, authenticated;
grant select, insert, update, delete on public.money_team to service_role;

insert into public.feature_flags (key, enabled, description)
values ('money_team_only', true, 'On mainnet, only the chosen group can stake')
on conflict (key) do nothing;
