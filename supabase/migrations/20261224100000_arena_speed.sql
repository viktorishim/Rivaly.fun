-- The Arena opened slowly: each visit read every stored match record (over
-- 170,000, and growing with each match) to find the goals, and checked every
-- match by hand for each stake it listed. Nothing here changes what the Arena
-- shows or in which order, only how the database finds it.

-- The moments the Arena shows, by when they happened.
create index if not exists match_events_moment_time_idx
  on public.match_events ((coalesce(occurred_at, created_at)), match_id)
  where action in ('goal', 'game_finalised', 'touchdown', 'field_goal');

-- One match's moments, with the records later withdrawn.
create index if not exists match_events_moment_match_idx
  on public.match_events (match_id, action)
  where action in ('goal', 'game_finalised', 'touchdown', 'field_goal', 'action_discarded');

-- Rooms keep their match's id as text.
create index if not exists matches_id_text_idx on public.matches ((id::text));

create or replace function public.arena_moments(p_match uuid default null, p_since timestamptz default null)
returns table (id uuid, match_id uuid, action text, minute int, at timestamptz, payload jsonb)
language sql
stable
security definer
set search_path = public
as $$
  -- A whole match or none of it: the score before each goal comes from the goals before it.
  with wanted as materialized (
    select distinct x.match_id from match_events x
    where x.action in ('goal', 'game_finalised', 'touchdown', 'field_goal')
      and coalesce(x.occurred_at, x.created_at) > coalesce(p_since, '-infinity'::timestamptz)
      and (p_match is null or x.match_id = p_match)
  ),
  ev as materialized (
    select me.*
    from wanted w
    cross join lateral (
      select * from match_events e
      where e.match_id = w.match_id
        and e.action in ('goal', 'game_finalised', 'touchdown', 'field_goal', 'action_discarded')
    ) me
  ),
  discarded as materialized (
    select distinct d.match_id, d.payload->>'_eid' as eid
    from ev d where d.action = 'action_discarded' and d.payload->>'_eid' is not null
  ),
  raw as materialized (
    select me.*, coalesce(me.payload->>'_eid', me.id::text) as eid
    from ev me
    left join discarded d on d.match_id = me.match_id and d.eid = me.payload->>'_eid'
    where me.action <> 'action_discarded' and d.match_id is null
  ),
  grouped as (
    select r.match_id, r.action, r.eid,
      (array_agg(r.id order by r.provider_seq))[1] as id,
      min(coalesce(r.occurred_at, r.created_at)) as at,
      (array_agg(r.minute order by r.provider_seq desc) filter (where r.minute is not null))[1] as minute,
      (array_agg(r.payload->'_home' order by r.provider_seq desc) filter (where r.payload ? '_home'))[1] as home,
      (array_agg(r.payload->'_away' order by r.provider_seq desc) filter (where r.payload ? '_away'))[1] as away,
      (array_agg(r.payload->'_side' order by r.provider_seq desc) filter (where r.payload ? '_side'))[1] as side,
      (array_agg(r.payload->'PlayerId' order by r.provider_seq desc) filter (where r.payload ? 'PlayerId'))[1] as player,
      (array_agg(r.payload->>'Outcome' order by r.provider_seq desc) filter (where r.payload ? 'Outcome'))[1] as outcome,
      (array_agg(coalesce(r.payload->'Type', r.payload->'GoalType') order by r.provider_seq desc)
        filter (where r.payload ? 'Type' or r.payload ? 'GoalType'))[1] as kind
    from raw r
    group by r.match_id, r.action, r.eid
  ),
  -- A second, scoreless record of the same goal (it often carries the scorer): the nearest one within 3 minutes.
  twins as (
    select distinct on (g.match_id, g.action, g.eid) g.match_id, g.action, g.eid, t.player, t.kind
    from grouped g
    join grouped t on t.match_id = g.match_id and t.action = g.action
    where g.home is not null and t.home is null and t.eid <> g.eid
      and abs(extract(epoch from t.at - g.at)) < 180
    order by g.match_id, g.action, g.eid, abs(extract(epoch from t.at - g.at))
  ),
  kept as (
    select g.*, twin.player as twin_player, twin.kind as twin_kind
    from grouped g
    left join twins twin on twin.match_id = g.match_id and twin.action = g.action and twin.eid = g.eid
    where g.home is not null
      and (g.action <> 'field_goal' or coalesce(g.outcome, 'successful') = 'successful')
  ),
  scored as (
    select k.id,
      lag(k.home) over w as prev_home,
      lag(k.away) over w as prev_away
    from kept k
    where k.home is not null and k.action in ('goal', 'touchdown', 'field_goal')
    window w as (partition by k.match_id order by k.at)
  )
  select k.id, k.match_id, k.action, k.minute, k.at,
    jsonb_strip_nulls(jsonb_build_object(
      'home', k.home, 'away', k.away, 'side', k.side, 'outcome', k.outcome,
      'playerId', coalesce(k.player, k.twin_player),
      'type', coalesce(k.kind, k.twin_kind),
      'prevHome', case when s.id is not null then coalesce(s.prev_home, '0'::jsonb) end,
      'prevAway', case when s.id is not null then coalesce(s.prev_away, '0'::jsonb) end))
  from kept k
  left join scored s on s.id = k.id;
$$;

revoke execute on function public.arena_moments(uuid, timestamptz) from public, anon, authenticated;

-- The feed built every match's details, for every match, before picking the
-- few it needed. Now it works out only the ones it shows.
do $$
declare
  f regprocedure;
  src text;
begin
  for f in select p.oid::regprocedure from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'arena_items' loop
    src := pg_get_functiondef(f);
    if src ~ 'match_json as not materialized \(' then continue; end if;
    if src !~ 'match_json as \(' then raise exception 'arena_items has changed: match_json not found'; end if;
    execute replace(src, 'match_json as (', 'match_json as not materialized (');
  end loop;
end $$;
