-- 03 — Delete the old plain-text PINs. Run after everyone has a new PIN
-- (set in Options, which stores only the scrambled hash).
-- After this, 02_rollback.sql can no longer bring back the old site's login.

begin;

drop trigger if exists employees_hash_pin on public.employees;
drop function if exists public.employees_hash_pin();
alter table public.employees drop column if exists pin;

commit;

-- Check: employee columns (no `pin`), and how many have a scrambled PIN.
select
  (select string_agg(column_name, ', ' order by ordinal_position)
     from information_schema.columns
    where table_schema = 'public' and table_name = 'employees') as employee_columns,
  (select count(*) from public.employees where pin_hash is not null) as employees_with_pin,
  (select count(*) from public.employees) as employees_total;
