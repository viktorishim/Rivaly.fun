-- Tips: one person sends USDC to another by username. The money goes straight
-- from wallet to wallet through RivalyTips (contracts/src/RivalyTips.sol) and
-- never passes through escrow. Off until a switch below is turned on in
-- Admin → Settings.
--
--   sending  the sender signed it and it is in the queue
--   sent     it is on the chain; the other person is told
--   failed   our transaction didn't deliver it; the server then checks the chain,
--            and marks it sent if someone else had submitted it

insert into public.feature_flags (key, enabled, description) values
  ('tips', false, 'Lets people send USDC to each other by username, with a 2% fee paid by the sender'),
  ('tips_admins', false, 'Test mode: only admins can send tips')
on conflict (key) do nothing;

create table if not exists public.tips (
  id uuid primary key default gen_random_uuid(),
  from_id uuid references public.profiles(id) on delete set null,
  to_id uuid references public.profiles(id) on delete set null,
  from_wallet text not null check (from_wallet ~ '^0x[0-9a-fA-F]{40}$'),
  to_wallet text not null check (to_wallet ~ '^0x[0-9a-fA-F]{40}$'),
  amount_cents bigint not null check (amount_cents > 0),
  fee_cents bigint not null check (fee_cents >= 0),
  note text check (char_length(note) between 1 and 80),
  room_id uuid references public.rooms(id) on delete set null,
  chain_id integer not null,
  -- The queue's name for it (chain_txs.idempotency_key): one signature, one tip.
  queue_key text not null unique,
  status text not null default 'sending' check (status in ('sending', 'sent', 'failed')),
  tx_hash text,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  constraint tips_two_people check (from_id is distinct from to_id or from_id is null)
);
create index if not exists tips_from on public.tips (from_id, created_at desc);
create index if not exists tips_to on public.tips (to_id, created_at desc);
create index if not exists tips_room on public.tips (room_id) where room_id is not null;
create index if not exists tips_tx on public.tips (tx_hash) where tx_hash is not null;

-- Read and written by the server only.
alter table public.tips enable row level security;
revoke all on public.tips from anon, authenticated;
grant select, insert, update, delete on public.tips to service_role;

-- Why this tip can't be sent, or null. $1 to $100 a tip, $200 and 20 tips a day.
create or replace function public.tip_problem(p_from uuid, p_to uuid, p_amount_cents bigint)
returns text
language plpgsql stable security definer set search_path = public as $$
declare
  spent bigint;
  sent integer;
  tries integer;
begin
  if p_from is null or p_to is null or p_from = p_to then return 'bad_person'; end if;
  if p_amount_cents is null or p_amount_cents < 100 then return 'too_small'; end if;
  if p_amount_cents > 10000 then return 'too_big'; end if;
  if not exists (select 1 from profiles where id = p_from and banned_at is null and (suspended_until is null or suspended_until <= now())) then
    return 'sender_restricted';
  end if;
  if not exists (select 1 from profiles where id = p_to and banned_at is null and (suspended_until is null or suspended_until <= now())) then
    return 'cant_receive';
  end if;
  -- Failed ones don't use up the day, but trying costs us gas, so tries are capped too.
  select coalesce(sum(amount_cents) filter (where status <> 'failed'), 0), count(*) filter (where status <> 'failed'), count(*) into spent, sent, tries
    from tips where from_id = p_from and created_at > now() - interval '24 hours';
  if spent + p_amount_cents > 20000 or sent >= 20 or tries >= 40 then return 'daily_limit'; end if;
  return null;
end;
$$;
revoke execute on function public.tip_problem(uuid, uuid, bigint) from public, anon, authenticated;
grant execute on function public.tip_problem(uuid, uuid, bigint) to service_role;

-- Preparing a tip tells the sender's wallet which address to sign for. This caps
-- it at 30 different people a day per account, so nobody can collect everyone's.
create table if not exists public.tip_lookups (
  from_id uuid not null references public.profiles(id) on delete cascade,
  to_id uuid not null references public.profiles(id) on delete cascade,
  at timestamptz not null default now(),
  primary key (from_id, to_id)
);
alter table public.tip_lookups enable row level security;
revoke all on public.tip_lookups from anon, authenticated;
grant select, insert, update, delete on public.tip_lookups to service_role;

create or replace function public.tip_lookup(p_from uuid, p_to uuid) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('tip_lookup:' || p_from::text, 0));
  delete from tip_lookups where from_id = p_from and at <= now() - interval '24 hours';
  if exists (select 1 from tip_lookups where from_id = p_from and to_id = p_to) then return true; end if;
  if (select count(*) from tip_lookups where from_id = p_from) >= 30 then return false; end if;
  insert into tip_lookups (from_id, to_id) values (p_from, p_to);
  return true;
