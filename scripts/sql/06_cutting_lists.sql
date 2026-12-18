-- 06 — Cutting lists per product + steel price list (from Access).
--   steel_materials      ← Access steel list: Code, Description, Waist, kg/m, m2/m
--                          (any logged-in staff may read; Boss writes)
--   steel_prices         ← the same list's Price (quoted) and Cost (real) per meter
--                          (Boss only — read and write)
--   cutting_list         ← the cutting-list subform per product: PartDescription,
--                          LMQ, cLength, qLength, ProductCode (= steel code), Note,
--                          Process, PriorityS (staff read; Boss / Manager write)
--   cutting_list_changes ← every edit made in the app, so it can be copied back
--                          into Access at the end of the day (staff read;
--                          Boss / Manager add and tick off; Boss deletes)
-- replace_cutting_list() swaps a product's whole cutting list and logs the edits
-- in one go, so a half-saved list is impossible.
-- Safe to run while the app is in use: it only adds things.

begin;

create table if not exists public.steel_materials (
  code        text primary key,
  description text,
  waste_pct   numeric(6, 2),
  kg_per_m    numeric(10, 4),
  m2_per_m    numeric(10, 4),
  updated_at  timestamptz not null default now()
);

create table if not exists public.steel_prices (
  code        text primary key references public.steel_materials(code) on update cascade on delete cascade,
  price_per_m numeric(12, 2),   -- what we quote
  cost_per_m  numeric(12, 2),   -- what it really costs
  updated_at  timestamptz not null default now()
);

create table if not exists public.cutting_list (
  id               uuid primary key default gen_random_uuid(),
  product_id       uuid not null references public.products(id) on delete cascade,
  sort_order       integer not null default 0,
  part_description text not null,
  lmq              numeric(10, 3) not null default 1,
  c_length         numeric(10, 1),   -- cut length, mm
  q_length         numeric(10, 1),   -- length used for costing, mm
  steel_code       text,             -- no foreign key: Access may use a code the price list doesn't have yet
  note             text,
  process          text,
  priority         integer not null default 1,
  updated_at       timestamptz not null default now()
);
create index if not exists cutting_list_product_idx on public.cutting_list (product_id, sort_order);

create table if not exists public.cutting_list_changes (
  id               uuid primary key default gen_random_uuid(),
  product_id       uuid references public.products(id) on delete set null,
  product_code     text,
  product_name     text,
  action           text not null check (action in ('added', 'changed', 'removed')),
  part_description text,
  before           jsonb,
  after            jsonb,
  changed_by       text,
  changed_at       timestamptz not null default now(),
  done_at          timestamptz,
  done_by          text
);
create index if not exists cutting_list_changes_open_idx on public.cutting_list_changes (done_at, changed_at);

-- Name of whoever is logged in (employees itself is closed to the browser).
create or replace function public.staff_name()
returns text language sql stable security definer
set search_path = public
as $$ select e.name from employees e where e.id = public.staff_employee_id() $$;
revoke all on function public.staff_name() from public, anon;
grant execute on function public.staff_name() to authenticated;

-- Rules.
alter table public.steel_materials      enable row level security;
alter table public.steel_prices         enable row level security;
alter table public.cutting_list         enable row level security;
alter table public.cutting_list_changes enable row level security;
revoke all on public.steel_materials, public.steel_prices, public.cutting_list, public.cutting_list_changes from anon;
grant select, insert, update, delete on public.steel_materials, public.steel_prices, public.cutting_list, public.cutting_list_changes to authenticated;

drop policy if exists staff_read  on public.steel_materials;
drop policy if exists boss_write  on public.steel_materials;
create policy staff_read on public.steel_materials for select to authenticated using ((select public.is_staff()));
create policy boss_write on public.steel_materials for all    to authenticated using ((select public.staff_role()) = 'Boss') with check ((select public.staff_role()) = 'Boss');

drop policy if exists boss_all on public.steel_prices;
create policy boss_all on public.steel_prices for all to authenticated using ((select public.staff_role()) = 'Boss') with check ((select public.staff_role()) = 'Boss');

