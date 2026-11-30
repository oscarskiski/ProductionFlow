-- 02 — Lock the database. Run ONLY after the new app version (secure PIN
-- login) is published: the old version stops working the moment this runs.
-- Undo: 02_rollback.sql.
--
-- After this:
--   * Not logged in (the public anon key): no access to any table.
--   * Any logged-in staff: read everything; write the day-to-day tables
--     (orders, schedule, order_tracks, push_subscriptions).
--   * Boss / Manager: also write the setup tables (products, parts, machines…).
--   * Messages: everyone reads, Boss / Manager post, Boss deletes.
--   * Employees: only through the Boss-only functions from 01.
-- The plain `pin` column is kept for now so 02_rollback.sql can restore the
-- old site; 03 removes it once everything is confirmed.

begin;

create or replace function public.is_staff()
returns boolean language sql stable
set search_path = public
as $$ select public.staff_role() is not null $$;

create or replace function public.is_editor()
returns boolean language sql stable
set search_path = public
as $$ select coalesce(public.staff_role() in ('Boss', 'Manager'), false) $$;

revoke all on function public.is_staff(), public.is_editor() from public, anon;
grant execute on function public.is_staff(), public.is_editor() to authenticated;

-- Remove every existing rule on the app tables (the old ones allow everyone).
do $$
declare p record;
begin
  for p in
    select tablename, policyname from pg_policies
     where schemaname = 'public'
       and tablename in ('customers', 'department_settings', 'employees', 'folders',
                         'machine_steps', 'machines', 'messages', 'order_tracks', 'orders',
                         'parts', 'products', 'public_holidays', 'push_subscriptions',
                         'schedule', 'sub_departments')
  loop
    execute format('drop policy %I on public.%I', p.policyname, p.tablename);
  end loop;
end $$;

-- Turn the rules on for every app table.
alter table public.customers           enable row level security;
alter table public.department_settings enable row level security;
alter table public.employees           enable row level security;
alter table public.folders             enable row level security;
alter table public.machine_steps       enable row level security;
alter table public.machines            enable row level security;
alter table public.messages            enable row level security;
alter table public.order_tracks        enable row level security;
alter table public.orders              enable row level security;
alter table public.parts               enable row level security;
alter table public.products            enable row level security;
alter table public.public_holidays     enable row level security;
alter table public.push_subscriptions  enable row level security;
alter table public.schedule            enable row level security;
alter table public.sub_departments     enable row level security;

-- Day-to-day tables: any logged-in staff.
create policy staff_all on public.orders             for all to authenticated using ((select public.is_staff())) with check ((select public.is_staff()));
create policy staff_all on public.schedule           for all to authenticated using ((select public.is_staff())) with check ((select public.is_staff()));
create policy staff_all on public.order_tracks       for all to authenticated using ((select public.is_staff())) with check ((select public.is_staff()));
create policy staff_all on public.push_subscriptions for all to authenticated using ((select public.is_staff())) with check ((select public.is_staff()));

-- Setup tables: staff read, Boss / Manager write.
do $$
declare t text;
begin
  foreach t in array array['customers', 'department_settings', 'folders', 'machine_steps',
                           'machines', 'parts', 'products', 'public_holidays', 'sub_departments']
  loop
    execute format('create policy staff_read on public.%I for select to authenticated using ((select public.is_staff()))', t);
    execute format('create policy editor_insert on public.%I for insert to authenticated with check ((select public.is_editor()))', t);
    execute format('create policy editor_update on public.%I for update to authenticated using ((select public.is_editor())) with check ((select public.is_editor()))', t);
    execute format('create policy editor_delete on public.%I for delete to authenticated using ((select public.is_editor()))', t);
  end loop;
end $$;

-- Messages.
create policy staff_read  on public.messages for select to authenticated using ((select public.is_staff()));
create policy editor_post on public.messages for insert to authenticated with check ((select public.is_editor()));
create policy boss_delete on public.messages for delete to authenticated using ((select public.staff_role()) = 'Boss');

-- Employees: no rules = no direct access (the 01 functions still work).
revoke all on public.employees from anon, authenticated;

-- The public key gets nothing, now and for tables added later.
revoke all on all tables    in schema public from anon;
revoke all on all sequences in schema public from anon;
alter default privileges in schema public revoke all on tables    from anon;
alter default privileges in schema public revoke all on sequences from anon;

commit;

-- Check: every app table should show rls_on = true and anon_can = none.
select c.relname as table_name,
       c.relrowsecurity as rls_on,
       coalesce((select string_agg(privilege_type, ',') from information_schema.role_table_grants g
                  where g.table_schema = 'public' and g.table_name = c.relname and g.grantee = 'anon'), 'none') as anon_can,
       (select count(*) from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname) as rules
  from pg_class c
 where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
 order by c.relname;
