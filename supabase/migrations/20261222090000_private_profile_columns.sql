-- Profiles are public, but not every column on them is. Moderation notes,
-- ban and suspension dates, how someone found Rivaly, and sign-in provider
-- ids are for the server and Admin only. Clients keep reading everything a
-- profile page shows; the server reads the rest with the service role.

revoke select on public.profiles from anon, authenticated;

grant select (
  id, username, display_name, avatar_url, bio, social_links,
  follower_count, following_count, rooms_created_count, prediction_accuracy,
  total_winnings_cents, username_is_placeholder, created_at,
  banner_color, ring_color, banner_url, show_host_earnings,
  evm_wallet_address, dynamic_wallet_address
) on public.profiles to anon, authenticated;
