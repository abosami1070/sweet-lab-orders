-- =====================================================================
-- Sweet Lab Orders — 0005: Stabilization fixes for 0.2.1
-- Additive upgrade: apply after 20261110191000_order_reliability_fixes.sql.
-- Earlier migrations are untouched. Existing rows are preserved; no data rewrite.
--
-- 1) Editing an order re-validates lead time, preparation time and capacity only for
--    items with new demand (added or increased). Untouched items are no longer rejected
--    because another item was added. Moving the date/window still re-validates every item.
-- 2) A changed quantity (added, increased or reduced) must respect the product's current
--    minimum and step when its unit is unchanged. Untouched quantities keep historical rules.
-- 3) Malformed item payloads return translated ERR_* codes instead of raw cast errors.
-- 4) An edit reason is required only while the kitchen is working on the order
--    (awaiting_kitchen / acknowledged / in_production). A customer can edit an order that
--    was approved earlier and then returned for review, without a hidden reason field.
-- 5) An edit that changes nothing is rejected (ERR_NO_CHANGES) so the kitchen is never
--    asked to acknowledge an empty change.
-- 6) Approval (-> awaiting_kitchen) and kitchen receipt (-> acknowledged) must name the
--    revision the person saw. Receipt records exactly that revision as seen.
-- =====================================================================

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
  v_product_id uuid;
  v_qty numeric;
  v_capacity numeric;
  v_booked numeric;
  v_same_schedule boolean := false;
  v_new_demand boolean := true;
  v_validate_schedule boolean;
  v_item_new_demand boolean;
  v_item_changed boolean;
  v_deadline timestamp;
