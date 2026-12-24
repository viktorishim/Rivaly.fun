-- Withdrawals to other networks, carried by Relay (src/lib/relay/withdraw.ts).
-- Additive, and off until the switch below is turned on in Admin → Settings.

insert into public.feature_flags (key, enabled, description)
values ('relay_withdrawals', false, 'Lets people withdraw USDC to Base, Solana and other networks, through Relay (mainnet only)')
on conflict (key) do nothing;

-- One row per withdrawal. `pay_to` is Relay's address for this one payment;
-- `recipient` is the person's own address on the other network.
--   ready     prepared, nothing sent
--   sending   signed and handed to the queue
--   sent      left the Rivaly wallet
--   arrived / refunded / failed   what Relay says became of it
--   stopped   never left the wallet
create table if not exists public.relay_withdrawals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  wallet text not null check (wallet ~ '^0x[0-9a-fA-F]{40}$'),
  network text not null check (length(network) between 2 and 24),
  recipient text not null check (length(recipient) between 32 and 64),
  pay_to text not null unique check (pay_to ~ '^0x[0-9a-fA-F]{40}$'),
  amount_micros bigint not null check (amount_micros > 0),
  arrive_micros bigint not null check (arrive_micros > 0),
  state text not null default 'ready' check (state in ('ready', 'sending', 'sent', 'arrived', 'refunded', 'failed', 'stopped')),
  send_key text,
  tx_hash text,
  reference text,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  constraint relay_withdrawals_sent_has_time check (state = 'ready' or sent_at is not null)
);

create index if not exists relay_withdrawals_user on public.relay_withdrawals (user_id, sent_at desc);

-- Read and written by the server only.
alter table public.relay_withdrawals enable row level security;
revoke all on public.relay_withdrawals from anon, authenticated;
grant select, insert, update, delete on public.relay_withdrawals to service_role;
