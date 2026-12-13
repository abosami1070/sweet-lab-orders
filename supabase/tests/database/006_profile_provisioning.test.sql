-- Accounts created by the admin API on current Supabase Auth: app_metadata arrives in a second step.
-- Fixtures are rolled back.
begin;
create extension if not exists pgtap with schema extensions;
select plan(9);

insert into public.customers (id, name_ar, name_en)
values ('f0000000-0000-0000-0000-000000000001', 'محل التهيئة', 'Provisioning shop');

-- Step 1 as GoTrue v2.19x does it: the row is inserted with provider data only.
insert into auth.users (id, email, aud, role, raw_app_meta_data, raw_user_meta_data) values
 ('f1000000-0000-0000-0000-000000000001', 'prov-admin@test.local', 'authenticated', 'authenticated',
  '{"provider":"email","providers":["email"]}', '{"full_name":"مشرف التهيئة"}'),
 ('f1000000-0000-0000-0000-000000000002', 'prov-shop@test.local', 'authenticated', 'authenticated',
  '{"provider":"email","providers":["email"]}', '{}'),
 ('f1000000-0000-0000-0000-000000000003', 'prov-noshop@test.local', 'authenticated', 'authenticated',
  '{"provider":"email","providers":["email"]}', '{}'),
 ('f1000000-0000-0000-0000-000000000004', 'prov-touched@test.local', 'authenticated', 'authenticated',
  '{"provider":"email","providers":["email"]}', '{}'),
 ('f1000000-0000-0000-0000-000000000005', 'prov-legacy@test.local', 'authenticated', 'authenticated',
  '{"role":"super_admin","is_active":true}', '{}');

select is((select row(role, is_active)::text from public.profiles where id = 'f1000000-0000-0000-0000-000000000001'),
  '(customer,f)', 'before app_metadata arrives the profile is an inactive customer (cannot sign in)');

-- Step 2: app_metadata written by the admin API.
update auth.users set raw_app_meta_data = raw_app_meta_data || '{"role":"admin","is_active":true}'
 where id = 'f1000000-0000-0000-0000-000000000001';
select is((select row(role, is_active, full_name)::text from public.profiles where id = 'f1000000-0000-0000-0000-000000000001'),
  '(admin,t,"مشرف التهيئة")', 'the role written in the second step completes the profile (active admin, name kept)');

update auth.users set raw_app_meta_data = raw_app_meta_data
  || '{"role":"customer","customer_id":"f0000000-0000-0000-0000-000000000001","is_active":true}'
 where id = 'f1000000-0000-0000-0000-000000000002';
select is((select row(role, customer_id, is_active)::text from public.profiles where id = 'f1000000-0000-0000-0000-000000000002'),
  '(customer,f0000000-0000-0000-0000-000000000001,t)', 'a shop account is linked to its shop and activated');

update auth.users set raw_app_meta_data = raw_app_meta_data || '{"role":"customer","is_active":true}'
 where id = 'f1000000-0000-0000-0000-000000000003';
select is((select is_active from public.profiles where id = 'f1000000-0000-0000-0000-000000000003'),
  false, 'a customer without a shop stays inactive (same rule as on insert)');

-- Later app_metadata edits never change roles: that stays with admin_update_profile.
update auth.users set raw_app_meta_data = raw_app_meta_data || '{"role":"super_admin"}'
 where id = 'f1000000-0000-0000-0000-000000000001';
select is((select role::text from public.profiles where id = 'f1000000-0000-0000-0000-000000000001'),
  'admin', 'a later app_metadata role change does not promote an existing profile');

-- A profile already changed by an administrator before the metadata step is left alone.
alter table public.profiles disable trigger profiles_updated_at;
update public.profiles set updated_at = created_at + interval '1 minute' where id = 'f1000000-0000-0000-0000-000000000004';
alter table public.profiles enable trigger profiles_updated_at;
update auth.users set raw_app_meta_data = raw_app_meta_data || '{"role":"super_admin","is_active":true}'
 where id = 'f1000000-0000-0000-0000-000000000004';
select is((select row(role, is_active)::text from public.profiles where id = 'f1000000-0000-0000-0000-000000000004'),
  '(customer,f)', 'a profile modified after creation is never overwritten from app_metadata');

select is((select row(role, is_active)::text from public.profiles where id = 'f1000000-0000-0000-0000-000000000005'),
  '(super_admin,t)', 'older Auth versions (metadata present on insert) keep working');

select ok(not has_function_privilege('authenticated', 'app.complete_provisioned_profile()', 'EXECUTE'),
  'signed-in users cannot call the provisioning function');
select ok(not has_function_privilege('anon', 'app.complete_provisioned_profile()', 'EXECUTE'),
  'anonymous users cannot call the provisioning function');

select * from finish();
rollback;
