-- Twelve testers, not twenty. Same rules otherwise.

-- 'in' (added, or already on the list), 'full', or 'slow' (too many from one network today).
create or replace function public.join_testers(p_telegram text, p_ip_hash text)
returns text
language plpgsql security definer set search_path = public as $$
declare v text := lower(p_telegram);
begin
  perform pg_advisory_xact_lock(hashtext('testers'));
  if exists (select 1 from testers where telegram = v) then return 'in'; end if;
  if (select count(*) from testers) >= 12 then return 'full'; end if;
  if p_ip_hash is not null and (select count(*) from testers where ip_hash = p_ip_hash and created_at > now() - interval '24 hours') >= 5 then return 'slow'; end if;
  insert into testers (telegram, ip_hash) values (v, p_ip_hash);
  return 'in';
end;
$$;
