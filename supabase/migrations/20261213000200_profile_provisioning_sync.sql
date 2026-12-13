-- =====================================================================
-- Sweet Lab Orders — 0008: إكمال الملف الشخصي عند إنشاء الحساب من الإدارة
--
-- المشكلة (ظهرت على Supabase Auth الحديث v2.19x): auth.admin.createUser يُدخل صف
-- auth.users أولًا ثم يكتب app_metadata (الدور والمحل والتفعيل) بتحديث لاحق.
-- تريغر on_auth_user_created يعمل عند الإدخال فلا يرى الدور، فيُنشأ الملف عميلًا
-- غير مفعّل — فلا يستطيع المشرف أو المعمل أو المحل الجديد الدخول.
--
-- الحل: عند أول ظهور لمفتاح role في app_metadata فقط، وبشرط أن الملف ما زال
-- بالقيم الافتراضية ولم يُعدَّل منذ إنشائه، يُكمل الملف بنفس قواعد handle_new_user.
-- أي تغيير لاحق للدور يبقى عبر admin_update_profile فقط؛ هذا التريغر لا يغيّر
-- ملفًا سبق تفعيله أو تعديله. app_metadata لا يكتبه إلا مفتاح الخدمة.
-- =====================================================================

create or replace function app.complete_provisioned_profile()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_role     public.app_role;
  v_customer uuid;
begin
  -- فقط الانتقال من "بلا دور" إلى "بدور" (خطوة الإنشاء الثانية)، لا أي تعديل لاحق
  if coalesce(old.raw_app_meta_data, '{}'::jsonb) ? 'role'
     or not (coalesce(new.raw_app_meta_data, '{}'::jsonb) ? 'role') then
    return new;
  end if;

  v_role     := coalesce(nullif(new.raw_app_meta_data->>'role', '')::public.app_role, 'customer');
  v_customer := nullif(new.raw_app_meta_data->>'customer_id', '')::uuid;
  if v_role <> 'customer' then v_customer := null; end if;

  update public.profiles p
     set role        = v_role,
         customer_id = v_customer,
         is_active   = coalesce((new.raw_app_meta_data->>'is_active')::boolean, false)
                       and (v_role <> 'customer' or v_customer is not null),
         full_name   = case when p.full_name = '' then coalesce(new.raw_user_meta_data->>'full_name', '') else p.full_name end
   where p.id = new.id
     -- الملف ما زال كما أنشأه on_auth_user_created ولم يلمسه أحد
     and p.role = 'customer' and p.customer_id is null and not p.is_active
     and p.updated_at = p.created_at;

  return new;
end $$;

revoke all on function app.complete_provisioned_profile() from public;

create trigger on_auth_user_provisioned
  after update of raw_app_meta_data on auth.users
  for each row execute function app.complete_provisioned_profile();
