-- Production-like state on the 0003 schema: one super admin, one customer user, one shop,
-- one product, one order pending approval and one approved order (awaiting kitchen), revision 1.
insert into public.customers (id, name_ar, name_en) values ('a0000000-0000-0000-0000-000000000001', 'محل تجريبي', 'Pilot shop');
insert into auth.users (id, email, aud, role, raw_app_meta_data, raw_user_meta_data) values
 ('a1000000-0000-0000-0000-000000000001', 'owner@pilot.test', 'authenticated', 'authenticated', '{"role":"super_admin","is_active":true}', '{}'),
 ('a1000000-0000-0000-0000-000000000002', 'shop@pilot.test', 'authenticated', 'authenticated',
  '{"role":"customer","customer_id":"a0000000-0000-0000-0000-000000000001","is_active":true}', '{}');
insert into public.products (id, name_ar, name_en, min_quantity, quantity_step, daily_capacity)
values ('a2000000-0000-0000-0000-000000000001', 'كيك', 'Cake', 1, 1, 50);
set role authenticated;
set request.jwt.claims = '{"sub":"a1000000-0000-0000-0000-000000000002","role":"authenticated"}';
select public.place_order('a4000000-0000-0000-0000-000000000001', app.riyadh_today() + 2,
  '[{"product_id":"a2000000-0000-0000-0000-000000000001","quantity":3}]');
select public.place_order('a4000000-0000-0000-0000-000000000002', app.riyadh_today() + 3,
  '[{"product_id":"a2000000-0000-0000-0000-000000000001","quantity":4}]');
set request.jwt.claims = '{"sub":"a1000000-0000-0000-0000-000000000001","role":"authenticated"}';
select public.transition_order((select id from public.orders where client_request_id = 'a4000000-0000-0000-0000-000000000002'), 'awaiting_kitchen');
reset role;
select status, revision, kitchen_seen_revision from public.orders order by order_number;
