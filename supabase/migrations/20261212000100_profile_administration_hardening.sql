-- =====================================================================
-- Sweet Lab Orders — 0006: Profile administration and table privilege hardening.
-- Additive migration. No rows are deleted or rewritten.
-- =====================================================================

-- Supabase's broad default table grants can include privileges which RLS does
-- not protect. Application roles never need TRUNCATE, REFERENCES or TRIGGER.
-- Revoke them explicitly rather than relying on API endpoint availability.
revoke truncate, references, trigger on
  public.customers, public.customer_branches, public.profiles,
  public.product_categories, public.products, public.product_capacity_overrides,
  public.closed_dates, public.delivery_windows, public.app_settings,
  public.orders, public.order_items, public.order_events
from anon, authenticated;

alter default privileges in schema public
  revoke truncate, references, trigger on tables from anon, authenticated;

create or replace function public.admin_update_profile(
  p_user_id     uuid,
  p_role        public.app_role,
  p_customer_id uuid,
  p_is_active   boolean,
  p_full_name   text default null
) returns public.profiles
language plpgsql security definer set search_path = '' as $$
declare
  v_actor_role public.app_role;
  v_target     public.profiles;
  v_result     public.profiles;
begin
  -- Serialize profile administration before reading the actor's current role.
  -- Otherwise two super admins can each demote the other after both saw the old
  -- active-admin count. Re-reading after the lock also rejects the waiting actor
  -- if the preceding transaction revoked their authority.
  perform pg_advisory_xact_lock(hashtextextended('sweetlab:profile-administration', 0));
  select p.role into v_actor_role from public.profiles p
    where p.id = auth.uid() and p.is_active for update;
  -- Locking the actor row also makes a stale REPEATABLE READ transaction fail
  -- with a serialization error instead of using a revoked role snapshot.
  if v_actor_role is null or v_actor_role not in ('admin', 'super_admin') then
    raise exception 'ERR_FORBIDDEN';
  end if;

  select * into v_target from public.profiles where id = p_user_id for update;
  if not found then raise exception 'ERR_NOT_FOUND'; end if;

  if v_actor_role = 'admin' and (
       p_role <> 'customer' or v_target.role <> 'customer'
  ) then
    raise exception 'ERR_FORBIDDEN';   -- المشرف لا يدير حسابات الموظفين
  end if;

  if p_user_id = auth.uid() and (p_role <> v_target.role or not p_is_active) then
    raise exception 'ERR_CANNOT_CHANGE_OWN_ROLE';
  end if;

  if v_target.role = 'super_admin' and (p_role <> 'super_admin' or not p_is_active)
     and (select count(*) from public.profiles where role = 'super_admin' and is_active) <= 1 then
    raise exception 'ERR_LAST_SUPER_ADMIN';
  end if;

  if p_role = 'customer' and p_is_active and p_customer_id is null then
    raise exception 'ERR_CUSTOMER_REQUIRED';
  end if;

  update public.profiles set
    role        = p_role,
    customer_id = case when p_role = 'customer' then p_customer_id end,
    is_active   = p_is_active,
    full_name   = coalesce(nullif(trim(p_full_name), ''), full_name)
  where id = p_user_id
  returning * into v_result;

  return v_result;
end $$;

revoke all on function public.admin_update_profile(uuid, public.app_role, uuid, boolean, text) from public, anon;
grant execute on function public.admin_update_profile(uuid, public.app_role, uuid, boolean, text) to authenticated;
