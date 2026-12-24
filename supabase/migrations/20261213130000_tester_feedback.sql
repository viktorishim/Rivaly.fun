-- Testers' feedback. Each tester gets a private link
-- (rivaly.fun/feedback/<code>) sent to them by hand on Telegram. The link works
-- once, for that tester only, and they must be signed in, so their Rivaly
-- account and wallet are saved with the answers for sending rewards later.
-- The questions follow The Mom Test: what people did, not what they'd do.
-- Questions live in src/lib/tester-feedback.ts; answers are stored as given.
-- Only the server (service role) reads or writes these tables. (An older, empty
-- tester_feedback table made outside this repo is left alone; answers go in
-- tester_answers.)

create table if not exists public.tester_invites (
  id uuid primary key default gen_random_uuid(),
  telegram text not null unique references public.testers(telegram) on delete cascade,
  code text not null unique default encode(extensions.gen_random_bytes(12), 'hex'),
  created_at timestamptz not null default now()
);

create table if not exists public.tester_answers (
  id uuid primary key default gen_random_uuid(),
  invite_id uuid not null unique references public.tester_invites(id) on delete cascade,
  profile_id uuid not null unique references public.profiles(id) on delete cascade,
  wallet text,
  answers jsonb not null,
  created_at timestamptz not null default now()
);

alter table public.tester_invites enable row level security;
alter table public.tester_answers enable row level security;
revoke all on public.tester_invites, public.tester_answers from public, anon, authenticated;
grant all on public.tester_invites, public.tester_answers to service_role;

-- One private link for every tester who doesn't have one yet (safe to run again).
create or replace function public.make_tester_invites()
returns int language sql security definer set search_path = public, extensions as $$
  with made as (
    insert into tester_invites (telegram)
    select t.telegram from testers t
    where not exists (select 1 from tester_invites i where i.telegram = t.telegram)
    returning 1
  ) select count(*)::int from made;
$$;
revoke execute on function public.make_tester_invites() from public, anon, authenticated;
grant execute on function public.make_tester_invites() to service_role;

-- Admin → Feedback: every tester, their link, and if they've answered, their
-- account, wallet, answers and what they actually did on Rivaly (from the
-- database, not from what they say): rooms made and joined, sides picked,
-- people who signed up through their links, and when they were last seen.
create or replace function public.admin_tester_feedback()
returns table(
  telegram text, code text, joined_at timestamptz,
  answered_at timestamptz, profile_id uuid, username text, display_name text, wallet text, answers jsonb,
  rooms_made int, rooms_joined int, sides_picked int, referred_signups int, last_seen timestamptz
)
language sql stable security definer set search_path = public as $$
  select t.telegram, i.code, t.created_at,
    f.created_at, p.id, p.username, p.display_name, coalesce(f.wallet, p.evm_wallet_address), f.answers,
    (select count(*)::int from rooms r where r.creator_id = p.id),
    (select count(distinct e.room_id)::int from entries e join rooms r on r.id = e.room_id where e.user_id = p.id and r.creator_id <> p.id),
    (select count(*)::int from entries e where e.user_id = p.id),
    (select count(*)::int from profiles q where q.acquisition->>'medium' = 'referral' and lower(q.acquisition->>'source') = lower(p.username)),
    (select max(a.at) from analytics_events a where a.user_id = p.id)
  from testers t
  left join tester_invites i on i.telegram = t.telegram
  left join tester_answers f on f.invite_id = i.id
  left join profiles p on p.id = f.profile_id
  order by f.created_at desc nulls last, t.created_at;
$$;
revoke execute on function public.admin_tester_feedback() from public, anon, authenticated;
grant execute on function public.admin_tester_feedback() to service_role;
