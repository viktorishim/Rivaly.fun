-- Deposits from other networks, carried by Relay (src/lib/relay/). Additive,
-- and off until the switch below is turned on in Admin → Settings.

insert into public.feature_flags (key, enabled, description)
values ('relay_deposits', false, 'Lets people deposit USDC or USDT from Base, Solana and other networks, through Relay (mainnet only)')
on conflict (key) do nothing;

-- One address per person, kind of network and Rivaly wallet: 'evm' covers Base,
-- BNB, Ethereum and the rest with one address, Solana and Tron have their own.
-- `refund_to` is the person's own Tron address, where a payment that fails goes
-- back; on other networks it goes back to the sender by itself. Relay delivers
-- whatever is sent to it to `recipient`. The price columns are what the example
-- amount on the screen last came to.
create table if not exists public.relay_addresses (
  user_id uuid not null references public.profiles(id) on delete cascade,
  route text not null check (route in ('evm', 'solana', 'tron')),
  recipient text not null check (recipient ~ '^0x[0-9a-fA-F]{40}$'),
  refund_to text not null default '' check (case when route = 'tron' then refund_to ~ '^T[1-9A-HJ-NP-Za-km-z]{33}$' else refund_to = '' end),
  deposit_address text not null check (length(deposit_address) between 32 and 64),
  arrive_micros bigint not null check (arrive_micros > 0),
  seconds integer not null default 0 check (seconds >= 0),
  quoted_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  primary key (user_id, route, recipient, refund_to)
);

-- Read and written by the server only.
alter table public.relay_addresses enable row level security;
revoke all on public.relay_addresses from anon, authenticated;
grant select, insert, update, delete on public.relay_addresses to service_role;