end;
$$;
revoke execute on function public.tip_lookup(uuid, uuid) from public, anon, authenticated;
grant execute on function public.tip_lookup(uuid, uuid) to service_role;

-- Records a signed tip before it is sent. One at a time per sender, so the
-- daily limit holds however many are sent at once. Raises tip_problem's word.
create or replace function public.start_tip(
  p_from uuid, p_to uuid, p_from_wallet text, p_to_wallet text,
  p_amount_cents bigint, p_fee_cents bigint, p_note text, p_room uuid, p_chain_id integer, p_queue_key text
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  problem text;
  made uuid;
  room uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('tip:' || p_from::text, 0));
  problem := tip_problem(p_from, p_to, p_amount_cents);
  if problem is not null then raise exception '%', problem; end if;
  if p_fee_cents is distinct from p_amount_cents * 2 / 100 then raise exception 'bad_fee'; end if;
  -- The wallet it was signed for must still be that person's.
  if not exists (select 1 from profiles where id = p_from and lower(evm_wallet_address) = lower(p_from_wallet))
    or not exists (select 1 from profiles where id = p_to and lower(evm_wallet_address) = lower(p_to_wallet)) then
    raise exception 'wallet_changed';
  end if;
  -- It shows in a room's chat only when both people have a side in that room.
  select r.id into room from rooms r
    where r.id = p_room
      and exists (select 1 from entries e where e.room_id = r.id and e.user_id = p_from)
      and exists (select 1 from entries e where e.room_id = r.id and e.user_id = p_to);
  insert into tips (from_id, to_id, from_wallet, to_wallet, amount_cents, fee_cents, note, room_id, chain_id, queue_key)
  values (p_from, p_to, p_from_wallet, p_to_wallet, p_amount_cents, p_fee_cents, nullif(btrim(p_note), ''), room, p_chain_id, p_queue_key)
  returning id into made;
  return made;
end;
$$;
revoke execute on function public.start_tip(uuid, uuid, text, text, bigint, bigint, text, uuid, integer, text) from public, anon, authenticated;
grant execute on function public.start_tip(uuid, uuid, text, text, bigint, bigint, text, uuid, integer, text) to service_role;

-- The queue finishing a tip finishes its row, whether that happens while the
-- sender waits or minutes later.
create or replace function public.finish_tip() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'confirmed' then
    update tips set status = 'sent', tx_hash = new.tx_hash, sent_at = now() where queue_key = new.idempotency_key and status <> 'sent';
  else
    update tips set status = 'failed' where queue_key = new.idempotency_key and status = 'sending';
  end if;
  return new;
end;
$$;
revoke execute on function public.finish_tip() from public, anon, authenticated;
drop trigger if exists finish_tip on public.chain_txs;
create trigger finish_tip after update of status on public.chain_txs for each row
  when (new.kind = 'tip' and new.status in ('confirmed', 'reverted', 'cancelled') and old.status is distinct from new.status)
  execute function public.finish_tip();

-- The chat line for a tip sent in a room. Only the server can write one, so a
-- tip in the chat is always a tip that happened.
alter table public.messages add column if not exists tip jsonb;
create or replace function public.messages_tip_from_server() returns trigger
language plpgsql set search_path = public as $$
begin
  -- Only the tip itself is protected: hiding a reported line must still work.
  if tg_op = 'UPDATE' then
    if new.tip is not distinct from old.tip then return new; end if;
  elsif new.tip is null then
    return new;
  end if;
  if coalesce(auth.role(), '') in ('anon', 'authenticated') then raise exception 'not_allowed'; end if;
  return new;
end;
$$;
drop trigger if exists messages_tip_from_server on public.messages;
create trigger messages_tip_from_server before insert or update on public.messages for each row execute function public.messages_tip_from_server();

alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in (
  'joined', 'big_stake', 'faded', 'kickoff', 'won', 'lost', 'refunded', 'reply', 'mention', 'follow',
  'league_join', 'creator_room', 'host_earned', 'welcome_grant', 'tip'));

