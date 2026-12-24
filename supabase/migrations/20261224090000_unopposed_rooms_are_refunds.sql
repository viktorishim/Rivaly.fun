-- A room with money on only one side has no winner: everyone got their stake
-- back. Rooms that settled that way used to be recorded as wins, which lifted
-- records, form and the leaderboard. Mark them as the refunds they were, the
-- same as rooms settled from now on. No amounts change.

-- These rooms settled long ago: don't log them as settled today.
alter table rooms disable trigger rooms_events;

with unopposed as (
  select r.id
  from rooms r
  join entries e on e.room_id = r.id
  where r.status = 'settled'
  group by r.id
  having count(distinct e.side) = 1
     and bool_and(e.payout_cents is not distinct from e.amount_cents)
), marked as (
  update entries e
  set is_winner = null
  from unopposed u
  where e.room_id = u.id and e.is_winner is not null
)
update rooms r
set status = 'refunded'
from unopposed u
where r.id = u.id;

alter table rooms enable trigger rooms_events;
