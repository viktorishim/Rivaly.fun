-- Moving sign-in to a new Dynamic environment. Ids and embedded wallets belong
-- to the environment they were made in, so the old ones stop working there.
--
-- 1. retire_sign_ins() sets every account's old id and wallet aside, in one
--    step, and signs everyone out. From then on no old address is shown, so
--    nothing can be sent to a wallet its owner can no longer open.
-- 2. claim_retired_sign_in() gives a person their own account back the next
--    time they sign in, once, on an email or wallet Dynamic has verified.
--
-- Applying this migration changes nothing by itself: until retire_sign_ins()
-- is run there is nothing to claim. Service role only.

create table if not exists public.retired_sign_ins (
  profile_id uuid primary key references public.profiles(id) on delete cascade,
  dynamic_user_id text not null,
  dynamic_wallet_address text,
  evm_wallet_address text,
  retired_at timestamptz not null default now(),
  claimed_at timestamptz,
  claimed_by text
);
alter table public.retired_sign_ins enable row level security;
revoke all on public.retired_sign_ins from public, anon, authenticated;
grant select, insert, update on public.retired_sign_ins to service_role;

create or replace function public.retire_sign_ins()
returns integer
language plpgsql security definer set search_path = ''
as $$
declare n integer;
begin
  -- Once only: a second run would retire people who have already moved.
  lock table public.retired_sign_ins in exclusive mode;
  if exists (select 1 from public.retired_sign_ins) then raise exception 'already_retired'; end if;

  insert into public.retired_sign_ins (profile_id, dynamic_user_id, dynamic_wallet_address, evm_wallet_address)
  select id, dynamic_user_id, dynamic_wallet_address, evm_wallet_address
    from public.profiles where dynamic_user_id is not null;
  get diagnostics n = row_count;

  update public.profiles p
     set dynamic_user_id = null, dynamic_wallet_address = null, evm_wallet_address = null
    from public.retired_sign_ins r where r.profile_id = p.id;
  delete from auth.sessions s using public.retired_sign_ins r where s.user_id = r.profile_id;
  return n;
end $$;

create or replace function public.claim_retired_sign_in(p_dynamic_user_id text, p_emails text[], p_wallets text[])
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare v_profile uuid; v_matches integer;
begin
  if coalesce(p_dynamic_user_id, '') = '' then return null; end if;

  -- The email they signed up with comes first. auth.users holds one account per email.
  select r.profile_id into v_profile
    from public.retired_sign_ins r join auth.users u on u.id = r.profile_id
   where r.claimed_at is null
     and lower(u.email) in (select lower(e) from unnest(p_emails) e)
   order by array_position(p_emails, lower(u.email)) nulls last
   limit 1
   for update of r;

  -- Otherwise the outside wallet they signed in with. Two accounts on one
  -- wallet can't be told apart, so neither is given.
  if v_profile is null then
    select count(*) into v_matches from public.retired_sign_ins r
     where r.claimed_at is null and r.dynamic_wallet_address = any(p_wallets);
    if v_matches <> 1 then return null; end if;
    select r.profile_id into v_profile from public.retired_sign_ins r
     where r.claimed_at is null and r.dynamic_wallet_address = any(p_wallets)
     for update;
    if v_profile is null then return null; end if;
  end if;

  update public.profiles set dynamic_user_id = p_dynamic_user_id
   where id = v_profile and dynamic_user_id is null;
  if not found then return null; end if;
  update public.retired_sign_ins set claimed_at = now(), claimed_by = p_dynamic_user_id where profile_id = v_profile;
  return v_profile;
end $$;

revoke all on function public.retire_sign_ins() from public, anon, authenticated;
revoke all on function public.claim_retired_sign_in(text, text[], text[]) from public, anon, authenticated;
grant execute on function public.retire_sign_ins() to service_role;
grant execute on function public.claim_retired_sign_in(text, text[], text[]) to service_role;
