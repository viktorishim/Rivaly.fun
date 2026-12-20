-- Access codes for the private beta (src/lib/beta). While money_team_only is
-- on, an account needs to be in money_team to stake on mainnet; a code puts
-- the account that enters it there. One code, one account, once.
--
-- Codes are made in Admin and only the server can read them. A code moves no
-- money: it only lets its account stake.

create table if not exists public.beta_codes (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code ~ '^RIVALY-[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$'),
  note text check (length(note) <= 80),
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  cancelled_at timestamptz,
  -- used_at decides whether it's used: the account behind used_by can be deleted.
  used_at timestamptz,
  used_by uuid references public.profiles(id) on delete set null
);
create index if not exists beta_codes_used_by_idx on public.beta_codes (used_by);
create index if not exists beta_codes_created_by_idx on public.beta_codes (created_by);
alter table public.beta_codes enable row level security;
revoke all on public.beta_codes from public, anon, authenticated;
grant select, insert, update, delete on public.beta_codes to service_role;

-- Codes that didn't work, so an account can't sit and guess.
create table if not exists public.beta_code_tries (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  tried_at timestamptz not null default now()
);
create index if not exists beta_code_tries_user_idx on public.beta_code_tries (user_id, tried_at);
alter table public.beta_code_tries enable row level security;
revoke all on public.beta_code_tries from public, anon, authenticated;
grant select, insert, delete on public.beta_code_tries to service_role;

-- 'in' (the code worked), 'already' (this account is in, the code is left
-- unused), 'slow' (10 misses in an hour), or why it didn't work: 'unknown',
-- 'used', 'cancelled', 'expired'.
create or replace function public.redeem_beta_code(p_user uuid, p_code text)
returns text
language plpgsql security definer set search_path = public as $$
declare r beta_codes; v_why text;
begin
  if p_user is null or coalesce(p_code, '') = '' then raise exception 'bad_request'; end if;
  -- One try at a time per account: two taps can't use up two codes.
  perform pg_advisory_xact_lock(hashtextextended('beta:' || p_user::text, 0));
  if exists (select 1 from money_team where user_id = p_user) then return 'already'; end if;

  delete from beta_code_tries where user_id = p_user and tried_at < clock_timestamp() - interval '1 hour';
  if (select count(*) from beta_code_tries where user_id = p_user) >= 10 then return 'slow'; end if;

  -- The row lock settles two accounts entering the same code at once.
  select * into r from beta_codes where code = p_code for update;
  v_why := case
    when not found then 'unknown'
    when r.used_at is not null then 'used'
    when r.cancelled_at is not null then 'cancelled'
    when r.expires_at <= clock_timestamp() then 'expired'
  end;
  if v_why is not null then
    insert into beta_code_tries (user_id) values (p_user);
    return v_why;
  end if;

  update beta_codes set used_at = clock_timestamp(), used_by = p_user where id = r.id;
  insert into money_team (user_id, added_by) values (p_user, r.created_by) on conflict (user_id) do nothing;
  return 'in';
end;
$$;
revoke all on function public.redeem_beta_code(uuid, text) from public, anon, authenticated;
grant execute on function public.redeem_beta_code(uuid, text) to service_role;
