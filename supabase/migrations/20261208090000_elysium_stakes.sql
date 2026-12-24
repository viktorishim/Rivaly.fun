-- Elysium (EVM) escrow: rooms can be created with their stakes
-- held by RivalyRooms on Elysium. Still switched off (elysium_escrow and
-- elysium_escrow_admins stay false); nothing changes for wallet/program rooms.

-- 1. A user's Elysium wallet. Filled in by the wallet work; one
--    wallet = one account, like dynamic_wallet_address.
alter table public.profiles
  add column if not exists evm_wallet_address text
    check (evm_wallet_address ~ '^0x[0-9a-fA-F]{40}$');
create unique index if not exists profiles_evm_wallet_unique
  on public.profiles (lower(evm_wallet_address)) where evm_wallet_address is not null;

-- 2. create_room_with_stake learns custody 'elysium'. Three new parameters, the
--    terms every stake in the room signs (see rooms_chain_terms):
--      p_chain_host        the host's wallet: must be the creator's evm_wallet_address
--      p_chain_lock_at     stakes close: in the future and never after kick-off
--      p_chain_expires_at  when an unresolved room can be voided (1-21 days after lock)
--    For 'elysium' the fee rates are required (frozen at creation, as for
--    'program'), and the stake reference is the transaction hash.
--    Adding parameters makes a new signature, so the old one is dropped first;
--    the new ones have defaults, so today's callers work unchanged.
drop function if exists public.create_room_with_stake(
  uuid, text, text, text, numeric, jsonb, text, text, text, boolean, bigint, bigint, text, bigint, text, uuid, text, integer, integer
);

create function public.create_room_with_stake(
  p_user uuid, p_match_id text, p_prediction text, p_market_type text, p_market_line numeric,
  p_market_side_definition jsonb, p_settlement_mode text, p_resolution_source text, p_visibility text,
  p_allow_spectators boolean, p_min_stake bigint, p_max_stake bigint, p_side text, p_stake bigint,
  p_stake_tx text, p_room_id uuid default null, p_custody text default 'wallet',
  p_fee_bps integer default null, p_host_fee_bps integer default null,
  p_chain_host text default null, p_chain_lock_at timestamptz default null, p_chain_expires_at timestamptz default null
)
returns table(room_id uuid, invite_code text)
language plpgsql
security definer
set search_path to 'public'
as $function$
#variable_conflict use_column
declare
  v_chars constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_code text;
  v_room uuid;
  v_kickoff timestamptz;
  v_match_status text;
  v_wallet text;
begin
  if p_user is null or p_stake_tx is null then raise exception 'bad_request'; end if;
  if p_side not in ('yes', 'no') then raise exception 'bad_side'; end if;
  if p_custody not in ('wallet', 'program', 'elysium') then raise exception 'bad_request'; end if;
  if p_custody in ('program', 'elysium') and (p_room_id is null or p_fee_bps is null or p_host_fee_bps is null) then
    raise exception 'bad_request';
  end if;
  if p_custody <> 'elysium' and (p_chain_host is not null or p_chain_lock_at is not null or p_chain_expires_at is not null) then
    raise exception 'bad_request';
  end if;
  if p_min_stake < 1 or (p_max_stake is not null and p_max_stake < p_min_stake) then raise exception 'bad_limits'; end if;
  if p_stake < p_min_stake or (p_max_stake is not null and p_stake > p_max_stake) then raise exception 'stake_out_of_range'; end if;

  select kickoff_at, status into v_kickoff, v_match_status from matches where id::text = p_match_id;
  if not found then raise exception 'match_not_found'; end if;
  if v_match_status <> 'scheduled' or v_kickoff <= now() then raise exception 'stakes_closed'; end if;

  if p_custody = 'elysium' then
    if p_stake_tx !~ '^0x[0-9a-fA-F]{64}$' then raise exception 'bad_request'; end if;
    -- On chain, stakes close at lock: it must never be later than kick-off.
    if p_chain_lock_at is null or p_chain_lock_at <= now() or p_chain_lock_at > v_kickoff then
      raise exception 'bad_request';
    end if;
    -- Host fees go to the room creator's own wallet, nobody else's.
    select evm_wallet_address into v_wallet from profiles where id = p_user;
    if v_wallet is null or p_chain_host is null or lower(v_wallet) <> lower(p_chain_host) then
      raise exception 'bad_request';
    end if;
  end if;

  for attempt in 1..8 loop
    v_code := 'RIVAL-' || (
      select string_agg(substr(v_chars, 1 + floor(random() * length(v_chars))::int, 1), '')
      from generate_series(1, 6)
    );
    begin
      insert into rooms (
        id, creator_id, match_id, prediction, entry_amount_cents, min_stake_cents, max_stake_cents,
        visibility, allow_spectators, resolution_source, invite_code,
        market_type, market_line, market_side_definition, settlement_mode, custody,
        chain_host, chain_lock_at, chain_expires_at
      ) values (
        coalesce(p_room_id, gen_random_uuid()), p_user, p_match_id, p_prediction, p_min_stake, p_min_stake, p_max_stake,
        p_visibility, p_visibility = 'public' and p_allow_spectators, p_resolution_source, v_code,
        p_market_type, p_market_line, p_market_side_definition, p_settlement_mode, p_custody,
        p_chain_host, p_chain_lock_at, p_chain_expires_at
      ) returning id into v_room;
      exit;
    exception when unique_violation then
      if attempt = 8 then raise; end if;
    end;
  end loop;

  if p_custody in ('program', 'elysium') then
    update rooms set fee_bps = p_fee_bps, host_fee_bps = p_host_fee_bps where id = v_room;
  end if;

  insert into entries (room_id, user_id, side, amount_cents, stake_tx_signature)
    values (v_room, p_user, p_side, p_stake, p_stake_tx);
  return query select v_room, v_code;
end;
$function$;

-- Server only, as before.
revoke all on function public.create_room_with_stake(
  uuid, text, text, text, numeric, jsonb, text, text, text, boolean, bigint, bigint, text, bigint, text, uuid, text, integer, integer, text, timestamptz, timestamptz
) from public, anon, authenticated;
grant execute on function public.create_room_with_stake(
  uuid, text, text, text, numeric, jsonb, text, text, text, boolean, bigint, bigint, text, bigint, text, uuid, text, integer, integer, text, timestamptz, timestamptz
) to service_role;
