-- Elysium (EVM) escrow: host and Rivaly fees from Elysium
-- rooms in the same ledger as today (room_fees → one balance, one claim,
-- notifications, Admin revenue), each row labelled with where its money is.
-- Solana fees are paid from the Solana escrow; Elysium fees are held by the
-- RivalyRooms contract and paid from it (claimHostFees / collectTreasury).
-- A claim only ever takes rows from one chain, so the same fee can never be
-- paid from both. Existing rows and claims are all Solana.

alter table public.room_fees
  add column if not exists chain text not null default 'solana' check (chain in ('solana', 'elysium'));
alter table public.fee_claims
  add column if not exists chain text not null default 'solana' check (chain in ('solana', 'elysium'));

-- One claim in flight per host, and one Rivaly withdrawal, now per chain
-- (each chain pays its own; the same protection within each).
drop index if exists public.fee_claims_one_open;
create unique index fee_claims_one_open on public.fee_claims (user_id, chain)
  where status in ('pending', 'sent') and kind = 'host';
drop index if exists public.fee_claims_one_open_rivaly;
create unique index fee_claims_one_open_rivaly on public.fee_claims (kind, chain)
  where status in ('pending', 'sent') and kind = 'rivaly';

-- start_host_claim / start_rivaly_withdrawal take the chain (default
-- 'solana', so today's callers are unchanged). One claim in flight per host
-- per chain; the $1 minimum applies to that chain's balance.
drop function if exists public.start_host_claim(uuid, text, bigint);
create function public.start_host_claim(p_user uuid, p_wallet text, p_min_cents bigint default 100, p_chain text default 'solana')
returns table(claim_id uuid, cents bigint)
language plpgsql security definer set search_path = public as $$
declare
  total bigint;
  cid uuid;
begin
  if p_chain not in ('solana', 'elysium') then raise exception 'bad_request'; end if;
  perform pg_advisory_xact_lock(hashtext('host_claim:' || p_user::text));
  if exists (select 1 from fee_claims where user_id = p_user and kind = 'host' and chain = p_chain and status in ('pending', 'sent')) then
    raise exception 'claim_in_progress';
  end if;
  select coalesce(sum(f.cents), 0) into total
  from room_fees f
  left join fee_claims c on c.id = f.claim_id
  where f.recipient_id = p_user and f.kind = 'host' and f.chain = p_chain and (f.claim_id is null or c.status = 'failed');
  if total < p_min_cents then raise exception 'below_minimum'; end if;
  insert into fee_claims (kind, user_id, wallet, cents, chain) values ('host', p_user, p_wallet, total, p_chain) returning id into cid;
  update room_fees f set claim_id = cid
  from (select f2.room_id, f2.kind from room_fees f2 left join fee_claims c on c.id = f2.claim_id
        where f2.recipient_id = p_user and f2.kind = 'host' and f2.chain = p_chain and (f2.claim_id is null or c.status = 'failed')) x
  where f.room_id = x.room_id and f.kind = x.kind;
  return query select cid, total;
end;
$$;
revoke execute on function public.start_host_claim(uuid, text, bigint, text) from public, anon, authenticated;
grant execute on function public.start_host_claim(uuid, text, bigint, text) to service_role;

drop function if exists public.start_rivaly_withdrawal(uuid, text);
create function public.start_rivaly_withdrawal(p_admin uuid, p_wallet text, p_chain text default 'solana')
returns table(claim_id uuid, cents bigint)
language plpgsql security definer set search_path = public as $$
declare
  total bigint;
  cid uuid;
begin
  if p_chain not in ('solana', 'elysium') then raise exception 'bad_request'; end if;
  perform pg_advisory_xact_lock(hashtext('rivaly_withdrawal'));
  if exists (select 1 from fee_claims where kind = 'rivaly' and chain = p_chain and status in ('pending', 'sent')) then
    raise exception 'withdrawal_in_progress';
  end if;
  select coalesce(sum(f.cents), 0) into total
  from room_fees f left join fee_claims c on c.id = f.claim_id
  where f.kind = 'rivaly' and f.chain = p_chain and (f.claim_id is null or c.status = 'failed');
  if total <= 0 then raise exception 'nothing_to_withdraw'; end if;
  insert into fee_claims (kind, user_id, wallet, cents, chain) values ('rivaly', p_admin, p_wallet, total, p_chain) returning id into cid;
  update room_fees f set claim_id = cid
  from (select f2.room_id from room_fees f2 left join fee_claims c on c.id = f2.claim_id
        where f2.kind = 'rivaly' and f2.chain = p_chain and (f2.claim_id is null or c.status = 'failed')) x
  where f.room_id = x.room_id and f.kind = 'rivaly';
  return query select cid, total;
end;
$$;
revoke execute on function public.start_rivaly_withdrawal(uuid, text, text) from public, anon, authenticated;
grant execute on function public.start_rivaly_withdrawal(uuid, text, text) to service_role;
