-- Wallet addresses are public on the blockchain, but a list of who owns which
-- isn't something the profile API should hand out. Each person reads their own
-- through my_wallets(); the server reads them with the service role.
-- Run once the app that uses my_wallets() is live.

revoke select (evm_wallet_address, dynamic_wallet_address) on public.profiles from anon, authenticated;
