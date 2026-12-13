-- =====================================================================
-- Sweet Lab Orders — 0007: Daily operations (phase 3)
-- Additive upgrade: apply after 20261212000100_profile_administration_hardening.sql.
-- Earlier migrations are untouched. No data is rewritten.
--
-- 1) public.capacity_remaining(date, order): what an order may still book per product on a
--    delivery day. Same formula as app.assert_order_change, so the number shown is the number
--    the database accepts (capacity − quantities booked by other open orders on that day).
--    Customers get the remaining quantity only; staff also get the capacity.
-- 2) public.capacity_overview(from, to, product): staff view of capacity, booked quantity,
--    remaining quantity and open orders per day and product (warnings and planning).
-- 3) A product's unit is frozen once it has been ordered. Booked quantities are summed in one
--    unit; a different unit needs a new product (retire the old one). Raises ERR_UNIT_LOCKED.
-- =====================================================================

create or replace function public.capacity_remaining(
  p_delivery_date date,
  p_exclude_order uuid default null
) returns table (product_id uuid, capacity numeric, remaining numeric)
language plpgsql stable security definer set search_path = '' as $$
declare
  v_role public.app_role := app.user_role();
  v_exclude uuid := p_exclude_order;
begin
  if v_role is null then raise exception 'ERR_FORBIDDEN'; end if;
  if p_delivery_date is null then raise exception 'ERR_DATE_REQUIRED'; end if;
  -- A customer may only exclude an order of their own shop (editing it); never probe others.
  if v_role = 'customer' and v_exclude is not null and not exists (
    select 1 from public.orders o where o.id = v_exclude and o.customer_id = app.user_customer_id()
  ) then
    v_exclude := null;
  end if;

  return query
  with cap as (
    select p.id, coalesce(o.max_quantity, p.daily_capacity) as capacity
    from public.products p
    left join public.product_capacity_overrides o on o.product_id = p.id and o.capacity_date = p_delivery_date
    where coalesce(o.max_quantity, p.daily_capacity) is not null
  ), booked as (
    select oi.product_id, sum(oi.quantity) as qty
    from public.order_items oi join public.orders ord on ord.id = oi.order_id
    where ord.delivery_date = p_delivery_date
      and ord.status not in ('rejected', 'cancelled')
      and (v_exclude is null or ord.id <> v_exclude)
    group by oi.product_id
  )
  select cap.id,
         case when v_role = 'customer' then null else cap.capacity end,
         greatest(cap.capacity - coalesce(booked.qty, 0), 0)
  from cap left join booked on booked.product_id = cap.id;
end $$;

create or replace function public.capacity_overview(
  p_from date,
  p_to date,
  p_product_id uuid default null
) returns table (
  delivery_date date, product_id uuid, capacity numeric, has_override boolean,
  booked numeric, remaining numeric, open_orders bigint
)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not app.is_staff() then raise exception 'ERR_FORBIDDEN'; end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 92 then
    raise exception 'ERR_DATE_RANGE';
  end if;

  return query
  with days as (
    select d::date as day from generate_series(p_from, p_to, interval '1 day') d
  ), booked as (
    select ord.delivery_date as day, oi.product_id, sum(oi.quantity) as qty, count(distinct ord.id) as orders
    from public.order_items oi join public.orders ord on ord.id = oi.order_id
    where ord.delivery_date between p_from and p_to
      and ord.status not in ('rejected', 'cancelled')
      and (p_product_id is null or oi.product_id = p_product_id)
    group by 1, 2
  ), grid as (
    select days.day, p.id as product_id, p.daily_capacity, o.max_quantity
    from days cross join public.products p
    left join public.product_capacity_overrides o on o.product_id = p.id and o.capacity_date = days.day
    where (p_product_id is null or p.id = p_product_id)
  )
  select g.day, g.product_id,
         coalesce(g.max_quantity, g.daily_capacity),
         g.max_quantity is not null,
         coalesce(b.qty, 0),
         case when coalesce(g.max_quantity, g.daily_capacity) is null then null
              else greatest(coalesce(g.max_quantity, g.daily_capacity) - coalesce(b.qty, 0), 0) end,
         coalesce(b.orders, 0)
  from grid g left join booked b on b.day = g.day and b.product_id = g.product_id
  where b.qty is not null or g.max_quantity is not null or g.daily_capacity is not null
  order by g.day, g.product_id;
end $$;

create or replace function app.freeze_ordered_unit()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.unit is distinct from old.unit
     and exists (select 1 from public.order_items where product_id = old.id) then
    raise exception 'ERR_UNIT_LOCKED' using detail = old.id::text;
  end if;
  return new;
end $$;
revoke all on function app.freeze_ordered_unit() from public, anon, authenticated;

drop trigger if exists products_unit_frozen on public.products;
create trigger products_unit_frozen
  before update of unit on public.products
  for each row execute function app.freeze_ordered_unit();

revoke all on function public.capacity_remaining(date, uuid) from public, anon;
revoke all on function public.capacity_overview(date, date, uuid) from public, anon;
grant execute on function public.capacity_remaining(date, uuid) to authenticated;
grant execute on function public.capacity_overview(date, date, uuid) to authenticated;
