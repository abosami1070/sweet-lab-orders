-- Fix order edits, delivery scheduling, request retries, and kitchen acknowledgements.
-- Additive upgrade: apply after the existing migrations. Existing rows are preserved.

-- Unchanged schedules with no added/increased items may retain or reduce an old
-- item even after cutoff, product deactivation, or changes to catalogue rules.
-- New demand and any schedule change must pass today's scheduling constraints.
create or replace function app.assert_order_change(
  p_delivery_date date, p_items jsonb, p_delivery_window_id uuid,
  p_existing_order_id uuid default null
) returns void language plpgsql security definer set search_path = '' as $$
declare
  v_settings public.app_settings;
  v_order public.orders;
  v_window public.delivery_windows;
  v_product public.products;
  v_old public.order_items;
  v_item jsonb;
  v_qty numeric;
  v_capacity numeric;
  v_booked numeric;
  v_same_schedule boolean := false;
  v_new_demand boolean := true;
  v_validate_schedule boolean;
  v_deadline timestamp;
begin
  if p_delivery_date is null then raise exception 'ERR_DATE_REQUIRED'; end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'ERR_ITEMS_REQUIRED';
  end if;
  if jsonb_array_length(p_items) > 100 then raise exception 'ERR_TOO_MANY_ITEMS'; end if;
  if (select count(distinct e->>'product_id') from jsonb_array_elements(p_items) e) <> jsonb_array_length(p_items) then
    raise exception 'ERR_DUPLICATE_PRODUCT';
  end if;

  if p_existing_order_id is not null then
    select * into v_order from public.orders where id = p_existing_order_id;
    if not found then raise exception 'ERR_NOT_FOUND'; end if;
    v_same_schedule := p_delivery_date = v_order.delivery_date
      and p_delivery_window_id is not distinct from v_order.delivery_window_id;
    select exists (
      select 1 from jsonb_array_elements(p_items) e
      left join public.order_items old on old.order_id = p_existing_order_id and old.product_id = (e->>'product_id')::uuid
      where old.id is null or (e->>'quantity')::numeric > old.quantity
    ) into v_new_demand;
  end if;
  v_validate_schedule := not v_same_schedule or v_new_demand;

  if v_validate_schedule then
    select * into v_settings from public.app_settings where id;
    if p_delivery_date < app.riyadh_today() then raise exception 'ERR_DATE_IN_PAST'; end if;
    if p_delivery_date > app.riyadh_today() + v_settings.max_days_ahead then raise exception 'ERR_DATE_TOO_FAR'; end if;
    if exists (select 1 from public.closed_dates where closed_date = p_delivery_date) then raise exception 'ERR_DATE_CLOSED'; end if;
    if p_delivery_date = app.riyadh_today() and app.riyadh_now()::time >= v_settings.same_day_cutoff then
      raise exception 'ERR_CUTOFF_PASSED';
    end if;
    if p_delivery_window_id is not null then
      select * into v_window from public.delivery_windows where id = p_delivery_window_id and is_active;
      if not found then raise exception 'ERR_WINDOW_INVALID'; end if;
      v_deadline := p_delivery_date + v_window.start_time;
      if v_deadline <= app.riyadh_now() then raise exception 'ERR_WINDOW_PASSED'; end if;
    else
      -- Without a delivery window, the promise is delivery before the end of the day.
      v_deadline := (p_delivery_date + 1)::timestamp;
    end if;
  end if;

  perform pg_advisory_xact_lock(hashtext('sweetlab:capacity:' || p_delivery_date::text));
  for v_item in select * from jsonb_array_elements(p_items) loop
    select * into v_product from public.products where id = (v_item->>'product_id')::uuid;
    if not found then raise exception 'ERR_PRODUCT_UNAVAILABLE' using detail = v_item->>'product_id'; end if;
    select * into v_old from public.order_items
      where order_id = p_existing_order_id and product_id = v_product.id;
    v_qty := (v_item->>'quantity')::numeric;
    if v_qty is null or v_qty <= 0 or v_qty::text in ('NaN', 'Infinity', '-Infinity') then
      raise exception 'ERR_QUANTITY_BELOW_MIN' using detail = v_product.id::text;
    end if;
    if v_qty <> round(v_qty, 2) then raise exception 'ERR_QUANTITY_STEP' using detail = v_product.id::text; end if;

    -- Existing quantities keep their original unit and historical catalogue rules.
    if v_old.id is null or v_qty > v_old.quantity or not v_same_schedule then
      if not v_product.is_active then raise exception 'ERR_PRODUCT_UNAVAILABLE' using detail = v_product.id::text; end if;
      if v_old.id is not null and v_qty > v_old.quantity and v_old.unit <> v_product.unit then
        raise exception 'ERR_PRODUCT_UNAVAILABLE' using detail = v_product.id::text;
      end if;
    end if;
    if v_old.id is null or v_qty > v_old.quantity then
      if v_qty < v_product.min_quantity then raise exception 'ERR_QUANTITY_BELOW_MIN' using detail = v_product.id::text; end if;
      if mod(v_qty, v_product.quantity_step) <> 0 then raise exception 'ERR_QUANTITY_STEP' using detail = v_product.id::text; end if;
    end if;
    if v_validate_schedule then
      if p_delivery_date < app.riyadh_today() + v_product.lead_days then
        raise exception 'ERR_LEAD_TIME' using detail = v_product.id::text;
      end if;
      if app.riyadh_now() + make_interval(mins => v_product.prep_minutes) > v_deadline then
        raise exception 'ERR_PREP_TIME' using detail = v_product.id::text;
      end if;
      select coalesce(
        (select max_quantity from public.product_capacity_overrides where product_id = v_product.id and capacity_date = p_delivery_date),
        v_product.daily_capacity
      ) into v_capacity;
      if v_capacity is not null then
        select coalesce(sum(oi.quantity), 0) into v_booked
        from public.order_items oi join public.orders o on o.id = oi.order_id
        where oi.product_id = v_product.id and o.delivery_date = p_delivery_date
          and o.status not in ('rejected', 'cancelled')
          and (p_existing_order_id is null or o.id <> p_existing_order_id);
        if v_booked + v_qty > v_capacity then raise exception 'ERR_CAPACITY_EXCEEDED' using detail = v_product.id::text; end if;
      end if;
    end if;
  end loop;