begin
  if p_delivery_date is null then raise exception 'ERR_DATE_REQUIRED'; end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'ERR_ITEMS_REQUIRED';
  end if;
  if jsonb_array_length(p_items) > 100 then raise exception 'ERR_TOO_MANY_ITEMS'; end if;

  -- Structural validation before any cast, so bad payloads get a translated error.
  for v_item in select * from jsonb_array_elements(p_items) loop
    if jsonb_typeof(v_item) <> 'object'
       or coalesce(jsonb_typeof(v_item->'product_id'), '') <> 'string'
       or (v_item->>'product_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'ERR_PRODUCT_UNAVAILABLE';
    end if;
    if coalesce(jsonb_typeof(v_item->'quantity'), '') not in ('number', 'string')
       or (v_item->>'quantity') !~ '^[0-9]{1,10}(\.[0-9]+)?$' then
      raise exception 'ERR_QUANTITY_BELOW_MIN' using detail = lower(v_item->>'product_id');
    end if;
  end loop;
  if (select count(distinct (e->>'product_id')::uuid) from jsonb_array_elements(p_items) e) <> jsonb_array_length(p_items) then
    raise exception 'ERR_DUPLICATE_PRODUCT';
  end if;

  if p_existing_order_id is not null then
    select * into v_order from public.orders where id = p_existing_order_id;
    if not found then raise exception 'ERR_NOT_FOUND'; end if;
    v_same_schedule := p_delivery_date = v_order.delivery_date
      and p_delivery_window_id is not distinct from v_order.delivery_window_id;
    select exists (
      select 1 from jsonb_array_elements(p_items) e
      left join public.order_items old
        on old.order_id = p_existing_order_id and old.product_id = (e->>'product_id')::uuid
      where old.id is null or (e->>'quantity')::numeric > old.quantity
    ) into v_new_demand;
  end if;
  v_validate_schedule := not v_same_schedule or v_new_demand;

  -- Day-level rules apply whenever the order books something new on this schedule.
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

  -- Serializes capacity checks for the same delivery day across concurrent sessions.
  perform pg_advisory_xact_lock(hashtext('sweetlab:capacity:' || p_delivery_date::text));

  for v_item in select * from jsonb_array_elements(p_items) loop
    v_product_id := (v_item->>'product_id')::uuid;
    v_qty := (v_item->>'quantity')::numeric;

    select * into v_product from public.products where id = v_product_id;
    if not found then raise exception 'ERR_PRODUCT_UNAVAILABLE' using detail = v_product_id::text; end if;
    select * into v_old from public.order_items
      where order_id = p_existing_order_id and product_id = v_product_id;

    if v_qty <= 0 then raise exception 'ERR_QUANTITY_BELOW_MIN' using detail = v_product_id::text; end if;
    if v_qty <> round(v_qty, 2) then raise exception 'ERR_QUANTITY_STEP' using detail = v_product_id::text; end if;

    v_item_new_demand := v_old.id is null or v_qty > v_old.quantity;
    v_item_changed := v_old.id is null or v_qty <> v_old.quantity;

    -- New demand, or re-booking on another schedule, needs an orderable product in the same unit.
    if v_item_new_demand or not v_same_schedule then
      if not v_product.is_active then raise exception 'ERR_PRODUCT_UNAVAILABLE' using detail = v_product_id::text; end if;
      if v_old.id is not null and v_item_new_demand and v_old.unit <> v_product.unit then
        raise exception 'ERR_PRODUCT_UNAVAILABLE' using detail = v_product_id::text;
      end if;
    end if;

    -- Any changed quantity follows today's min/step when the unit still means the same thing.
    -- When the catalogue unit changed, only a reduction can reach here; it cannot be compared.
    if v_item_changed and (v_old.id is null or v_old.unit = v_product.unit) then
      if v_qty < v_product.min_quantity then raise exception 'ERR_QUANTITY_BELOW_MIN' using detail = v_product_id::text; end if;
      if mod(v_qty, v_product.quantity_step) <> 0 then raise exception 'ERR_QUANTITY_STEP' using detail = v_product_id::text; end if;
    end if;

    -- Timing and capacity: for new demand, or for every item when the schedule moves.
    if v_validate_schedule and (v_item_new_demand or not v_same_schedule) then
      if p_delivery_date < app.riyadh_today() + v_product.lead_days then
        raise exception 'ERR_LEAD_TIME' using detail = v_product_id::text;
      end if;
      if app.riyadh_now() + make_interval(mins => v_product.prep_minutes) > v_deadline then
        raise exception 'ERR_PREP_TIME' using detail = v_product_id::text;
      end if;
      select coalesce(
        (select max_quantity from public.product_capacity_overrides
          where product_id = v_product_id and capacity_date = p_delivery_date),
        v_product.daily_capacity
      ) into v_capacity;
      if v_capacity is not null then
        select coalesce(sum(oi.quantity), 0) into v_booked
        from public.order_items oi join public.orders o on o.id = oi.order_id
        where oi.product_id = v_product_id and o.delivery_date = p_delivery_date
          and o.status not in ('rejected', 'cancelled')
          and (p_existing_order_id is null or o.id <> p_existing_order_id);
        if v_booked + v_qty > v_capacity then
          raise exception 'ERR_CAPACITY_EXCEEDED' using detail = v_product_id::text;
        end if;
      end if;
    end if;
  end loop;
end $$;
revoke all on function app.assert_order_change(date, jsonb, uuid, uuid) from public, anon, authenticated;

-- Deterministic order for equal English names, so before/after comparisons are stable.
create or replace function app.items_snapshot(p_order_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'product_id', product_id, 'name_ar', product_name_ar, 'name_en', product_name_en,
    'quantity', quantity, 'notes', item_notes) order by product_name_en, product_id), '[]'::jsonb)
  from public.order_items where order_id = p_order_id
$$;
revoke all on function app.items_snapshot(uuid) from public, anon, authenticated;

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

  -- The kitchen is alerted only while it holds the order, so the reason is required then.
  if v_order.status in ('awaiting_kitchen', 'acknowledged', 'in_production') and coalesce(trim(p_reason), '') = '' then
    raise exception 'ERR_REASON_REQUIRED';
  end if;

  perform app.assert_order_change(p_delivery_date, p_items, p_delivery_window_id, v_order.id);

  v_old_status := v_order.status;
  v_before := jsonb_build_object('delivery_date', v_order.delivery_date,
    'delivery_window_id', v_order.delivery_window_id, 'notes', v_order.customer_notes,
    'items', app.items_snapshot(v_order.id));

  perform app.write_items(v_order.id, p_items);

  v_after := jsonb_build_object('delivery_date', p_delivery_date,
    'delivery_window_id', p_delivery_window_id, 'notes', nullif(trim(p_notes), ''),
    'items', app.items_snapshot(v_order.id));
  -- Raising here also rolls back the item rewrite above.
  if v_after = v_before then raise exception 'ERR_NO_CHANGES'; end if;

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

  insert into public.order_events (order_id, actor_id, actor_role, event_type, from_status, to_status, reason, changes, revision)
  values (v_order.id, auth.uid(), v_role, 'items_edited', v_old_status, v_new_status,
          nullif(trim(p_reason), ''), jsonb_build_object('before', v_before, 'after', v_after), v_order.revision);

  return v_order;
