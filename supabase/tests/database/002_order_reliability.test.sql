-- Regression tests for existing-order preservation, delivery timing and revisions.
-- Fixed Riyadh clock keeps tests independent of the time/day they are executed.
begin;
create extension if not exists pgtap with schema extensions;
select plan(22);

create or replace function app.riyadh_now() returns timestamp
language sql stable set search_path = '' as $$ select timestamp '2030-01-15 09:00:00' $$;
create or replace function app.riyadh_today() returns date
language sql stable set search_path = '' as $$ select date '2030-01-15' $$;

insert into public.customers (id,name_ar,name_en)
values ('e0000000-0000-0000-0000-000000000001','عميل الإصلاح','Reliability customer');
insert into auth.users (id,email,aud,role,raw_app_meta_data,raw_user_meta_data) values
 ('e1000000-0000-0000-0000-000000000001','reliability-customer@test.local','authenticated','authenticated',
 '{"role":"customer","customer_id":"e0000000-0000-0000-0000-000000000001","is_active":true}','{}'),
 ('e1000000-0000-0000-0000-000000000002','reliability-admin@test.local','authenticated','authenticated',
 '{"role":"admin","is_active":true}','{}'),
 ('e1000000-0000-0000-0000-000000000003','reliability-kitchen@test.local','authenticated','authenticated',
 '{"role":"kitchen_staff","is_active":true}','{}');
insert into public.products (id,name_ar,name_en,daily_capacity,prep_minutes)
values ('e2000000-0000-0000-0000-000000000001','صنف قديم','Original product',100,120);
insert into public.delivery_windows (id,label_ar,label_en,start_time,end_time) values
 ('e3000000-0000-0000-0000-000000000001','فترة مضت','Past window','07:00','08:00'),
 ('e3000000-0000-0000-0000-000000000002','فترة قريبة','Too soon','09:30','10:00'),
 ('e3000000-0000-0000-0000-000000000003','الظهر','Noon','12:00','13:00');
update public.app_settings set same_day_cutoff='10:00', max_days_ahead=30;
create temporary table reliability_ctx (id uuid);
grant all on reliability_ctx to authenticated;

set local role authenticated;
set local request.jwt.claims='{"sub":"e1000000-0000-0000-0000-000000000001","role":"authenticated"}';
select throws_ok($$ select public.place_order(gen_random_uuid(),'2030-01-15',
 '[{"product_id":"e2000000-0000-0000-0000-000000000001","quantity":10}]',
 'e3000000-0000-0000-0000-000000000001') $$,'P0001','ERR_WINDOW_PASSED','reject an elapsed delivery window');
select throws_ok($$ select public.place_order(gen_random_uuid(),'2030-01-15',
 '[{"product_id":"e2000000-0000-0000-0000-000000000001","quantity":10}]',
 'e3000000-0000-0000-0000-000000000002') $$,'P0001','ERR_PREP_TIME','respect product preparation time');
select lives_ok($$ insert into reliability_ctx select id from public.place_order(
 'e4000000-0000-0000-0000-000000000001','2030-01-15',
 '[{"product_id":"e2000000-0000-0000-0000-000000000001","quantity":10}]',
 'e3000000-0000-0000-0000-000000000003') $$,'create an order with enough preparation time');

reset role;
-- Since 0007 an ordered product's unit is frozen; this simulates a unit changed before that rule,
-- which existing data may still contain. The trigger change is rolled back with the test.
alter table public.products disable trigger products_unit_frozen;
update public.products set is_active=false,name_ar='اسم جديد',name_en='Renamed product',unit='box',min_quantity=20,quantity_step=5
 where id='e2000000-0000-0000-0000-000000000001';
alter table public.products enable trigger products_unit_frozen;
create or replace function app.riyadh_now() returns timestamp
language sql stable set search_path = '' as $$ select timestamp '2030-01-15 11:00:00' $$;
set local role authenticated;
set local request.jwt.claims='{"sub":"e1000000-0000-0000-0000-000000000002","role":"authenticated"}';
select lives_ok($$ select public.update_order((select id from reliability_ctx),1,'2030-01-15',
 '[{"product_id":"e2000000-0000-0000-0000-000000000001","quantity":10}]',
 'e3000000-0000-0000-0000-000000000003','notes only') $$,'retain inactive product when editing notes after cutoff');
select is((select product_name_en from public.order_items where order_id=(select id from reliability_ctx)),
 'Original product','editing preserves historical product name');
select is((select unit::text from public.order_items where order_id=(select id from reliability_ctx)),
 'piece','editing preserves historical product unit');
select lives_ok($$ select public.update_order((select id from reliability_ctx),2,'2030-01-15',
 '[{"product_id":"e2000000-0000-0000-0000-000000000001","quantity":7}]',
 'e3000000-0000-0000-0000-000000000003','reduce') $$,'reduce an existing quantity despite changed minimum/step');
