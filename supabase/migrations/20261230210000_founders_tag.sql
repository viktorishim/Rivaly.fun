-- Room lists read the founders mark too, so a card can show its tag. The view
-- keeps its columns in order and gains the ones rooms has added since.
create or replace view public.money_rooms with (security_invoker = true) as
  select * from public.rooms where chain_id = public.active_chain_id();
