-- Elysium (EVM) escrow: the database side. Additive only and
-- switched off: no room can use it until create_room_with_stake learns the
-- 'elysium' custody and an admin turns a switch on.
-- Contracts: contracts/SPEC.md, addresses in contracts/DEPLOYMENTS.md.

-- 1. A room's custody can be the RivalyRooms contract on Elysium. Like the
--    others, it's chosen once when the room is created and never changes.
alter table public.rooms drop constraint if exists rooms_custody_check;
alter table public.rooms add constraint rooms_custody_check
  check (custody in ('wallet', 'program', 'elysium'));

-- The terms every stake in an Elysium room signs (RivalyRooms.Stake): fixed
-- when the room is created, so every staker signs exactly the same ones (the
-- contract refuses a stake whose terms differ from the first). The room id on
-- chain is derived from rooms.id; the fee rates are rooms.fee_bps/host_fee_bps.
alter table public.rooms
  add column if not exists chain_host text,
  add column if not exists chain_lock_at timestamptz,
  add column if not exists chain_expires_at timestamptz;

alter table public.rooms drop constraint if exists rooms_chain_terms;
alter table public.rooms add constraint rooms_chain_terms check (
  custody <> 'elysium' or (
    chain_host ~ '^0x[0-9a-fA-F]{40}$'
    and chain_lock_at is not null
    and chain_expires_at >= chain_lock_at + interval '1 day'
    and chain_expires_at <= chain_lock_at + interval '21 days'
  )
);

-- 2. Every transaction Rivaly's server sends on Elysium goes through this queue.
--    Vercel runs many functions at once; one key sending from all of them would
--    reuse nonces. Here each key's nonces are handed out one at a time
--    (chain_tx_assign_nonce), a stuck transaction is re-sent with the SAME nonce
--    and higher gas (its old hashes kept in replaced_hashes), and every row is
--    visible in Admin. A row that has a nonce must end confirmed, reverted or
--    cancelled (a no-op at that nonce): never abandoned, or that key stalls.
create table if not exists public.chain_txs (
  id uuid primary key default gen_random_uuid(),
  -- Makes queueing idempotent: the same job (e.g. 'stake:<room>:<user>') is
  -- queued once however many times a request or cron retries.
  idempotency_key text not null unique,
  chain_id integer not null,
  role text not null check (role in ('relayer', 'resolver', 'welcome')),
  kind text not null check (kind ~ '^[a-z][a-z0-9_]{1,40}$'),
  from_address text not null check (from_address ~ '^0x[0-9a-fA-F]{40}$'),
  to_address text not null check (to_address ~ '^0x[0-9a-fA-F]{40}$'),
  data text not null default '0x' check (data ~ '^0x([0-9a-fA-F]{2})*$'),
  value_wei numeric(78, 0) not null default 0 check (value_wei >= 0),
  nonce bigint check (nonce >= 0),
  gas_limit numeric(78, 0),
  max_fee_per_gas numeric(78, 0),
  max_priority_fee_per_gas numeric(78, 0),
  tx_hash text unique check (tx_hash ~ '^0x[0-9a-fA-F]{64}$'),
  replaced_hashes text[] not null default '{}',
  status text not null default 'queued'
    check (status in ('queued', 'sent', 'confirmed', 'reverted', 'cancelled')),
  attempts integer not null default 0,
  last_error text,
  block_number bigint,
  room_id uuid references public.rooms(id) on delete set null,
  user_id uuid references public.profiles(id) on delete set null,
  ref jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  sent_at timestamptz,
  confirmed_at timestamptz,
  -- Sent, confirmed and reverted rows always have a nonce and a hash; a row
  -- cancelled before it was ever sent has neither.
  constraint chain_txs_sent_has_hash check (status in ('queued', 'cancelled') or tx_hash is not null),
  constraint chain_txs_sent_has_nonce check (status in ('queued', 'cancelled') or nonce is not null)
);

-- One nonce per key per chain, ever.
create unique index if not exists chain_txs_sender_nonce
  on public.chain_txs (chain_id, lower(from_address), nonce) where nonce is not null;
create index if not exists chain_txs_open on public.chain_txs (status, created_at)
  where status in ('queued', 'sent');
create index if not exists chain_txs_room on public.chain_txs (room_id) where room_id is not null;
create index if not exists chain_txs_user on public.chain_txs (user_id) where user_id is not null;

-- Server only (service role), like stake_intents: row security on, no policies.
alter table public.chain_txs enable row level security;
revoke all on public.chain_txs from anon, authenticated;

-- Hands a queued transaction the next nonce for its key, one caller at a time
-- (a lock per chain + key). `p_pending_nonce` is the chain's own pending count
-- for the key, so a nonce used outside the queue is never reused. Returns the
-- row's nonce unchanged if it already has one (safe to retry).
create or replace function public.chain_tx_assign_nonce(p_id uuid, p_pending_nonce bigint)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.chain_txs;
  v_next bigint;
begin
  if p_pending_nonce is null or p_pending_nonce < 0 then raise exception 'bad_request'; end if;
  select * into v_row from chain_txs where id = p_id for update;
  if not found then raise exception 'not_found'; end if;
  if v_row.nonce is not null then return v_row.nonce; end if;
  if v_row.status <> 'queued' then raise exception 'not_queued'; end if;

  perform pg_advisory_xact_lock(hashtextextended(v_row.chain_id::text || ':' || lower(v_row.from_address), 0));
  select max(nonce) + 1 into v_next
    from chain_txs
    where chain_id = v_row.chain_id and lower(from_address) = lower(v_row.from_address) and nonce is not null;
  v_next := greatest(coalesce(v_next, 0), p_pending_nonce);

  update chain_txs set nonce = v_next, updated_at = now() where id = p_id;
  return v_next;
end;
$$;

revoke all on function public.chain_tx_assign_nonce(uuid, bigint) from public, anon, authenticated;
grant execute on function public.chain_tx_assign_nonce(uuid, bigint) to service_role;

-- 3. The switches, both off. Separate from the Solana ones (onchain_escrow*),
--    so the two can't be confused; Elysium wins when both would apply.
insert into public.feature_flags (key, enabled, description) values
  ('elysium_escrow_admins', false, 'Test mode: new rooms created by admins hold their stakes in the RivalyRooms contract on Elysium.'),
  ('elysium_escrow', false, 'New rooms (everyone''s) hold their stakes in the RivalyRooms contract on Elysium. Open rooms finish the way they started.')
on conflict (key) do nothing;
