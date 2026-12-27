-- The 2% fee now comes out of what the sender pays. tips.amount_cents is what the
-- other person gets, and amount_cents + fee_cents is what the sender paid. The
-- smallest tip, the largest tip and the daily limit all count what was paid.

-- p_amount_cents: what the sender pays, fee included.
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
  select coalesce(sum(amount_cents + fee_cents) filter (where status <> 'failed'), 0), count(*) filter (where status <> 'failed'), count(*) into spent, sent, tries
    from tips where from_id = p_from and created_at > now() - interval '24 hours';
  if spent + p_amount_cents > 20000 or sent >= 20 or tries >= 40 then return 'daily_limit'; end if;
  return null;
end;
$$;

-- p_amount_cents: what the other person gets. p_fee_cents: the fee beside it.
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
  problem := tip_problem(p_from, p_to, p_amount_cents + p_fee_cents);
  if problem is not null then raise exception '%', problem; end if;
  if p_fee_cents is distinct from (p_amount_cents + p_fee_cents) * 2 / 100 then raise exception 'bad_fee'; end if;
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
