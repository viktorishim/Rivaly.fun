-- Deposits and withdrawals through Relay for admins only, so they can be tried
-- on the live site first. Off until it is turned on in Admin → Settings.

insert into public.feature_flags (key, enabled, description)
values ('relay_admins', false, 'Test mode: only admins can deposit from and withdraw to other networks, through Relay (mainnet only)')
on conflict (key) do nothing;