-- A tip that landed: tell the person, log it, and show it in the room.
create or replace function public.on_tip_sent() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  receiver text;
begin
  -- The money has moved: nothing here may undo the record of that.
  begin
    if new.to_id is not null then
      insert into notifications (user_id, kind, actor_id, data)
      values (new.to_id, 'tip', new.from_id, jsonb_strip_nulls(jsonb_build_object('tipId', new.id, 'amount', new.amount_cents, 'body', new.note)));
    end if;
    insert into platform_events (type, user_id, tx_signature, amount_cents, source, status, metadata)
    values ('TIP_SENT', new.from_id, new.tx_hash, new.amount_cents, 'chain', 'ok', jsonb_build_object('tip_id', new.id, 'to', new.to_id, 'fee_cents', new.fee_cents));
  exception when others then
    raise warning 'tip % sent, but not announced: %', new.id, sqlerrm;
  end;
  begin
    select display_name into receiver from profiles where id = new.to_id;
    if new.room_id is not null and new.from_id is not null and receiver is not null then
      insert into messages (room_id, user_id, body, tip)
      values (new.room_id, new.from_id, 'tipped ' || receiver || ' $' || (case when new.amount_cents % 100 = 0 then (new.amount_cents / 100)::text else to_char(new.amount_cents / 100.0, 'FM999990.00') end),
        jsonb_build_object('to', new.to_id, 'name', receiver, 'amount', new.amount_cents));
    end if;
  exception when others then
    raise warning 'tip % sent, but not shown in its room: %', new.id, sqlerrm;
  end;
  return new;
end;
$$;
revoke execute on function public.on_tip_sent() from public, anon, authenticated;
drop trigger if exists on_tip_sent on public.tips;
create trigger on_tip_sent after update of status on public.tips for each row
  when (new.status = 'sent' and old.status is distinct from 'sent') execute function public.on_tip_sent();

-- People worth offering before a name is typed: tipped either way lately, then
-- rivals from recent rooms, with the score between you.
create or replace function public.tip_people(p_user uuid)
returns table (id uuid, username text, display_name text, avatar_url text, wins integer, losses integer)
language sql stable security definer set search_path = public as $$
  with near as (
    select case when t.from_id = p_user then t.to_id else t.from_id end as other, max(t.created_at) as at
      from tips t where p_user in (t.from_id, t.to_id) and t.status = 'sent' group by 1
    union all
    select e2.user_id, max(greatest(e1.created_at, e2.created_at))
      from entries e1 join entries e2 on e2.room_id = e1.room_id and e2.user_id <> p_user
      where e1.user_id = p_user and e1.created_at > now() - interval '60 days' group by 1
  ),
  latest as (select other, max(at) as at from near where other is not null group by other order by max(at) desc limit 6)
  select p.id, p.username, p.display_name, p.avatar_url, coalesce(s.wins, 0)::integer, coalesce(s.losses, 0)::integer
    from latest l
    join profiles p on p.id = l.other and p.banned_at is null and p.evm_wallet_address is not null
    left join lateral (
      select count(*) filter (where e1.is_winner) as wins, count(*) filter (where e2.is_winner) as losses
        from entries e1
        join entries e2 on e2.room_id = e1.room_id and e2.user_id = l.other and e2.side <> e1.side
        join rooms r on r.id = e1.room_id and r.status = 'settled' and r.resolved_outcome in ('yes', 'no') and r.chain_id = active_chain_id()
        where e1.user_id = p_user
    ) s on true
    order by l.at desc;
$$;
revoke execute on function public.tip_people(uuid) from public, anon, authenticated;
grant execute on function public.tip_people(uuid) to service_role;

-- A username someone gives up stays theirs for 30 days, so nobody can take the
-- name and receive money meant for them. They can take it back at any time.
create table if not exists public.held_usernames (
  username text primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  until timestamptz not null
);
create index if not exists held_usernames_user on public.held_usernames (user_id, until);
alter table public.held_usernames enable row level security;
revoke all on public.held_usernames from anon, authenticated;
grant select, insert, update, delete on public.held_usernames to service_role;

create or replace function public.hold_username() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  -- One change at a time for each name, so nobody can take a name in the
  -- instant its owner drops it. Always in the same order, so two never wait on each other.
  perform pg_advisory_xact_lock(hashtextextended('username:' || least(old.username, new.username), 0));
  perform pg_advisory_xact_lock(hashtextextended('username:' || greatest(old.username, new.username), 0));
  if exists (select 1 from held_usernames where username = new.username and user_id <> new.id and until > now()) then
    raise exception 'duplicate username: % was used recently', new.username using errcode = 'unique_violation';
  end if;
  delete from held_usernames where username = new.username;
  if not coalesce(old.username_is_placeholder, false) then
    insert into held_usernames (username, user_id, until) values (old.username, old.id, now() + interval '30 days')
    on conflict (username) do update set user_id = excluded.user_id, until = excluded.until;
    -- Three names at most, so nobody can sit on a list of them.
    delete from held_usernames where username in (
      select username from held_usernames where user_id = old.id order by until desc, (username = old.username) desc offset 3);
  end if;
  return new;
end;
$$;
revoke execute on function public.hold_username() from public, anon, authenticated;
drop trigger if exists hold_username on public.profiles;
create trigger hold_username before update of username on public.profiles for each row
  when (new.username is distinct from old.username) execute function public.hold_username();
