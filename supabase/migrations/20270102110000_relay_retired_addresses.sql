-- Every deposit address made before now is replaced the next time its owner
-- opens a deposit. The old ones are kept, so money sent to them can still be
-- followed, but they are never shown again.

alter table public.relay_addresses
  add column if not exists retired text[] not null default '{}';

update public.relay_addresses
set retired = array_append(retired, deposit_address)
where not (deposit_address = any (retired));
