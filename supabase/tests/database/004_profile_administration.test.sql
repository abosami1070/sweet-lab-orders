-- Profile administration and privileges. Fixtures are rolled back.
begin;
create extension if not exists pgtap with schema extensions;
select plan(16);

insert into public.customers (id, name_ar, name_en)
values ('e0000000-0000-0000-0000-000000000001', 'محل الصلاحيات', 'Authorization shop');
insert into auth.users (id, email, aud, role, raw_app_meta_data, raw_user_meta_data) values
 ('e1000000-0000-0000-0000-000000000001', 'hardening-owner-a@test.local', 'authenticated', 'authenticated',
  '{"role":"super_admin","is_active":true}', '{}'),
 ('e1000000-0000-0000-0000-000000000002', 'hardening-owner-b@test.local', 'authenticated', 'authenticated',
  '{"role":"super_admin","is_active":true}', '{}'),
 ('e1000000-0000-0000-0000-000000000003', 'hardening-admin@test.local', 'authenticated', 'authenticated',
  '{"role":"admin","is_active":true}', '{}'),
 ('e1000000-0000-0000-0000-000000000004', 'hardening-customer@test.local', 'authenticated', 'authenticated',
  '{"role":"customer","customer_id":"e0000000-0000-0000-0000-000000000001","is_active":true}', '{}');

select ok(not has_table_privilege('authenticated', 'public.orders', 'TRUNCATE'),
  'authenticated users cannot truncate orders (RLS does not cover truncate)');
select ok(not has_table_privilege('authenticated', 'public.profiles', 'TRUNCATE'),
  'authenticated users cannot truncate profiles');
select ok(not exists (
  select 1 from pg_tables where schemaname = 'public'
  and (has_table_privilege('authenticated', format('%I.%I', schemaname, tablename), 'TRUNCATE')
    or has_table_privilege('authenticated', format('%I.%I', schemaname, tablename), 'TRIGGER')
    or has_table_privilege('authenticated', format('%I.%I', schemaname, tablename), 'REFERENCES'))
), 'no public table grants destructive or schema privileges to authenticated');
select ok(not has_table_privilege('anon', 'public.orders', 'TRUNCATE'),
  'anonymous users have no truncate privilege');

set local role authenticated;
set local request.jwt.claims = '{"sub":"e1000000-0000-0000-0000-000000000004","role":"authenticated"}';
select throws_ok($$ truncate public.orders cascade $$, '42501', null,
  'direct truncation is rejected');
select throws_ok($$ select public.admin_update_profile('e1000000-0000-0000-0000-000000000004', 'admin', null, true) $$,
  'P0001', 'ERR_FORBIDDEN', 'customers cannot promote themselves');

set local request.jwt.claims = '{"sub":"e1000000-0000-0000-0000-000000000003","role":"authenticated"}';
select throws_ok($$ select public.admin_update_profile('e1000000-0000-0000-0000-000000000002', 'customer', null, false) $$,
  'P0001', 'ERR_FORBIDDEN', 'ordinary admins cannot manage a super admin');
select lives_ok($$ select public.admin_update_profile('e1000000-0000-0000-0000-000000000004', 'customer', 'e0000000-0000-0000-0000-000000000001', false) $$,
  'ordinary admins can disable customer accounts');

set local request.jwt.claims = '{"sub":"e1000000-0000-0000-0000-000000000001","role":"authenticated"}';
select throws_ok($$ select public.admin_update_profile('e1000000-0000-0000-0000-000000000001', 'admin', null, true) $$,
  'P0001', 'ERR_CANNOT_CHANGE_OWN_ROLE', 'super admins cannot demote themselves');
select throws_ok($$ select public.admin_update_profile('e1000000-0000-0000-0000-000000000001', 'super_admin', null, false) $$,
  'P0001', 'ERR_CANNOT_CHANGE_OWN_ROLE', 'super admins cannot disable themselves');
select lives_ok($$ select public.admin_update_profile('e1000000-0000-0000-0000-000000000002', 'admin', null, true) $$,
  'a super admin can demote another while retaining a super admin');
select is((select role::text from public.profiles where id = 'e1000000-0000-0000-0000-000000000002'),
  'admin', 'the changed role is visible immediately');

set local request.jwt.claims = '{"sub":"e1000000-0000-0000-0000-000000000002","role":"authenticated"}';
select throws_ok($$ select public.admin_update_profile('e1000000-0000-0000-0000-000000000001', 'admin', null, true) $$,
  'P0001', 'ERR_FORBIDDEN', 'the demoted actor cannot remove the remaining super admin');

set local request.jwt.claims = '{"sub":"e1000000-0000-0000-0000-000000000001","role":"authenticated"}';
select lives_ok($$ select public.admin_update_profile('e1000000-0000-0000-0000-000000000002', 'admin', null, false) $$,
  'super admin can deactivate an ordinary admin');
set local request.jwt.claims = '{"sub":"e1000000-0000-0000-0000-000000000002","role":"authenticated"}';
select throws_ok($$ select public.admin_update_profile('e1000000-0000-0000-0000-000000000004', 'customer', 'e0000000-0000-0000-0000-000000000001', true) $$,
  'P0001', 'ERR_FORBIDDEN', 'a deactivated actor cannot administer customer accounts');
reset role;
-- Scoped to the two fixture owners so existing accounts do not change the result.
select is((select count(*) from public.profiles where role = 'super_admin' and is_active
    and id in ('e1000000-0000-0000-0000-000000000001', 'e1000000-0000-0000-0000-000000000002')), 1::bigint,
  'one active super admin remains');

select * from finish();
rollback;
