-- Regression tests for 20261110203000_stabilization_fixes.sql.
-- Fixed Riyadh clock; everything runs in one transaction and is rolled back.
begin;
create extension if not exists pgtap with schema extensions;
select plan(24);

create or replace function app.riyadh_now() returns timestamp
language sql stable set search_path = '' as $$ select timestamp '2030-02-10 08:00:00' $$;
create or replace function app.riyadh_today() returns date
language sql stable set search_path = '' as $$ select date '2030-02-10' $$;

insert into public.customers (id, name_ar, name_en)
values ('f0000000-0000-0000-0000-000000000001', 'محل الاستقرار', 'Stability shop');
insert into auth.users (id, email, aud, role, raw_app_meta_data, raw_user_meta_data) values
 ('f1000000-0000-0000-0000-000000000001', 'stab-customer@test.local', 'authenticated', 'authenticated',
  '{"role":"customer","customer_id":"f0000000-0000-0000-0000-000000000001","is_active":true}', '{}'),
 ('f1000000-0000-0000-0000-000000000002', 'stab-admin@test.local', 'authenticated', 'authenticated',
  '{"role":"admin","is_active":true}', '{}'),
 ('f1000000-0000-0000-0000-000000000003', 'stab-kitchen@test.local', 'authenticated', 'authenticated',
  '{"role":"kitchen_staff","is_active":true}', '{}');
insert into public.products (id, name_ar, name_en, min_quantity, quantity_step, daily_capacity, lead_days) values
 ('f2000000-0000-0000-0000-000000000001', 'صينية', 'Tray A', 2, 2, 20, 0),
 ('f2000000-0000-0000-0000-000000000002', 'كيكة مسبقة', 'Lead cake', 1, 1, null, 2),
 ('f2000000-0000-0000-0000-000000000003', 'بسكويت', 'Cookie', 1, 1, null, 0);
update public.app_settings set same_day_cutoff = '10:00', max_days_ahead = 30;
create temporary table stab_ctx (id uuid);
grant all on stab_ctx to authenticated;

-- ---------- Untouched items are not re-validated when another item is added ----------
set local role authenticated;
set local request.jwt.claims = '{"sub":"f1000000-0000-0000-0000-000000000001","role":"authenticated"}';
select lives_ok($$ insert into stab_ctx select id from public.place_order('f4000000-0000-0000-0000-000000000001', '2030-02-12',
  '[{"product_id":"f2000000-0000-0000-0000-000000000002","quantity":1},{"product_id":"f2000000-0000-0000-0000-000000000001","quantity":10}]') $$,
  'customer places an order that satisfies lead time');

reset role;
update public.products set lead_days = 5 where id = 'f2000000-0000-0000-0000-000000000002';
set local role authenticated;
set local request.jwt.claims = '{"sub":"f1000000-0000-0000-0000-000000000001","role":"authenticated"}';
select lives_ok($$ select public.update_order((select id from stab_ctx), 1, '2030-02-12',
  '[{"product_id":"f2000000-0000-0000-0000-000000000002","quantity":1},{"product_id":"f2000000-0000-0000-0000-000000000001","quantity":10},{"product_id":"f2000000-0000-0000-0000-000000000003","quantity":1}]') $$,
  'adding an item does not re-check lead time of untouched items');
select throws_ok($$ select public.update_order((select id from stab_ctx), 2, '2030-02-12',
  '[{"product_id":"f2000000-0000-0000-0000-000000000002","quantity":2},{"product_id":"f2000000-0000-0000-0000-000000000001","quantity":10},{"product_id":"f2000000-0000-0000-0000-000000000003","quantity":1}]') $$,
  'P0001', 'ERR_LEAD_TIME', 'increasing an item still enforces its current lead time');

-- ---------- Capacity reduced below what is already booked ----------
reset role;
insert into public.product_capacity_overrides (product_id, capacity_date, max_quantity)
values ('f2000000-0000-0000-0000-000000000001', '2030-02-12', 8);
set local role authenticated;
set local request.jwt.claims = '{"sub":"f1000000-0000-0000-0000-000000000001","role":"authenticated"}';
select lives_ok($$ select public.update_order((select id from stab_ctx), 2, '2030-02-12',
  '[{"product_id":"f2000000-0000-0000-0000-000000000002","quantity":1},{"product_id":"f2000000-0000-0000-0000-000000000001","quantity":10},{"product_id":"f2000000-0000-0000-0000-000000000003","quantity":2}]') $$,
  'untouched booked quantity is kept after capacity is lowered');
select throws_ok($$ select public.update_order((select id from stab_ctx), 3, '2030-02-12',
  '[{"product_id":"f2000000-0000-0000-0000-000000000002","quantity":1},{"product_id":"f2000000-0000-0000-0000-000000000001","quantity":12},{"product_id":"f2000000-0000-0000-0000-000000000003","quantity":2}]') $$,
  'P0001', 'ERR_CAPACITY_EXCEEDED', 'increase beyond the lowered capacity is rejected');

-- ---------- Reductions follow current min/step for the same unit ----------
select throws_ok($$ select public.update_order((select id from stab_ctx), 3, '2030-02-12',
  '[{"product_id":"f2000000-0000-0000-0000-000000000002","quantity":1},{"product_id":"f2000000-0000-0000-0000-000000000001","quantity":3},{"product_id":"f2000000-0000-0000-0000-000000000003","quantity":2}]') $$,
  'P0001', 'ERR_QUANTITY_STEP', 'reduced quantity must follow the step');
select throws_ok($$ select public.update_order((select id from stab_ctx), 3, '2030-02-12',
  '[{"product_id":"f2000000-0000-0000-0000-000000000002","quantity":1},{"product_id":"f2000000-0000-0000-0000-000000000001","quantity":1},{"product_id":"f2000000-0000-0000-0000-000000000003","quantity":2}]') $$,
  'P0001', 'ERR_QUANTITY_BELOW_MIN', 'reduced quantity must respect the minimum');