end $$;
revoke all on function app.assert_order_change(date, jsonb, uuid, uuid) from public, anon, authenticated;

-- Upsert existing items without replacing their historical name or unit snapshots.
create or replace function app.write_items(p_order_id uuid, p_items jsonb)
returns void language plpgsql security definer set search_path = '' as $$
begin
  delete from public.order_items oi where oi.order_id = p_order_id
    and not exists (select 1 from jsonb_array_elements(p_items) e where (e->>'product_id')::uuid = oi.product_id);
  insert into public.order_items (order_id, product_id, quantity, item_notes, product_name_ar, product_name_en, unit)
  select p_order_id, p.id, (e->>'quantity')::numeric, nullif(trim(e->>'notes'), ''), p.name_ar, p.name_en, p.unit
  from jsonb_array_elements(p_items) e join public.products p on p.id = (e->>'product_id')::uuid
  on conflict (order_id, product_id) do update set quantity = excluded.quantity, item_notes = excluded.item_notes;
end $$;

create or replace function public.place_order(
  p_client_request_id  uuid,
  p_delivery_date      date,
  p_items              jsonb,
  p_delivery_window_id uuid default null,
  p_branch_id          uuid default null,
  p_notes              text default null,
  p_customer_id        uuid default null   -- للمشرف عند الطلب نيابة عن عميل
) returns public.orders
language plpgsql security definer set search_path = '' as $$
declare
  v_role     public.app_role := app.user_role();
  v_customer uuid;
  v_order    public.orders;
