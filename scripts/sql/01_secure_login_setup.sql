-- 01 — Secure PIN login (setup). Safe to run while the current site is live:
-- it only ADDS things. Nothing is locked down yet (that is 02_lockdown.sql).
--
-- How the new login works:
--   1. The app gets an anonymous Supabase Auth session (a random id, no rights).
--   2. It calls pin_login(role, dept, pin). The PIN is checked here, in the
--      database, against a bcrypt hash — the browser never sees any PIN.
--   3. On success the session id is linked to the employee in app_sessions.
--      Database rules (added in 02) only let linked sessions read/write data.
--   Wrong PINs are rate-limited: 5 misses per device per 15 min, and all PIN
--   logins pause for 15 min after 30 misses in total.

begin;

-- ---------------------------------------------------------------- tables
create table if not exists public.app_sessions (
  auth_uid          uuid primary key,
  employee_id       uuid not null references public.employees(id) on delete cascade,
  active_department text,
  created_at        timestamptz not null default now(),
  last_seen         timestamptz not null default now()
);

create table if not exists public.login_attempts (
  id        bigserial primary key,
  auth_uid  uuid,
  success   boolean not null,
  at        timestamptz not null default now()
);
create index if not exists login_attempts_at_idx on public.login_attempts (at);

-- Only the functions below may touch these two tables.
alter table public.app_sessions   enable row level security;
alter table public.login_attempts enable row level security;
revoke all on public.app_sessions, public.login_attempts from anon, authenticated;

-- ---------------------------------------------------------------- PIN hashes
-- Hash every existing PIN. The plain `pin` column stays until 02 so the
-- current site keeps working; the trigger keeps the hash in step meanwhile.
update public.employees
   set pin_hash = extensions.crypt(pin, extensions.gen_salt('bf'))
 where pin is not null and pin <> '';

create or replace function public.employees_hash_pin()
returns trigger language plpgsql
set search_path = public, extensions
as $$
begin
  if tg_op = 'INSERT' or new.pin is distinct from old.pin then
    new.pin_hash := case when new.pin is null or new.pin = '' then null
                         else extensions.crypt(new.pin, extensions.gen_salt('bf')) end;
  end if;
  return new;
end $$;

drop trigger if exists employees_hash_pin on public.employees;
create trigger employees_hash_pin
  before insert or update of pin on public.employees
  for each row execute function public.employees_hash_pin();

-- ---------------------------------------------------------------- helpers
-- Role of the employee linked to the caller's session, or null. Used by the
-- database rules in 02. Sessions unused for 30 days stop counting.
create or replace function public.staff_role()
returns text language sql stable security definer
set search_path = public
as $$
  select e.role
    from app_sessions s
    join employees e on e.id = s.employee_id
   where s.auth_uid = auth.uid()
     and e.active
     and s.last_seen > now() - interval '30 days'
$$;

create or replace function public.staff_employee_id()
returns uuid language sql stable security definer
set search_path = public
as $$
  select s.employee_id
    from app_sessions s
    join employees e on e.id = s.employee_id
   where s.auth_uid = auth.uid()
     and e.active
     and s.last_seen > now() - interval '30 days'
$$;

-- ---------------------------------------------------------------- login / logout
create or replace function public.pin_login(p_role text, p_dept text, p_pin text)
returns json language plpgsql security definer
set search_path = public, extensions
as $$
declare
  v_uid uuid := auth.uid();
  v_emp employees%rowtype;
  v_ok  boolean;
begin
  if v_uid is null then
    raise exception 'not_signed_in';
  end if;

  if (select count(*) from login_attempts
       where auth_uid = v_uid and not success and at > now() - interval '15 minutes') >= 5 then
    raise exception 'too_many_attempts';
  end if;
  if (select count(*) from login_attempts
       where not success and at > now() - interval '15 minutes') >= 30 then
    raise exception 'login_paused';
  end if;

  select * into v_emp
    from employees
   where active
     and role = p_role
     and p_dept = any (departments::text[])
     and pin_hash is not null
     and pin_hash = extensions.crypt(p_pin, pin_hash)
   limit 1;
  v_ok := found;  -- capture now: the insert below resets FOUND

  insert into login_attempts (auth_uid, success) values (v_uid, v_ok);
  if not v_ok then
    return null;
  end if;

  insert into app_sessions (auth_uid, employee_id, active_department)
  values (v_uid, v_emp.id, p_dept)
  on conflict (auth_uid) do update
     set employee_id = excluded.employee_id,
         active_department = excluded.active_department,
         created_at = now(), last_seen = now();

  return json_build_object(
    'id', v_emp.id, 'name', v_emp.name, 'role', v_emp.role,
    'departments', v_emp.departments, 'activeDepartment', p_dept);
end $$;

