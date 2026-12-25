-- Visitors' logins keep only the writes the app makes with them. Row rules
-- already refused the rest; now the permission itself is gone too, and so is
-- emptying a table, which row rules don't cover.
do $$
declare r record;
begin
  for r in select c.relname from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'v', 'p') loop
    execute format('revoke truncate, references, trigger on public.%I from anon, authenticated', r.relname);
    -- A table-wide revoke would also drop the columns people may edit on their own profile.
    if r.relname = 'profiles' then
      revoke insert, delete on public.profiles from anon, authenticated;
      revoke update on public.profiles from anon;
    else
      execute format('revoke insert, update, delete on public.%I from anon, authenticated', r.relname);
    end if;
  end loop;
end $$;

grant insert, delete on public.arena_reactions, public.follows, public.message_reactions, public.posts to authenticated;
grant insert on public.messages to authenticated;
grant delete on public.league_members to authenticated;

-- New tables start without them as well.
alter default privileges for role postgres in schema public revoke insert, update, delete, truncate, references, trigger on tables from anon, authenticated;

-- The first feedback form's function; the form now saves through the server.
revoke execute on function public.submit_tester_feedback(text, text, text[], text[], integer, text, text) from public, anon, authenticated;

-- Whether an account is an admin is only answered about yourself.
create or replace function public.is_admin(p_user uuid) returns boolean
language sql stable security definer set search_path to 'public' as $$
  select (coalesce(auth.role(), '') not in ('anon', 'authenticated') or coalesce(p_user = auth.uid(), false))
    and exists (select 1 from admins where user_id = p_user);
$$;
create or replace function public.admin_role(p_user uuid) returns text
language sql stable security definer set search_path to 'public' as $$
  select role from admins
  where user_id = p_user and (coalesce(auth.role(), '') not in ('anon', 'authenticated') or coalesce(p_user = auth.uid(), false));
$$;

-- The same for whether an account is on a break or banned.
create or replace function public.is_restricted(p_user uuid) returns boolean
language sql stable security definer set search_path to 'public' as $$
  select (coalesce(auth.role(), '') not in ('anon', 'authenticated') or coalesce(p_user = auth.uid(), false))
    and exists (select 1 from profiles where id = p_user and (banned_at is not null or suspended_until > now()));
$$;
