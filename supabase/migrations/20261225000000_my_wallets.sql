-- The signed-in person's own wallet addresses, and nobody else's. The app
-- reads them here instead of from the public profile columns.

create or replace function public.my_wallets()
returns table (evm_wallet_address text, dynamic_wallet_address text)
language sql
stable
security definer
set search_path = ''
as $$
  select p.evm_wallet_address, p.dynamic_wallet_address
  from public.profiles p
  where p.id = (select auth.uid());
$$;

revoke all on function public.my_wallets() from public, anon;
grant execute on function public.my_wallets() to authenticated, service_role;