-- Who am I? Returns the same shape as pin_login, or null when the session is
-- not (or no longer) linked to an active employee. Also refreshes last_seen.
create or replace function public.current_staff()
returns json language plpgsql security definer
set search_path = public
as $$
declare
  r record;
begin
  select e.id, e.name, e.role, e.departments, s.active_department into r
    from app_sessions s
    join employees e on e.id = s.employee_id
   where s.auth_uid = auth.uid()
     and e.active
     and s.last_seen > now() - interval '30 days';
  if not found then
    return null;
  end if;
  update app_sessions set last_seen = now() where auth_uid = auth.uid();
  return json_build_object(
    'id', r.id, 'name', r.name, 'role', r.role,
    'departments', r.departments, 'activeDepartment', r.active_department);
end $$;

create or replace function public.pin_logout()
returns void language sql security definer
set search_path = public
as $$
  delete from app_sessions where auth_uid = auth.uid();
$$;

-- ---------------------------------------------------------------- employees (Boss only)
-- The app manages employees only through these; PINs never leave the DB.
create or replace function public.list_employees()
returns table (id uuid, name text, role text, departments text[], active boolean, pin_set boolean)
language plpgsql security definer
set search_path = public
as $$
begin
  if staff_role() is distinct from 'Boss' then
    raise exception 'boss_only';
  end if;
  return query
    select e.id, e.name, e.role, e.departments::text[], e.active, e.pin_hash is not null
      from employees e
     order by e.name;
end $$;

-- p_id null = add. p_pin null/'' = keep the current PIN.
create or replace function public.save_employee(
  p_id uuid, p_name text, p_role text, p_departments text[], p_pin text)
returns uuid language plpgsql security definer
set search_path = public, extensions
as $$
declare
  v_id uuid := p_id;
  v_hash text;
begin
  if staff_role() is distinct from 'Boss' then
    raise exception 'boss_only';
  end if;
  if coalesce(trim(p_name), '') = '' then
    raise exception 'Employee name is required';
  end if;
  if p_role not in ('Boss', 'Manager', 'Worker') then
    raise exception 'Unknown role %', p_role;
  end if;

  if p_pin is not null and p_pin <> '' then
    if p_pin !~ '^[0-9]{4}$' then
      raise exception 'PIN must be 4 digits';
    end if;
    -- Two people with the same role and department may not share a PIN,
    -- otherwise the login cannot tell them apart.
    if exists (
      select 1 from employees e
       where e.active and e.id is distinct from p_id
         and e.role = p_role
         and e.departments::text[] && p_departments
         and e.pin_hash = extensions.crypt(p_pin, e.pin_hash)) then
      raise exception 'Another % in the same department already uses this PIN', p_role;
    end if;
    v_hash := extensions.crypt(p_pin, extensions.gen_salt('bf'));
  end if;

  if v_id is null then
    insert into employees (name, role, departments, pin_hash)
    values (trim(p_name), p_role, p_departments::department_enum[], v_hash)
    returning employees.id into v_id;
  else
    update employees
       set name = trim(p_name),
           role = p_role,
           departments = p_departments::department_enum[],
           pin_hash = coalesce(v_hash, employees.pin_hash)
     where employees.id = v_id;
    -- A changed PIN or role logs that person out everywhere.
    if v_hash is not null then
      delete from app_sessions where employee_id = v_id;
    end if;
  end if;
  return v_id;
end $$;

create or replace function public.delete_employee(p_id uuid)
returns void language plpgsql security definer
set search_path = public
as $$
begin
  if staff_role() is distinct from 'Boss' then
    raise exception 'boss_only';
  end if;
  if p_id = staff_employee_id() then
    raise exception 'You cannot delete yourself';
  end if;
  delete from employees where id = p_id;
end $$;

-- ---------------------------------------------------------------- permissions
revoke all on function
  public.staff_role(), public.staff_employee_id(),
  public.pin_login(text, text, text), public.current_staff(), public.pin_logout(),
  public.list_employees(), public.save_employee(uuid, text, text, text[], text),
  public.delete_employee(uuid),
  public.employees_hash_pin()
from public, anon;

grant execute on function
  public.staff_role(), public.staff_employee_id(),
  public.pin_login(text, text, text), public.current_staff(), public.pin_logout(),
  public.list_employees(), public.save_employee(uuid, text, text, text[], text),
  public.delete_employee(uuid)
to authenticated;

commit;

-- ---------------------------------------------------------------- check
-- Read-only summary so we can confirm it worked (no PINs shown).
select json_build_object(
  'employees_with_pin_hash', (select count(*) from employees where pin_hash is not null),
  'employees_with_plain_pin', (select count(*) from employees where pin is not null and pin <> ''),
  'employee_roles', (select json_agg(role || ' / ' || departments::text) from employees),
  'cron_jobs', (select json_agg(jobname || ' @ ' || schedule) from cron.job)
) as result;
