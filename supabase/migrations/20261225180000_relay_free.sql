-- Rivaly can pay Relay's fee on deposits and withdrawals (src/lib/relay/).
-- Additive, and off until a switch below is turned on in Admin → Settings.

insert into public.feature_flags (key, enabled, description)
values
  ('relay_free', false, 'Rivaly pays Relay''s fee on deposits and withdrawals, for everyone (mainnet only)'),
  ('relay_free_admins', false, 'Test mode: Rivaly pays Relay''s fee for admins only (mainnet only)')
on conflict (key) do nothing;

-- A second address for the same person and kind of network, on which Rivaly pays
-- the fee. The first keeps working, and money sent to either is followed.
alter table public.relay_addresses
  add column if not exists free_address text check (length(free_address) between 32 and 64),
  add column if not exists free_arrive_micros bigint check (free_arrive_micros > 0),
  add column if not exists free_quoted_at timestamptz;