select lives_ok($$ select public.update_order((select id from stab_ctx), 3, '2030-02-12',
  '[{"product_id":"f2000000-0000-0000-0000-000000000002","quantity":1},{"product_id":"f2000000-0000-0000-0000-000000000001","quantity":6},{"product_id":"f2000000-0000-0000-0000-000000000003","quantity":2}]') $$,
  'valid reduction is saved without re-booking');

-- ---------- No-op edits and malformed payloads ----------
select throws_ok($$ select public.update_order((select id from stab_ctx), 4, '2030-02-12',
  '[{"product_id":"f2000000-0000-0000-0000-000000000002","quantity":1},{"product_id":"f2000000-0000-0000-0000-000000000001","quantity":6},{"product_id":"f2000000-0000-0000-0000-000000000003","quantity":2}]') $$,
  'P0001', 'ERR_NO_CHANGES', 'an edit without changes is rejected');
select throws_ok($$ select public.update_order((select id from stab_ctx), 4, '2030-02-12',
  '[{"product_id":"abc","quantity":1}]') $$,
  'P0001', 'ERR_PRODUCT_UNAVAILABLE', 'malformed product id gets a translated error');
select throws_ok($$ select public.update_order((select id from stab_ctx), 4, '2030-02-12',
  '[{"product_id":"f2000000-0000-0000-0000-000000000003","quantity":"x"}]') $$,
  'P0001', 'ERR_QUANTITY_BELOW_MIN', 'non-numeric quantity gets a translated error');
select throws_ok($$ select public.update_order((select id from stab_ctx), 4, '2030-02-12',
  '[{"product_id":"f2000000-0000-0000-0000-000000000003","quantity":-1}]') $$,
  'P0001', 'ERR_QUANTITY_BELOW_MIN', 'negative quantity gets a translated error');

-- ---------- Approval names the reviewed revision; returned orders are editable by the customer ----------
set local request.jwt.claims = '{"sub":"f1000000-0000-0000-0000-000000000002","role":"authenticated"}';
select throws_ok($$ select public.transition_order((select id from stab_ctx), 'awaiting_kitchen') $$,
  'P0001', 'ERR_STALE_REVISION', 'approval without a revision is refused');
select throws_ok($$ select public.transition_order((select id from stab_ctx), 'awaiting_kitchen', null, 3) $$,
  'P0001', 'ERR_STALE_REVISION', 'approval of an older revision is refused');
select lives_ok($$ select public.transition_order((select id from stab_ctx), 'awaiting_kitchen', null, 4) $$,
  'admin approves the displayed revision');
select lives_ok($$ select public.transition_order((select id from stab_ctx), 'needs_review', 'confirm the cookie count', 4) $$,
  'admin returns an approved order for review');

set local request.jwt.claims = '{"sub":"f1000000-0000-0000-0000-000000000001","role":"authenticated"}';
select lives_ok($$ select public.update_order((select id from stab_ctx), 4, '2030-02-12',
  '[{"product_id":"f2000000-0000-0000-0000-000000000002","quantity":1},{"product_id":"f2000000-0000-0000-0000-000000000001","quantity":6},{"product_id":"f2000000-0000-0000-0000-000000000003","quantity":3}]') $$,
  'customer edits a returned, previously approved order without a reason');
select is((select status::text from public.orders where id = (select id from stab_ctx)),
  'pending_approval', 'customer edit sends the order back for approval');

-- ---------- Kitchen receipt records exactly the displayed revision ----------
set local request.jwt.claims = '{"sub":"f1000000-0000-0000-0000-000000000002","role":"authenticated"}';
select lives_ok($$ select public.transition_order((select id from stab_ctx), 'awaiting_kitchen', null, 5) $$,
  'admin re-approves');
set local request.jwt.claims = '{"sub":"f1000000-0000-0000-0000-000000000003","role":"authenticated"}';
select throws_ok($$ select public.transition_order((select id from stab_ctx), 'acknowledged') $$,
  'P0001', 'ERR_STALE_REVISION', 'kitchen receipt without a revision is refused');
select lives_ok($$ select public.transition_order((select id from stab_ctx), 'acknowledged', null, 5) $$,
  'kitchen acknowledges the displayed revision');
select is((select kitchen_seen_revision from public.orders where id = (select id from stab_ctx)), 5,
  'receipt stores the displayed revision as seen');

-- ---------- Kitchen-stage edits need a reason; moving the date re-checks every item ----------
set local request.jwt.claims = '{"sub":"f1000000-0000-0000-0000-000000000002","role":"authenticated"}';
select throws_ok($$ select public.update_order((select id from stab_ctx), 5, '2030-02-12',
  '[{"product_id":"f2000000-0000-0000-0000-000000000002","quantity":1},{"product_id":"f2000000-0000-0000-0000-000000000001","quantity":6},{"product_id":"f2000000-0000-0000-0000-000000000003","quantity":4}]') $$,
  'P0001', 'ERR_REASON_REQUIRED', 'kitchen-stage edit requires a reason');
select throws_ok($$ select public.update_order((select id from stab_ctx), 5, '2030-02-11',
  '[{"product_id":"f2000000-0000-0000-0000-000000000002","quantity":1},{"product_id":"f2000000-0000-0000-0000-000000000001","quantity":6},{"product_id":"f2000000-0000-0000-0000-000000000003","quantity":3}]',
  null, null, 'customer asked for an earlier day') $$,
  'P0001', 'ERR_LEAD_TIME', 'moving the date re-checks lead time of every item');

select * from finish();
rollback;