begin
  if v_role is null then raise exception 'ERR_FORBIDDEN'; end if;
  if p_client_request_id is null then raise exception 'ERR_REQUEST_ID_REQUIRED'; end if;

  if v_role = 'customer' then
    v_customer := app.user_customer_id();
    if p_customer_id is not null and p_customer_id <> v_customer then raise exception 'ERR_FORBIDDEN'; end if;
  elsif v_role in ('admin', 'super_admin') then
    v_customer := p_customer_id;
    if v_customer is null then raise exception 'ERR_CUSTOMER_REQUIRED'; end if;
  else
    raise exception 'ERR_FORBIDDEN';
  end if;

  if not exists (select 1 from public.customers where id = v_customer and is_active) then
    raise exception 'ERR_CUSTOMER_INACTIVE';
  end if;

  -- Serialize identical request IDs before looking up the original or reserving capacity.
  perform pg_advisory_xact_lock(hashtextextended('sweetlab:request:' || v_customer::text || ':' || p_client_request_id::text, 0));

  -- طلب مكرر بنفس المعرف؟ أعد الطلب الأصلي بدل إنشاء نسخة ثانية
  select * into v_order from public.orders
    where customer_id = v_customer and client_request_id = p_client_request_id;
  if found then return v_order; end if;

  if p_branch_id is not null and not exists (
    select 1 from public.customer_branches where id = p_branch_id and customer_id = v_customer and is_active
  ) then raise exception 'ERR_BRANCH_INVALID'; end if;

  if p_delivery_window_id is not null and not exists (
    select 1 from public.delivery_windows where id = p_delivery_window_id and is_active
  ) then raise exception 'ERR_WINDOW_INVALID'; end if;

  perform app.assert_order_change(p_delivery_date, p_items, p_delivery_window_id, null);

  insert into public.orders (customer_id, branch_id, created_by, delivery_date, delivery_window_id,
                             customer_notes, client_request_id)
  values (v_customer, p_branch_id, auth.uid(), p_delivery_date, p_delivery_window_id,
          nullif(trim(p_notes), ''), p_client_request_id)
  on conflict on constraint orders_idempotency do nothing
  returning * into v_order;

  if v_order.id is null then   -- سباق نادر بين طلبين متطابقين
    select * into v_order from public.orders
      where customer_id = v_customer and client_request_id = p_client_request_id;
    return v_order;
  end if;

  perform app.write_items(v_order.id, p_items);

  insert into public.order_events (order_id, actor_id, actor_role, event_type, to_status, changes, revision)
  values (v_order.id, auth.uid(), v_role, 'created', v_order.status,
          jsonb_build_object('items', app.items_snapshot(v_order.id)), v_order.revision);

  return v_order;
end $$;

create or replace function public.update_order(
  p_order_id           uuid,
  p_expected_revision  int,
  p_delivery_date      date,
  p_items              jsonb,
  p_delivery_window_id uuid default null,
  p_notes              text default null,
  p_reason             text default null
) returns public.orders
language plpgsql security definer set search_path = '' as $$
declare
  v_role    public.app_role := app.user_role();
  v_order   public.orders;
  v_before  jsonb;
  v_after   jsonb;
  v_new_status public.order_status;
  v_old_status public.order_status;