drop policy if exists staff_read    on public.cutting_list;
drop policy if exists editor_insert on public.cutting_list;
drop policy if exists editor_update on public.cutting_list;
drop policy if exists editor_delete on public.cutting_list;
create policy staff_read    on public.cutting_list for select to authenticated using ((select public.is_staff()));
create policy editor_insert on public.cutting_list for insert to authenticated with check ((select public.is_editor()));
create policy editor_update on public.cutting_list for update to authenticated using ((select public.is_editor())) with check ((select public.is_editor()));
create policy editor_delete on public.cutting_list for delete to authenticated using ((select public.is_editor()));

drop policy if exists staff_read    on public.cutting_list_changes;
drop policy if exists editor_insert on public.cutting_list_changes;
drop policy if exists editor_update on public.cutting_list_changes;
drop policy if exists boss_delete   on public.cutting_list_changes;
create policy staff_read    on public.cutting_list_changes for select to authenticated using ((select public.is_staff()));
create policy editor_insert on public.cutting_list_changes for insert to authenticated with check ((select public.is_editor()));
create policy editor_update on public.cutting_list_changes for update to authenticated using ((select public.is_editor())) with check ((select public.is_editor()));
create policy boss_delete   on public.cutting_list_changes for delete to authenticated using ((select public.staff_role()) = 'Boss');

-- Replace a product's cutting list with p_rows and record p_changes, together.
-- Runs as the caller, so the rules above still decide who may do it.
--   p_rows    = [{part_description, lmq, c_length, q_length, steel_code, note, process, priority}, …]
--   p_changes = [{action, part_description, before, after}, …]   ([] for imports)
create or replace function public.replace_cutting_list(p_product_id uuid, p_rows jsonb, p_changes jsonb default '[]'::jsonb)
returns integer language plpgsql
set search_path = public
as $$
declare
  v_code text;
  v_name text;
  v_who  text := public.staff_name();
  v_count integer;
begin
  if not public.is_editor() then
    raise exception 'editor_only';
  end if;
  select code, description into v_code, v_name from products where id = p_product_id;
  if v_code is null then
    raise exception 'product_not_found';
  end if;

  delete from cutting_list where product_id = p_product_id;

  insert into cutting_list (product_id, sort_order, part_description, lmq, c_length, q_length, steel_code, note, process, priority)
  select p_product_id,
         (r.ord - 1)::integer,
         coalesce(nullif(trim(r.v->>'part_description'), ''), '—'),
         coalesce((r.v->>'lmq')::numeric, 1),
         (r.v->>'c_length')::numeric,
         (r.v->>'q_length')::numeric,
         nullif(trim(r.v->>'steel_code'), ''),
         nullif(trim(r.v->>'note'), ''),
         nullif(trim(r.v->>'process'), ''),
         coalesce((r.v->>'priority')::integer, 1)
    from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) with ordinality as r(v, ord);
  get diagnostics v_count = row_count;

  insert into cutting_list_changes (product_id, product_code, product_name, action, part_description, before, after, changed_by)
  select p_product_id, v_code, v_name, c->>'action', c->>'part_description', c->'before', c->'after', v_who
    from jsonb_array_elements(coalesce(p_changes, '[]'::jsonb)) as c;

  return v_count;
end $$;
revoke all on function public.replace_cutting_list(uuid, jsonb, jsonb) from public, anon;
grant execute on function public.replace_cutting_list(uuid, jsonb, jsonb) to authenticated;

commit;

-- Check
select
  (select count(*) from pg_class where relnamespace = 'public'::regnamespace and relrowsecurity
     and relname in ('steel_materials', 'steel_prices', 'cutting_list', 'cutting_list_changes')) as tables_locked,  -- expect 4
  (select count(*) from pg_policies where schemaname = 'public'
     and tablename in ('steel_materials', 'steel_prices', 'cutting_list', 'cutting_list_changes')) as rules,          -- expect 11
  (select count(*) from pg_proc where proname in ('replace_cutting_list', 'staff_name')) as functions;                 -- expect 2
