-- Lock the old TEST database (project ykfcsotngkwvwqlrlcid) without deleting
-- anything. Run it in the TEST project's SQL Editor — NOT on elmos-production.
-- Afterwards the public key can't read or change any table; all data stays.
-- Undo: test_db_unlock.sql.

do $$
begin
  if exists (select 1 from pg_class where relname = 'app_sessions' and relnamespace = 'public'::regnamespace) then
    raise exception 'This looks like elmos-production (it has app_sessions). Run this on the TEST project only.';
  end if;
end $$;

begin;

do $$
declare t text;
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;

revoke all on all tables    in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke all on all functions in schema public from anon, authenticated;

commit;

select c.relname as table_name, c.relrowsecurity as rls_on,
       has_table_privilege('anon', c.oid, 'select') as anon_can_read
  from pg_class c
 where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
 order by 1;
