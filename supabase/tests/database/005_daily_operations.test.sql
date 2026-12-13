-- Phase 3: remaining capacity matches what the database accepts; staff overview; frozen units.
-- Fixed Riyadh clock; fixtures are rolled back.
begin;
create extension if not exists pgtap with schema extensions;
select plan(22);

create or replace function app.riyadh_now() returns timestamp
language sql stable set search_path = '' as $$ select timestamp '2030-03-10 08:00:00' $$;
create or replace function app.riyadh_today() returns date
language sql stable set search_path = '' as $$ select date '2030-03-10' $$;

insert into public.customers (id, name_ar, name_en) values
 ('d0000000-0000-0000-0000-000000000001', 'محل الطاقة أ', 'Capacity shop A'),
 ('d0000000-0000-0000-0000-000000000002', 'محل الطاقة ب', 'Capacity shop B');
insert into auth.users (id, email, aud, role, raw_app_meta_data, raw_user_meta_data) values
 ('d1000000-0000-0000-0000-000000000001', 'cap-a@test.local', 'authenticated', 'authenticated',
  '{"role":"customer","customer_id":"d0000000-0000-0000-0000-000000000001","is_active":true}', '{}'),
 ('d1000000-0000-0000-0000-000000000002', 'cap-b@test.local', 'authenticated', 'authenticated',
  '{"role":"customer","customer_id":"d0000000-0000-0000-0000-000000000002","is_active":true}', '{}'),
 ('d1000000-0000-0000-0000-000000000003', 'cap-admin@test.local', 'authenticated', 'authenticated',
  '{"role":"admin","is_active":true}', '{}'),
 ('d1000000-0000-0000-0000-000000000004', 'cap-kitchen@test.local', 'authenticated', 'authenticated',
  '{"role":"kitchen_staff","is_active":true}', '{}');
insert into public.products (id, name_ar, name_en, unit, min_quantity, quantity_step, daily_capacity) values
 ('d2000000-0000-0000-0000-000000000001', 'صينية', 'Tray', 'tray', 1, 1, 10),
 ('d2000000-0000-0000-0000-000000000002', 'كيلو', 'Kilo', 'kg', 0.5, 0.5, null),
 ('d2000000-0000-0000-0000-000000000003', 'جديد', 'Never ordered', 'piece', 1, 1, null);
create temporary table cap_ctx (k text primary key, id uuid);
grant all on cap_ctx to authenticated;

-- Shop B books 4 trays on 2030-03-12.
set local role authenticated;
set local request.jwt.claims = '{"sub":"d1000000-0000-0000-0000-000000000002","role":"authenticated"}';
insert into cap_ctx select 'b', id from public.place_order('d4000000-0000-0000-0000-000000000001', '2030-03-12',
  '[{"product_id":"d2000000-0000-0000-0000-000000000001","quantity":4}]');

-- ---------- What a customer sees, and that it is exactly what is accepted ----------
set local request.jwt.claims = '{"sub":"d1000000-0000-0000-0000-000000000001","role":"authenticated"}';
select is((select remaining from public.capacity_remaining('2030-03-12') where product_id = 'd2000000-0000-0000-0000-000000000001'),
  6::numeric, 'customer sees remaining = capacity − other bookings');
select is((select capacity from public.capacity_remaining('2030-03-12') where product_id = 'd2000000-0000-0000-0000-000000000001'),
  null::numeric, 'customer does not see the capacity itself');
select ok(not exists (select 1 from public.capacity_remaining('2030-03-12') where product_id = 'd2000000-0000-0000-0000-000000000002'),
  'products without a capacity are not listed (unlimited)');
select throws_ok($$ select public.place_order('d4000000-0000-0000-0000-000000000002', '2030-03-12',
  '[{"product_id":"d2000000-0000-0000-0000-000000000001","quantity":7}]') $$,
  'P0001', 'ERR_CAPACITY_EXCEEDED', 'one more than the displayed remaining is refused');
select lives_ok($$ insert into cap_ctx select 'a', id from public.place_order('d4000000-0000-0000-0000-000000000003', '2030-03-12',
  '[{"product_id":"d2000000-0000-0000-0000-000000000001","quantity":6}]') $$,
  'exactly the displayed remaining is accepted');
select is((select remaining from public.capacity_remaining('2030-03-12') where product_id = 'd2000000-0000-0000-0000-000000000001'),
  0::numeric, 'remaining reaches zero when the day is fully booked');

