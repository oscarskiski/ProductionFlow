-- Undo 02_lockdown.sql: open the tables again so the OLD app version works.
-- Emergency use only — this brings back the security problem.

begin;

do $$
declare t text;
begin
  foreach t in array array['customers', 'department_settings', 'employees', 'folders',
                           'machine_steps', 'machines', 'order_tracks', 'orders', 'parts',
                           'products', 'public_holidays', 'schedule', 'sub_departments']
  loop
    execute format('alter table public.%I disable row level security', t);
  end loop;
end $$;

-- messages and push_subscriptions had RLS on before 02, with allow-all rules.
drop policy if exists staff_read  on public.messages;
drop policy if exists editor_post on public.messages;
drop policy if exists boss_delete on public.messages;
create policy messages_read   on public.messages for select using (true);
create policy messages_insert on public.messages for insert with check (true);
create policy messages_delete on public.messages for delete using (true);

drop policy if exists staff_all on public.push_subscriptions;
create policy "anon manage push subs" on public.push_subscriptions
  for all to anon, authenticated using (true) with check (true);

grant all on all tables    in schema public to anon, authenticated;
grant all on all sequences in schema public to anon, authenticated;
revoke all on public.app_sessions, public.login_attempts from anon, authenticated;
alter default privileges in schema public grant all on tables    to anon;
alter default privileges in schema public grant all on sequences to anon;

commit;
