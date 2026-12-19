-- Holding a payout (src/lib/chain/hold.ts) and telling the team when a result
-- is posted (src/lib/telegram/result-alert.ts).

-- The queue also sends for the guardian key, which can only hold or stop things.
alter table public.chain_txs drop constraint if exists chain_txs_role_check;
alter table public.chain_txs add constraint chain_txs_role_check
  check (role in ('relayer', 'resolver', 'welcome', 'guardian'));

-- One result alert per room, however many runs see the result.
create table if not exists public.result_alerts (
  room_id uuid primary key references public.rooms(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.result_alerts enable row level security;
revoke all on public.result_alerts from public, anon, authenticated;
grant select, insert, delete on public.result_alerts to service_role;
