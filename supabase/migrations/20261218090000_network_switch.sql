-- Testnet ↔ mainnet switch (src/lib/chain/network.ts). Additive: everything
-- that exists today is testnet, and nothing changes until an owner switches.

alter table public.platform_settings
  add column if not exists network text not null default 'testnet'
  check (network in ('testnet', 'mainnet'));

-- Which chain each room and wallet movement belongs to (Elysium testnet 99801,
-- mainnet 99901). Set on insert from the active network, never by the app.
alter table public.rooms add column if not exists chain_id integer not null default 99801;
alter table public.wallet_transactions add column if not exists chain_id integer not null default 99801;

create or replace function public.active_chain_id() returns integer
language sql stable security definer set search_path = public as $$
  select case when (select network from platform_settings where id) = 'mainnet' then 99901 else 99801 end;
$$;
revoke all on function public.active_chain_id() from public;
grant execute on function public.active_chain_id() to authenticated, anon, service_role;

create or replace function public.set_chain_id() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.chain_id := public.active_chain_id();
  return new;
end;
$$;

drop trigger if exists rooms_set_chain on public.rooms;
create trigger rooms_set_chain before insert on public.rooms for each row execute function public.set_chain_id();
drop trigger if exists wallet_transactions_set_chain on public.wallet_transactions;
create trigger wallet_transactions_set_chain before insert on public.wallet_transactions for each row execute function public.set_chain_id();

create index if not exists rooms_chain_id_idx on public.rooms (chain_id);

-- The money pause: stakes, sends, withdrawals, claims, faucet and grants stop;
-- payouts of rooms already open keep going.
insert into public.feature_flags (key, enabled, description)
values ('money_paused', false, 'Stops stakes, sends, withdrawals, claims, faucet and grants (payouts continue)')
on conflict (key) do nothing;

-- Stakes can't be made by the database while money is paused either.
create or replace function public.money_paused() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select enabled from feature_flags where key = 'money_paused'), false);
$$;

-- One person's open stakes across every room, capped so there's always
-- space for others under the contract's total cap. Null = no limit (testnet).
alter table public.platform_settings add column if not exists max_open_cents_per_user bigint;

create or replace function public.open_stake_cents(p_user uuid) returns bigint
language sql stable security definer set search_path = public as $$
  select coalesce(sum(e.amount_cents), 0)::bigint
  from entries e join rooms r on r.id = e.room_id
  where e.user_id = p_user and r.status in ('open', 'live') and r.chain_id = public.active_chain_id();
$$;
revoke all on function public.open_stake_cents(uuid) from public, anon, authenticated;
grant execute on function public.open_stake_cents(uuid) to service_role;
