-- The admin dashboard counts the network that is on: its rooms, stakes, payouts
-- and fees. Rooms from the other network keep their rows and still open by id.
-- People, visits and system health cover everything, as before.

create or replace view public.money_entries with (security_invoker = true) as
  select e.* from public.entries e
  join public.rooms r on r.id = e.room_id
  where r.chain_id = public.active_chain_id();
revoke all on public.money_entries from anon, authenticated;
grant select on public.money_entries to service_role;

do $$
declare
  fn text;
  def text;
  before text;
begin
  foreach fn in array array['admin_overview', 'admin_daily', 'admin_funnel', 'admin_matches', 'admin_rooms', 'admin_users', 'admin_acquisition', 'admin_referrals'] loop
    select pg_get_functiondef(p.oid) into strict def from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = fn;
    before := def;

    -- These two hand the whole room row to admin_room_state(), which needs the table itself.
    if fn = 'admin_overview' then
      def := replace(def, 'from rooms r left join matches m on m.id::text = r.match_id',
        'from public.rooms r left join matches m on m.id::text = r.match_id where r.chain_id = public.active_chain_id()');
    elsif fn = 'admin_rooms' then
      def := replace(def, 'from rooms r left join matches m on m.id::text = r.match_id left join profiles p on p.id = r.creator_id',
        'from public.rooms r left join matches m on m.id::text = r.match_id left join profiles p on p.id = r.creator_id
    where r.chain_id = public.active_chain_id() or r.id::text = p_search');
    end if;

    if fn = 'admin_daily' then
      def := replace(def, 'where ev.type = ''PAYOUT_SENT'' and', 'where ev.type = ''PAYOUT_SENT'' and exists (select 1 from money_rooms mr where mr.id = ev.room_id) and');
      if def not like '%money_rooms mr%' then raise exception 'admin_daily payouts not changed'; end if;
    end if;

    def := regexp_replace(def, '\m(from|join)\s+entries\M', '\1 public.money_entries', 'g');
    def := regexp_replace(def, '\m(from|join)\s+rooms\M', '\1 public.money_rooms', 'g');
    def := regexp_replace(def, '\m(from|join)\s+room_fees\M', '\1 public.money_room_fees', 'g');

    if def = before then raise exception '% not changed', fn; end if;
    if fn in ('admin_overview', 'admin_rooms') and def not like '%r.chain_id = public.active_chain_id()%' then raise exception '% rooms not changed', fn; end if;
    execute def;
  end loop;
end $$;
