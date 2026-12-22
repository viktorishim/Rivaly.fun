-- A match the score provider calls postponed or cancelled is voided (and its
-- rooms refunded) only once the provider has said so twice, a few minutes
-- apart. The first sighting is kept here between checks.
alter table public.matches
  add column if not exists void_seen_at timestamptz,
  add column if not exists void_seen_status text check (void_seen_status in ('postponed', 'cancelled'));
