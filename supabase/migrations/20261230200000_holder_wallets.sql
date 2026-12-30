-- Showing you hold $RIVALY. The Rivaly wallet is looked at first; someone who
-- keeps their $RIVALY elsewhere signs a free message with that wallet, and it
-- is saved here against their account. Off until a switch below is turned on
-- in Admin → Settings.

insert into public.feature_flags (key, enabled, description) values
  ('holder_check', false, 'Lets people show they hold $RIVALY on the holders page'),
  ('holder_check_admins', false, 'Test mode: only admins see the $RIVALY holder check')
on conflict (key) do nothing;

-- The message someone was asked to sign: one at a time, good for ten minutes, used once.
create table if not exists public.holder_checks (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  address text not null check (address ~ '^0x[0-9a-f]{40}$'),
  nonce text not null,
  message text not null,
  expires_at timestamptz not null
);

-- One outside wallet per account, and one account per wallet.
create table if not exists public.holder_wallets (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  address text not null unique check (address ~ '^0x[0-9a-f]{40}$'),
  linked_at timestamptz not null default now()
);

-- Who chose to wear the coin beside their name. Taken off by the hourly check
-- when they no longer hold enough.
create table if not exists public.holder_badges (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  since timestamptz not null default now(),
  checked_at timestamptz not null default now()
);

-- Read and written by the server only: who owns which wallet is private.
alter table public.holder_checks enable row level security;
alter table public.holder_wallets enable row level security;
alter table public.holder_badges enable row level security;
revoke all on public.holder_checks, public.holder_wallets, public.holder_badges from anon, authenticated;
grant select, insert, update, delete on public.holder_checks, public.holder_wallets, public.holder_badges to service_role;

-- Saves a wallet once the server has checked its signature. The message is used
-- up in the same step, so one signature can never be used twice.
create or replace function public.link_holder_wallet(p_user uuid, p_nonce text) returns text
language plpgsql security definer set search_path = public as $$
declare
  wallet text;
begin
  delete from holder_checks where user_id = p_user and nonce = p_nonce and expires_at > now() returning address into wallet;
  if wallet is null then return 'expired'; end if;
  -- Another account's Rivaly wallet can't be claimed as an outside one.
  if exists (select 1 from profiles where lower(evm_wallet_address) = wallet and id <> p_user) then return 'taken'; end if;
  insert into holder_wallets (user_id, address) values (p_user, wallet)
  on conflict (user_id) do update set address = excluded.address, linked_at = now();
  return 'linked';
exception when unique_violation then
  return 'taken';
end;
$$;
revoke execute on function public.link_holder_wallet(uuid, text) from public, anon, authenticated;
grant execute on function public.link_holder_wallet(uuid, text) to service_role;
