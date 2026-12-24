-- Testers' feedback, one link for everyone (replacing the
-- private links of 20261213130000). Anyone signed in can answer once at
-- rivaly.fun/feedback and gives their Telegram username; only usernames in the
-- testers' Telegram group get a reward, which is checked by hand.
-- Admin → Tester feedback shows whether each username is on the testers list
-- and whether two accounts gave the same one.
--
-- tester_invites, tester_answers, make_tester_invites and admin_tester_feedback
-- from the earlier migration are left empty and unused (no links were sent).

create table if not exists public.tester_responses (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null unique references public.profiles(id) on delete cascade,
  telegram text not null check (telegram ~ '^[a-z][a-z0-9_]{4,31}$'),
  wallet text,
  answers jsonb not null,
  created_at timestamptz not null default now()
);
create index if not exists tester_responses_telegram on public.tester_responses (telegram);

alter table public.tester_responses enable row level security;
revoke all on public.tester_responses from public, anon, authenticated;
grant all on public.tester_responses to service_role;

create or replace function public.admin_tester_responses()
returns table(
  telegram text, on_list boolean, same_name int,
  answered_at timestamptz, profile_id uuid, username text, display_name text, wallet text, answers jsonb,
  rooms_made int, rooms_joined int, sides_picked int, referred_signups int, last_seen timestamptz
)
language sql stable security definer set search_path = public as $$
  select f.telegram,
    exists (select 1 from testers t where t.telegram = f.telegram),
    (select count(*)::int from tester_responses g where g.telegram = f.telegram),
    f.created_at, p.id, p.username, p.display_name, coalesce(f.wallet, p.evm_wallet_address), f.answers,
    (select count(*)::int from rooms r where r.creator_id = p.id),
    (select count(distinct e.room_id)::int from entries e join rooms r on r.id = e.room_id where e.user_id = p.id and r.creator_id <> p.id),
    (select count(*)::int from entries e where e.user_id = p.id),
    (select count(*)::int from profiles q where q.acquisition->>'medium' = 'referral' and lower(q.acquisition->>'source') = lower(p.username)),
    (select max(a.at) from analytics_events a where a.user_id = p.id)
  from tester_responses f
  join profiles p on p.id = f.profile_id
  order by f.created_at desc;
$$;
revoke execute on function public.admin_tester_responses() from public, anon, authenticated;
grant execute on function public.admin_tester_responses() to service_role;
