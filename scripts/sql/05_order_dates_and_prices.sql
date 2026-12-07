-- 05 — Extra order columns from the Access export, for the new Priority table.
--   orders.requested_date  ← RDate  (the customer's requested date)
--   orders.order_date      ← Bestel (the date the order was placed)
--   order_prices.price     ← Prys   (kept in its own table so only the Boss can
--                                    read it; Boss and Manager may import it)
-- Safe to run while the app is in use: it only adds things.

begin;

alter table public.orders add column if not exists requested_date date;
alter table public.orders add column if not exists order_date     date;

create table if not exists public.order_prices (
  order_id   uuid primary key references public.orders(id) on delete cascade,
  price      numeric(12, 2),
  updated_at timestamptz not null default now()
);

alter table public.order_prices enable row level security;
revoke all on public.order_prices from anon;
grant select, insert, update, delete on public.order_prices to authenticated;

drop policy if exists boss_read      on public.order_prices;
drop policy if exists editor_insert  on public.order_prices;
drop policy if exists editor_update  on public.order_prices;
drop policy if exists editor_delete  on public.order_prices;
create policy boss_read     on public.order_prices for select to authenticated using ((select public.staff_role()) = 'Boss');
create policy editor_insert on public.order_prices for insert to authenticated with check ((select public.is_editor()));
-- An upsert needs to see the row it updates, so updates/deletes are Boss-only
-- in practice for existing prices; a Manager's import can add new prices.
create policy editor_update on public.order_prices for update to authenticated using ((select public.is_editor())) with check ((select public.is_editor()));
create policy editor_delete on public.order_prices for delete to authenticated using ((select public.staff_role()) = 'Boss');

commit;

-- Check
select
  (select count(*) from information_schema.columns
    where table_schema = 'public' and table_name = 'orders'
      and column_name in ('requested_date', 'order_date')) as new_order_columns,   -- expect 2
  (select relrowsecurity from pg_class where oid = 'public.order_prices'::regclass) as prices_locked,  -- expect true
  (select count(*) from pg_policies where tablename = 'order_prices') as price_rules;  -- expect 4
