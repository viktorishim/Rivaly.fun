-- Signed-out visitors read public data through the site (src/app/api/public),
-- which shares one copy between them. This lets the database answer signed-out
-- requests only when they come from the site's own server, shown by a header
-- holding a key the server keeps. Signed-in people and the service role are
-- never affected, and neither are sign-in, storage or live updates.
--
-- Off until switched on. To switch on, with the SHA-256 of SITE_READ_KEY:
--   update site_reads set key_hash = '<hex>', site_only = true;
-- To switch off, at once:
--   update site_reads set site_only = false;

create table if not exists public.site_reads (
  id boolean primary key default true check (id),
  site_only boolean not null default false,
  key_hash text,
  check (not site_only or key_hash ~ '^[0-9a-f]{64}$')
);
insert into public.site_reads default values on conflict do nothing;
alter table public.site_reads enable row level security;
revoke all on public.site_reads from anon, authenticated;

create or replace function public.check_site_read() returns void
language plpgsql stable security definer set search_path = '' as $$
declare
  want text;
  got text;
begin
  if current_setting('role', true) is distinct from 'anon' then return; end if;
  select key_hash into want from public.site_reads where site_only;
  if want is null then return; end if;
  got := current_setting('request.headers', true)::json ->> 'x-site-key';
  if got is not null and encode(sha256(convert_to(got, 'UTF8')), 'hex') = want then return; end if;
  raise sqlstate 'PGRST' using
    message = '{"code":"site_only","message":"Open rivaly.fun to see this."}',
    detail = '{"status":403,"headers":{}}';
end;
$$;
revoke all on function public.check_site_read() from public;
grant execute on function public.check_site_read() to anon, authenticated, service_role;

alter role authenticator set pgrst.db_pre_request = 'public.check_site_read';
notify pgrst, 'reload config';

-- A signed-out visitor's view of a shared post, counted once per person per
-- post. The site passes the visitor's address; only a one-way hash is kept,
-- the same one record_post_views makes.
create or replace function public.record_visitor_views(p_ids uuid[], p_ip text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  pid uuid;
begin
  if p_ids is null or coalesce(btrim(p_ip), '') = '' then return; end if;
  foreach pid in array p_ids[1:50] loop
    insert into public.post_views (post_id, viewer_key)
    select pid, 'a:' || md5(btrim(p_ip) || ':' || pid::text)
    from public.posts p
    where p.id = pid
    on conflict do nothing;
    if found then
      update public.posts set view_count = view_count + 1 where id = pid;
    end if;
  end loop;
end;
$$;
revoke all on function public.record_visitor_views(uuid[], text) from public, anon, authenticated;
grant execute on function public.record_visitor_views(uuid[], text) to service_role;
