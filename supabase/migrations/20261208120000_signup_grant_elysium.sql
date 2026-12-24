-- Sign-up grant on Elysium. Accounts the Elysium switch
-- covers get their grant in Test USDC on Elysium, to their Elysium wallet,
-- from the Elysium welcome wallet (ELYSIUM_WELCOME_KEY). Every other rule is
-- unchanged: once per account, once per wallet, new accounts only, daily cap
-- (shared by both chains), admin switch, restricted accounts excluded.
--
-- start_signup_grant gains p_chain (default 'solana'), so a caller that
-- doesn't pass it behaves exactly as before. The chain is the app's decision
-- (lib/grants/signup.ts asks the Elysium switch); this only picks the wallet.

alter table public.signup_grants add column if not exists chain text not null default 'solana'
  check (chain in ('solana', 'elysium'));

drop function if exists public.start_signup_grant(uuid);

create or replace function public.start_signup_grant(p_user uuid, p_chain text default 'solana')
returns table(wallet text, cents bigint)
language plpgsql security definer set search_path = public as $$
declare
  s platform_settings%rowtype;
  p profiles%rowtype;
  g signup_grants%rowtype;
  had boolean;
  today bigint;
  w text;
begin
  if p_chain not in ('solana', 'elysium') then raise exception 'bad_chain'; end if;
  -- One lock for everyone: the daily cap must hold under concurrent signups.
  perform pg_advisory_xact_lock(hashtext('signup_grant'));
  select * into s from platform_settings where id;
  if not coalesce(s.signup_grant_enabled, false) or coalesce(s.signup_grant_cents, 0) <= 0 then raise exception 'grant_off'; end if;
  select * into p from profiles where id = p_user;
  if not found then raise exception 'no_profile'; end if;
  w := case when p_chain = 'elysium' then p.evm_wallet_address else p.dynamic_wallet_address end;
  if w is null then raise exception 'no_wallet'; end if;
  if p.created_at < s.signup_grant_since then raise exception 'before_grant'; end if;
  if p.banned_at is not null or (p.suspended_until is not null and p.suspended_until > now()) then raise exception 'restricted'; end if;

  select * into g from signup_grants where user_id = p_user;
  had := found; -- captured now: FOUND is overwritten by every later statement
  if had and g.status <> 'failed' then raise exception 'already_granted'; end if;
  if had and g.attempts >= 3 then raise exception 'too_many_attempts'; end if;
  -- Solana addresses are case-sensitive; Elysium (0x) ones aren't.
  if exists (select 1 from signup_grants x where x.user_id <> p_user
             and (x.wallet = w or (p_chain = 'elysium' and lower(x.wallet) = lower(w)))) then
    raise exception 'wallet_already_granted';
  end if;

  select coalesce(sum(x.cents), 0) into today from signup_grants x
  where x.status <> 'failed' and x.created_at >= date_trunc('day', now());
  if today + s.signup_grant_cents > s.signup_grant_daily_cap_cents then raise exception 'daily_cap'; end if;

  if had then
    update signup_grants set status = 'pending', wallet = w, chain = p_chain, cents = s.signup_grant_cents,
      tx_signature = null, valid_until_height = null, error = null, created_at = now(), updated_at = now()
    where user_id = p_user;
  else
    insert into signup_grants (user_id, wallet, cents, chain) values (p_user, w, s.signup_grant_cents, p_chain);
  end if;
  return query select w, s.signup_grant_cents::bigint;
end;
$$;
revoke execute on function public.start_signup_grant(uuid, text) from public, anon, authenticated;
