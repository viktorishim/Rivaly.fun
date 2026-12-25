-- How often one account may do the small things: chat, react, follow, join
-- leagues, change its profile. All far above real use, so nobody typing fast
-- in a match notices. Counting lives in one row per account and kind, so
-- undoing and redoing something still counts. Work done by the server itself
-- (no signed-in account) is never limited.

create table if not exists public.action_counts (
  user_id uuid not null references public.profiles (id) on delete cascade,
  kind text not null,
  minute timestamptz not null,
  n integer not null,
  primary key (user_id, kind)
);
alter table public.action_counts enable row level security;
revoke all on public.action_counts from anon, authenticated;

create or replace function public.limit_actions()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  me uuid := auth.uid();
  now_minute timestamptz := date_trunc('minute', now());
  used integer;
begin
  if me is null then return new; end if;
  insert into action_counts as c (user_id, kind, minute, n) values (me, tg_argv[0], now_minute, 1)
  on conflict (user_id, kind) do update
    set n = case when c.minute = excluded.minute then c.n + 1 else 1 end, minute = excluded.minute
  returning n into used;
  if used > tg_argv[1]::integer then raise exception 'too_many_actions'; end if;
  return new;
end;
$$;
revoke all on function public.limit_actions() from public, anon, authenticated;

drop trigger if exists a_limit_actions on public.messages;
create trigger a_limit_actions before insert on public.messages for each row execute function public.limit_actions('message', '40');
drop trigger if exists a_limit_actions on public.message_reactions;
create trigger a_limit_actions before insert on public.message_reactions for each row execute function public.limit_actions('message_reaction', '60');
drop trigger if exists a_limit_actions on public.arena_reactions;
create trigger a_limit_actions before insert on public.arena_reactions for each row execute function public.limit_actions('arena_reaction', '60');
drop trigger if exists a_limit_actions on public.follows;
create trigger a_limit_actions before insert on public.follows for each row execute function public.limit_actions('follow', '60');
drop trigger if exists a_limit_actions on public.league_members;
create trigger a_limit_actions before insert on public.league_members for each row execute function public.limit_actions('league', '20');
-- Only what a person changes themselves: follower and win counts move on their own.
drop trigger if exists a_limit_actions on public.profiles;
create trigger a_limit_actions before update of username, display_name, bio, avatar_url, banner_url, banner_color, ring_color, social_links, show_host_earnings
  on public.profiles for each row execute function public.limit_actions('profile', '30');

-- Visit counting stops for the rest of the minute, or day, once it is far past
-- real use, so it can never fill the database. Older days are untouched.
create table if not exists public.visit_counts (
  day date primary key,
  minute timestamptz not null,
  in_minute integer not null,
  in_day integer not null
);
alter table public.visit_counts enable row level security;
revoke all on public.visit_counts from anon, authenticated;

create or replace function public.limit_visits()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  added integer := (select count(*) from added_rows);
  c visit_counts;
begin
  if added = 0 then return null; end if;
  insert into visit_counts as v (day, minute, in_minute, in_day)
  values ((now() at time zone 'utc')::date, date_trunc('minute', now()), added, added)
  on conflict (day) do update
    set in_minute = case when v.minute = excluded.minute then v.in_minute + added else added end,
        minute = excluded.minute,
        in_day = v.in_day + added
  returning * into c;
  if c.in_minute > 1500 or c.in_day > 40000 then raise exception 'too_many_visits'; end if;
  return null;
end;
$$;
revoke all on function public.limit_visits() from public, anon, authenticated;

drop trigger if exists limit_visits on public.analytics_events;
create trigger limit_visits after insert on public.analytics_events
  referencing new table as added_rows for each statement execute function public.limit_visits();