end $$;

create or replace function public.transition_order(
  p_order_id          uuid,
  p_to                public.order_status,
  p_reason            text default null,
  p_expected_revision int  default null
) returns public.orders
language plpgsql security definer set search_path = '' as $$
declare
  v_role     public.app_role := app.user_role();
  v_order    public.orders;
  v_from     public.order_status;
  v_is_owner boolean;
begin
  if v_role is null then raise exception 'ERR_FORBIDDEN'; end if;

  select * into v_order from public.orders where id = p_order_id for update;
  if not found then raise exception 'ERR_NOT_FOUND'; end if;

  v_is_owner := v_role = 'customer' and v_order.customer_id = app.user_customer_id();

  -- لا يكشف وجود طلب لا يحق للمستخدم رؤيته
  if v_role = 'customer' and not v_is_owner then raise exception 'ERR_NOT_FOUND'; end if;
  if v_role = 'kitchen_staff' and not app.kitchen_visible(v_order.status, v_order.approved_at) then
    raise exception 'ERR_NOT_FOUND';
  end if;

  v_from := v_order.status;
  if not app.allowed_transition(v_role, v_from, p_to, v_is_owner) then
    raise exception 'ERR_TRANSITION_NOT_ALLOWED';
  end if;

  -- Approval and kitchen receipt confirm a specific version, so it must be named.
  if p_expected_revision is null and p_to in ('awaiting_kitchen', 'acknowledged') then
    raise exception 'ERR_STALE_REVISION';
  end if;
  if p_expected_revision is not null and v_order.revision <> p_expected_revision then
    raise exception 'ERR_STALE_REVISION';
  end if;

  if app.transition_requires_reason(p_to, v_from) and coalesce(trim(p_reason), '') = '' then
    raise exception 'ERR_REASON_REQUIRED';
  end if;

  -- المعمل لا يتقدم بطلب عُدّل بعد استلامه قبل أن يؤكد اطلاعه على التعديل
  if v_role in ('kitchen_staff', 'super_admin')
     and v_from in ('acknowledged', 'in_production', 'ready')
     and v_order.revision > v_order.kitchen_seen_revision
     and p_to <> 'cancelled' then
    raise exception 'ERR_CHANGE_NOT_ACKNOWLEDGED';
  end if;

  update public.orders set
    status                = p_to,
    approved_by           = case when p_to = 'awaiting_kitchen' then auth.uid() else approved_by end,
    approved_at           = case when p_to = 'awaiting_kitchen' then now() else approved_at end,
    acknowledged_by       = case when p_to = 'acknowledged' then auth.uid() else acknowledged_by end,
    acknowledged_at       = case when p_to = 'acknowledged' then now() else acknowledged_at end,
    kitchen_seen_revision = case when p_to = 'acknowledged' then p_expected_revision else kitchen_seen_revision end,
    production_started_at = case when p_to = 'in_production' then now() else production_started_at end,
    ready_at              = case when p_to = 'ready' then now() else ready_at end,
    delivered_by          = case when p_to = 'delivered' then auth.uid() else delivered_by end,
    delivered_at          = case when p_to = 'delivered' then now() else delivered_at end,
    closed_reason         = case when p_to in ('rejected', 'cancelled', 'needs_review')
                                 then nullif(trim(p_reason), '') else closed_reason end
  where id = v_order.id
  returning * into v_order;

  insert into public.order_events (order_id, actor_id, actor_role, event_type, from_status, to_status, reason, revision)
  values (v_order.id, auth.uid(), v_role, 'status_changed', v_from, p_to, nullif(trim(p_reason), ''), v_order.revision);

  return v_order;
end $$;

-- create or replace keeps existing grants; restate them so this file is self-describing.
revoke all on function public.update_order(uuid, int, date, jsonb, uuid, text, text) from public, anon;
revoke all on function public.transition_order(uuid, public.order_status, text, int) from public, anon;
grant execute on function public.update_order(uuid, int, date, jsonb, uuid, text, text) to authenticated;
grant execute on function public.transition_order(uuid, public.order_status, text, int) to authenticated;
