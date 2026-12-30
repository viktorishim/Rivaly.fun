-- Free stakes: a gift that can only be staked in a founders room, before it ends.
-- The money stays in the gift wallet until the person stakes it. Then it is
-- sent to their wallet and goes into the room with the rest of their stake.
--
--   ready     theirs to use until expires_at
--   using     a signed stake has claimed it; the transfer is on its way
--   funded    the transfer landed; the stake is being placed
--   used      it is in a room
--   returned  the transfer landed but the stake didn't: it is in their wallet
--
-- Off until the switch below is turned on in Admin → Settings.

insert into public.feature_flags (key, enabled, description) values
  ('stake_gifts', false, 'Shows people their free stake and lets them use it in founders rooms')
on conflict (key) do nothing;

alter table public.rooms add column if not exists founders boolean not null default false;
create index if not exists rooms_founders on public.rooms (created_at desc) where founders;

create table if not exists public.stake_gifts (
  id uuid primary key default gen_random_uuid(),
  campaign text not null check (campaign ~ '^[a-z0-9_]{3,40}$'),
  user_id uuid not null references public.profiles(id) on delete cascade,
  cents bigint not null check (cents between 100 and 1000),
  chain_id integer not null,
  status text not null default 'ready' check (status in ('ready', 'using', 'funded', 'used', 'returned')),
  expires_at timestamptz not null,
  opened_at timestamptz,
  attempts integer not null default 0,
  intent_id uuid,
  room_id uuid references public.rooms(id) on delete set null,
  tx_hash text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- One each, however many times it is sent.
  constraint stake_gifts_one_each unique (campaign, user_id)
);
create index if not exists stake_gifts_user on public.stake_gifts (user_id, created_at desc);
create index if not exists stake_gifts_moving on public.stake_gifts (updated_at) where status in ('using', 'funded');

-- Read and written by the server only.
alter table public.stake_gifts enable row level security;
revoke all on public.stake_gifts from anon, authenticated;
grant select, insert, update, delete on public.stake_gifts to service_role;

alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in (
  'joined', 'big_stake', 'faded', 'kickoff', 'won', 'lost', 'refunded', 'reply', 'mention', 'follow',
  'league_join', 'creator_room', 'host_earned', 'welcome_grant', 'tip', 'stake_gift'));

-- Who a gift to everyone would reach: a wallet, in good standing, not on the team,
-- and not named in p_leave_out.
create or replace function public.gift_people(p_campaign text, p_leave_out text[] default '{}')
returns table(user_id uuid)
language sql stable security definer set search_path = public as $$
  select p.id from profiles p
  where p.evm_wallet_address is not null
    and p.banned_at is null and (p.suspended_until is null or p.suspended_until <= now())
    and not exists (select 1 from admins a where a.user_id = p.id)
    and not (lower(p.username) = any (select lower(x) from unnest(coalesce(p_leave_out, '{}')) x))
    and not exists (select 1 from stake_gifts g where g.campaign = p_campaign and g.user_id = p.id);
$$;
revoke execute on function public.gift_people(text, text[]) from public, anon, authenticated;
grant execute on function public.gift_people(text, text[]) to service_role;

-- Gives the gift to one person (p_only) or to everyone gift_people names, and
-- tells them. p_expect is the number shown before sending: if the list has
-- changed since, nothing is sent. Returns how many were given.
create or replace function public.send_stake_gifts(
  p_campaign text, p_cents bigint, p_days integer, p_chain_id integer,
  p_only uuid default null, p_leave_out text[] default '{}', p_expect integer default null
) returns integer
language plpgsql security definer set search_path = public as $$
declare
  n integer;
  ends timestamptz := now() + make_interval(days => p_days);
begin
  if p_days is null or p_days < 1 or p_days > 14 then raise exception 'bad_days'; end if;
  perform pg_advisory_xact_lock(hashtext('send_stake_gifts'));
  if p_only is null then
    select count(*) into n from gift_people(p_campaign, p_leave_out);
    if n is distinct from p_expect then raise exception 'list_changed'; end if;
    if n > 200 then raise exception 'too_many'; end if;
  elsif not exists (select 1 from profiles where id = p_only and evm_wallet_address is not null) then
    raise exception 'no_wallet';
  end if;
  with made as (
    insert into stake_gifts (campaign, user_id, cents, chain_id, expires_at)
    select p_campaign, w.user_id, p_cents, p_chain_id, ends
    from (select p_only as user_id where p_only is not null
          union all
          select g.user_id from gift_people(p_campaign, p_leave_out) g where p_only is null) w
    on conflict (campaign, user_id) do nothing
    returning user_id, cents, expires_at
  ), told as (
    insert into notifications (user_id, kind, data)
    select user_id, 'stake_gift', jsonb_build_object('amount', cents, 'endsAt', expires_at) from made
    returning 1
  )
  select count(*) into n from told;
  return n;
end;
$$;
revoke execute on function public.send_stake_gifts(text, bigint, integer, integer, uuid, text[], integer) from public, anon, authenticated;
grant execute on function public.send_stake_gifts(text, bigint, integer, integer, uuid, text[], integer) to service_role;
