-- Exercise pre-existing orders through the upgraded functions (0004–0006).
begin;
create table _r(step text, ok boolean, detail text);
grant all on _r to authenticated;
set local role authenticated;
-- the existing approved order reaches the kitchen and can be received with its displayed revision
set local request.jwt.claims = '{"sub":"a1000000-0000-0000-0000-000000000001","role":"authenticated"}';
insert into _r select 'super admin approves pre-upgrade pending order (rev 1)', status = 'awaiting_kitchen', status::text
  from public.transition_order((select id from public.orders where client_request_id='a4000000-0000-0000-0000-000000000001'), 'awaiting_kitchen', null, 1);
insert into _r select 'kitchen-stage receipt of pre-upgrade approved order (rev 1)', status = 'acknowledged' and kitchen_seen_revision = 1, status||'/'||kitchen_seen_revision
  from public.transition_order((select id from public.orders where client_request_id='a4000000-0000-0000-0000-000000000002'), 'acknowledged', null, 1);
insert into _r select 'admin edit of received order needs reason and bumps revision', revision = 2, revision::text
  from public.update_order((select id from public.orders where client_request_id='a4000000-0000-0000-0000-000000000002'), 1, app.riyadh_today() + 3,
    '[{"product_id":"a2000000-0000-0000-0000-000000000001","quantity":5}]', null, null, 'shop called');
insert into _r select 'kitchen confirms seeing revision 2', kitchen_seen_revision = 2, kitchen_seen_revision::text
  from public.acknowledge_order_change((select id from public.orders where client_request_id='a4000000-0000-0000-0000-000000000002'), 2);
insert into _r select 'pre-upgrade order continues to delivered', status = 'delivered', status::text from (
  select public.transition_order(id, 'in_production', null, 2) from public.orders where client_request_id='a4000000-0000-0000-0000-000000000002') x,
  lateral (select (public.transition_order((select id from public.orders where client_request_id='a4000000-0000-0000-0000-000000000002'), 'ready', null, 2))) y,
  lateral public.transition_order((select id from public.orders where client_request_id='a4000000-0000-0000-0000-000000000002'), 'delivered', null, 2);
-- customer still sees only own orders; history preserved
set local request.jwt.claims = '{"sub":"a1000000-0000-0000-0000-000000000002","role":"authenticated"}';
insert into _r select 'customer still sees both own orders', count(*) = 2, count(*)::text from public.orders;
insert into _r select 'history keeps pre-upgrade events', count(*) >= 6, count(*)::text from public.order_events;
insert into _r select 'item snapshot name kept', bool_and(product_name_ar = 'كيك'), string_agg(product_name_ar, ',') from public.order_items;
reset role;
select (case when ok then 'PASS ' else 'FAIL ' end) || step || ' [' || detail || ']' from _r;
rollback;