begin
  if v_role is null then raise exception 'ERR_FORBIDDEN'; end if;

  select * into v_order from public.orders where id = p_order_id for update;
  if not found then raise exception 'ERR_NOT_FOUND'; end if;

  if v_role = 'customer' then
    if v_order.customer_id is distinct from app.user_customer_id() then raise exception 'ERR_NOT_FOUND'; end if;
    if v_order.status not in ('pending_approval', 'needs_review') then raise exception 'ERR_ORDER_LOCKED'; end if;
  elsif v_role in ('admin', 'super_admin') then
    if v_order.status not in ('pending_approval', 'needs_review', 'awaiting_kitchen', 'acknowledged', 'in_production') then
      raise exception 'ERR_ORDER_LOCKED';
    end if;
  else
    raise exception 'ERR_FORBIDDEN';
  end if;

  if p_expected_revision is null or v_order.revision <> p_expected_revision then raise exception 'ERR_STALE_REVISION'; end if;

  -- تعديل طلب معتمد يتطلب سبباً لأنه سيُنبَّه المعمل
  if v_order.approved_at is not null and coalesce(trim(p_reason), '') = '' then
    raise exception 'ERR_REASON_REQUIRED';
  end if;

  perform app.assert_order_change(p_delivery_date, p_items, p_delivery_window_id, v_order.id);

  v_old_status := v_order.status;
  v_before := jsonb_build_object('delivery_date', v_order.delivery_date,
    'delivery_window_id', v_order.delivery_window_id, 'notes', v_order.customer_notes,
    'items', app.items_snapshot(v_order.id));

  perform app.write_items(v_order.id, p_items);

  -- العميل يعدل بعد "يحتاج مراجعة" → يعود للاعتماد
  v_new_status := case when v_role = 'customer' and v_order.status = 'needs_review'
                       then 'pending_approval'::public.order_status else v_order.status end;

  update public.orders set
    delivery_date      = p_delivery_date,
    delivery_window_id = p_delivery_window_id,
    customer_notes     = nullif(trim(p_notes), ''),
    status             = v_new_status,
    revision           = revision + 1
  where id = v_order.id
  returning * into v_order;

  v_after := jsonb_build_object('delivery_date', v_order.delivery_date,
    'delivery_window_id', v_order.delivery_window_id, 'notes', v_order.customer_notes,
    'items', app.items_snapshot(v_order.id));

  insert into public.order_events (order_id, actor_id, actor_role, event_type, from_status, to_status, reason, changes, revision)
  values (v_order.id, auth.uid(), v_role, 'items_edited', v_old_status, v_new_status,
          nullif(trim(p_reason), ''), jsonb_build_object('before', v_before, 'after', v_after), v_order.revision);

  return v_order;
end $$;


-- Remove the unsafe overload so no caller can acknowledge an unseen revision.
drop function public.acknowledge_order_change(uuid);
create or replace function public.acknowledge_order_change(p_order_id uuid, p_expected_revision int)
returns public.orders
language plpgsql security definer set search_path = '' as $$
declare
  v_role  public.app_role := app.user_role();
  v_order public.orders;
begin
  if v_role is null or v_role not in ('kitchen_staff', 'super_admin') then raise exception 'ERR_FORBIDDEN'; end if;

  select * into v_order from public.orders where id = p_order_id for update;
  if not found or not app.kitchen_visible(v_order.status, v_order.approved_at) then
    raise exception 'ERR_NOT_FOUND';
  end if;
  if p_expected_revision is null or p_expected_revision <> v_order.revision then
    raise exception 'ERR_STALE_REVISION';
  end if;
  if v_order.revision <= v_order.kitchen_seen_revision then return v_order; end if;

  update public.orders set kitchen_seen_revision = p_expected_revision where id = v_order.id returning * into v_order;

  insert into public.order_events (order_id, actor_id, actor_role, event_type, revision)
  values (v_order.id, auth.uid(), v_role, 'change_acknowledged', v_order.revision);

  return v_order;
end $$;


revoke all on function public.acknowledge_order_change(uuid, int) from public, anon;
grant execute on function public.acknowledge_order_change(uuid, int) to authenticated;
revoke all on function app.write_items(uuid, jsonb) from public, anon, authenticated;
-- One row per product and historical unit; rename operations do not split totals.
create or replace view public.production_plan with (security_invoker = true) as
  select o.delivery_date, oi.product_id,
    min(p.name_ar) as product_name_ar, min(p.name_en) as product_name_en, oi.unit,
    sum(oi.quantity) filter (where o.status in ('awaiting_kitchen','acknowledged','in_production','ready','delivered')) as approved_quantity,
    sum(oi.quantity) filter (where o.status in ('pending_approval','needs_review')) as pending_quantity,
    count(distinct o.id) filter (where o.status not in ('rejected','cancelled')) as order_count
  from public.order_items oi
  join public.orders o on o.id = oi.order_id
  join public.products p on p.id = oi.product_id
  where o.status not in ('rejected','cancelled')
  group by o.delivery_date, oi.product_id, oi.unit;

revoke all on public.production_plan from anon;
grant select on public.production_plan to authenticated;
