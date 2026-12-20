-- Money starts at zero on mainnet: accounts, usernames,
-- followers and posts carry over; test rooms, profit, leaderboards and host
-- earnings stop counting. Every stats and money function reads rooms and fees
-- through two views that only show the active network's rows. On testnet the
-- views show everything that exists today, so nothing changes until the switch.

create or replace view public.money_rooms with (security_invoker = true) as
  select * from public.rooms where chain_id = public.active_chain_id();

create or replace view public.money_room_fees with (security_invoker = true) as
  select f.* from public.room_fees f
  join public.rooms r on r.id = f.room_id
  where r.chain_id = public.active_chain_id();

grant select on public.money_rooms, public.money_room_fees to authenticated, anon, service_role;

-- Admin dashboards and Rivaly Data keep reading every network (they're ours,
-- and test history is still worth seeing there).
-- Repoint the functions: "from/join rooms" → money_rooms, "from/join room_fees" → money_room_fees.
-- Writes (insert/update) aren't touched. Each function is checked to have changed.
do $$
declare
  fn text;
  def text;
  new_def text;
  fns text[] := array[
    'top_earners', 'top_payouts', 'top_streaks', 'arena_results', 'arena_items', 'head_to_head',
    'host_stats', 'my_host_balance', 'start_host_claim', 'start_rivaly_withdrawal'
  ];
begin
  foreach fn in array fns loop
    select pg_get_functiondef(p.oid) into def
      from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = fn;
    if def is null then
      raise exception 'function % not found', fn;
    end if;
    new_def := regexp_replace(def, '\m(from|join)(\s+)(public\.)?rooms\M', '\1\2public.money_rooms', 'gi');
    new_def := regexp_replace(new_def, '\m(from|join)(\s+)(public\.)?room_fees\M', '\1\2public.money_room_fees', 'gi');
    -- A view has no primary key to group by, so the feed's busy rooms name the match too.
    new_def := replace(new_def, 'group by r.id, rj.j', 'group by r.id, r.match_id, rj.j');
    if new_def = def then
      raise exception 'function % reads no rooms or fees: check the list', fn;
    end if;
    execute new_def;
  end loop;
end $$;

-- Notifications about a room or the welcome grant belong to the network they
-- happened on, so "You won $3" from a test room never shows beside real money.
-- Follows and replies carry over.
alter table public.notifications add column if not exists chain_id integer not null default 99801;
drop trigger if exists notifications_set_chain on public.notifications;
create trigger notifications_set_chain before insert on public.notifications for each row execute function public.set_chain_id();

drop policy if exists notifications_select_own on public.notifications;
create policy notifications_select_own on public.notifications for select using (
  user_id = (select auth.uid())
  and ((room_id is null and kind <> 'welcome_grant') or chain_id = (select public.active_chain_id()))
);