-- ---------- Editing an order: its own quantity is not counted against it ----------
select is((select remaining from public.capacity_remaining('2030-03-12', (select id from cap_ctx where k = 'a'))
  where product_id = 'd2000000-0000-0000-0000-000000000001'), 6::numeric, 'editing excludes the order''s own booking');
select throws_ok($$ select public.update_order((select id from cap_ctx where k = 'a'), 1, '2030-03-12',
  '[{"product_id":"d2000000-0000-0000-0000-000000000001","quantity":7}]') $$,
  'P0001', 'ERR_CAPACITY_EXCEEDED', 'an edit above the displayed remaining is refused');
select is((select remaining from public.capacity_remaining('2030-03-12', (select id from cap_ctx where k = 'b'))
  where product_id = 'd2000000-0000-0000-0000-000000000001'), 0::numeric,
  'a customer cannot exclude another shop''s order to probe its booking');

-- ---------- Rejected and cancelled orders free capacity; overrides apply ----------
set local request.jwt.claims = '{"sub":"d1000000-0000-0000-0000-000000000003","role":"authenticated"}';
select lives_ok($$ select public.transition_order((select id from cap_ctx where k = 'b'), 'rejected', 'duplicate', 1) $$,
  'admin rejects shop B''s order');
select is((select remaining from public.capacity_remaining('2030-03-12') where product_id = 'd2000000-0000-0000-0000-000000000001'),
  4::numeric, 'a rejected order frees its capacity');
select is((select capacity from public.capacity_remaining('2030-03-12') where product_id = 'd2000000-0000-0000-0000-000000000001'),
  10::numeric, 'staff see the capacity');
reset role;
insert into public.product_capacity_overrides (product_id, capacity_date, max_quantity)
values ('d2000000-0000-0000-0000-000000000002', '2030-03-13', 0);
set local role authenticated;
set local request.jwt.claims = '{"sub":"d1000000-0000-0000-0000-000000000001","role":"authenticated"}';
select is((select remaining from public.capacity_remaining('2030-03-13') where product_id = 'd2000000-0000-0000-0000-000000000002'),
  0::numeric, 'a zero override shows nothing remaining');

-- ---------- Staff overview ----------
select throws_ok($$ select * from public.capacity_overview('2030-03-10', '2030-03-20') $$,
  'P0001', 'ERR_FORBIDDEN', 'customers cannot read the capacity overview');
set local request.jwt.claims = '{"sub":"d1000000-0000-0000-0000-000000000004","role":"authenticated"}';
select is((select booked from public.capacity_overview('2030-03-12', '2030-03-12', 'd2000000-0000-0000-0000-000000000001')),
  6::numeric, 'kitchen overview: booked excludes the rejected order');
select is((select open_orders from public.capacity_overview('2030-03-12', '2030-03-12', 'd2000000-0000-0000-0000-000000000001')),
  1::bigint, 'overview counts open orders');
select ok((select has_override and capacity = 0 from public.capacity_overview('2030-03-13', '2030-03-13', 'd2000000-0000-0000-0000-000000000002')),
  'overview flags a day override');
select throws_ok($$ select * from public.capacity_overview('2030-03-10', '2030-07-10') $$,
  'P0001', 'ERR_DATE_RANGE', 'overview range is bounded');

-- ---------- Units are frozen once ordered ----------
set local request.jwt.claims = '{"sub":"d1000000-0000-0000-0000-000000000003","role":"authenticated"}';
select throws_ok($$ update public.products set unit = 'piece' where id = 'd2000000-0000-0000-0000-000000000001' $$,
  'P0001', 'ERR_UNIT_LOCKED', 'an ordered product cannot change its unit');
select lives_ok($$ update public.products set unit = 'box' where id = 'd2000000-0000-0000-0000-000000000003' $$,
  'a product that was never ordered can still change its unit');
select lives_ok($$ update public.products set daily_capacity = 12, name_en = 'Tray (large)' where id = 'd2000000-0000-0000-0000-000000000001' $$,
  'other fields of an ordered product remain editable');

reset role;
set local role anon;
select throws_ok($$ select * from public.capacity_remaining('2030-03-12') $$,
  '42501', null, 'anonymous callers cannot read capacity');

select * from finish();
rollback;