select is((select quantity from public.order_items where order_id=(select id from reliability_ctx)),7::numeric,'reduced quantity saved');
select throws_ok($$ select public.update_order((select id from reliability_ctx),3,'2030-01-15',
 '[{"product_id":"e2000000-0000-0000-0000-000000000001","quantity":8}]',
 'e3000000-0000-0000-0000-000000000003') $$,'P0001','ERR_CUTOFF_PASSED','increasing demand still enforces cutoff');
select throws_ok($$ select public.update_order((select id from reliability_ctx),3,'2030-01-16',
 '[{"product_id":"e2000000-0000-0000-0000-000000000001","quantity":7}]',
 'e3000000-0000-0000-0000-000000000003') $$,'P0001','ERR_PRODUCT_UNAVAILABLE','rescheduling inactive product requires explicit resolution');
select is((public.place_order('e4000000-0000-0000-0000-000000000001','2030-01-15',
 '[{"product_id":"e2000000-0000-0000-0000-000000000001","quantity":80}]',
 'e3000000-0000-0000-0000-000000000003',null,null,
 'e0000000-0000-0000-0000-000000000001')).id,
 (select id from reliability_ctx),'retry returns original before rechecking cutoff, activity or capacity');

reset role;
create or replace function app.riyadh_now() returns timestamp
language sql stable set search_path = '' as $$ select timestamp '2030-01-15 09:00:00' $$;
set local role authenticated;
set local request.jwt.claims='{"sub":"e1000000-0000-0000-0000-000000000002","role":"authenticated"}';
select throws_ok($$ select public.update_order((select id from reliability_ctx),3,'2030-01-15',
 '[{"product_id":"e2000000-0000-0000-0000-000000000001","quantity":8}]',
 'e3000000-0000-0000-0000-000000000003') $$,'P0001','ERR_PRODUCT_UNAVAILABLE','inactive product cannot be increased even before cutoff');
reset role;
alter table public.products disable trigger products_unit_frozen;
update public.products set is_active=true,unit='piece',min_quantity=1,quantity_step=1
 where id='e2000000-0000-0000-0000-000000000001';
alter table public.products enable trigger products_unit_frozen;
set local role authenticated;
set local request.jwt.claims='{"sub":"e1000000-0000-0000-0000-000000000002","role":"authenticated"}';
select lives_ok($$ select public.place_order('e4000000-0000-0000-0000-000000000002','2030-01-15',
 '[{"product_id":"e2000000-0000-0000-0000-000000000001","quantity":3}]',
 'e3000000-0000-0000-0000-000000000003',null,null,
 'e0000000-0000-0000-0000-000000000001') $$,'create a second order after product rename');
select is((select count(*) from public.production_plan where product_id='e2000000-0000-0000-0000-000000000001'),
 1::bigint,'product rename does not split production totals');
select is((select pending_quantity from public.production_plan where product_id='e2000000-0000-0000-0000-000000000001'),
 10::numeric,'production total combines historical and current names');
select lives_ok($$ select public.transition_order((select id from reliability_ctx),'awaiting_kitchen',null,3) $$,'admin approves order');
set local request.jwt.claims='{"sub":"e1000000-0000-0000-0000-000000000003","role":"authenticated"}';
select lives_ok($$ select public.transition_order((select id from reliability_ctx),'acknowledged',null,3) $$,'kitchen receives order');
set local request.jwt.claims='{"sub":"e1000000-0000-0000-0000-000000000002","role":"authenticated"}';
select lives_ok($$ select public.update_order((select id from reliability_ctx),3,'2030-01-15',
 '[{"product_id":"e2000000-0000-0000-0000-000000000001","quantity":7}]',
 'e3000000-0000-0000-0000-000000000003','new notes','customer instruction') $$,'admin edits acknowledged order');
set local request.jwt.claims='{"sub":"e1000000-0000-0000-0000-000000000003","role":"authenticated"}';
select throws_ok($$ select public.acknowledge_order_change((select id from reliability_ctx),3) $$,
 'P0001','ERR_STALE_REVISION','kitchen cannot acknowledge an unseen newer revision');
select throws_ok($$ select public.acknowledge_order_change((select id from reliability_ctx),null) $$,
 'P0001','ERR_STALE_REVISION','null revision cannot bypass exact acknowledgement');
select lives_ok($$ select public.acknowledge_order_change((select id from reliability_ctx),4) $$,'kitchen acknowledges displayed revision');
select is((select kitchen_seen_revision from public.orders where id=(select id from reliability_ctx)),4,'exact displayed revision is acknowledged');
select * from finish();
rollback;
