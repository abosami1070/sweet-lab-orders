import 'server-only';
import { createClient } from '@/lib/supabase/server';
import type { OrderStatus, ProductUnit } from '@/types/app';
import { selectAll } from '@/lib/paged';
import { riyadhToday } from '@/lib/format';

// ===== أنواع مشتركة لشاشات الطلبات =====

export type OrderItem = {
  product_id: string;
  quantity: number;
  item_notes: string | null;
  product_name_ar: string;
  product_name_en: string;
  unit: ProductUnit;
};

export type OrderRow = {
  id: string;
  order_number: number;
  customer_id: string;
  branch_id: string | null;
  delivery_date: string;
  delivery_window_id: string | null;
  status: OrderStatus;
  customer_notes: string | null;
  closed_reason: string | null;
  revision: number;
  kitchen_seen_revision: number;
  approved_at: string | null;
  created_at: string;
  updated_at: string;
  customer: { name_ar: string; name_en: string; contact_name: string | null; phone: string | null } | null;
  branch: { name_ar: string; name_en: string; address: string | null; phone: string | null } | null;
  window: { label_ar: string; label_en: string; start_time: string; end_time: string } | null;
  order_items: OrderItem[];
};

export type OrderEvent = {
  id: number;
  actor_role: string | null;
  event_type: 'created' | 'status_changed' | 'items_edited' | 'change_acknowledged' | 'note';
  from_status: OrderStatus | null;
  to_status: OrderStatus | null;
  reason: string | null;
  changes: Record<string, unknown> | null;
  revision: number;
  created_at: string;
};

export const ORDER_SELECT = `
  id, order_number, customer_id, branch_id, delivery_date, delivery_window_id, status,
  customer_notes, closed_reason, revision, kitchen_seen_revision, approved_at, created_at, updated_at,
  customer:customers(name_ar, name_en, contact_name, phone),
  branch:customer_branches(name_ar, name_en, address, phone),
  window:delivery_windows(label_ar, label_en, start_time, end_time),
  order_items(product_id, quantity, item_notes, product_name_ar, product_name_en, unit)
`;

// الطلب الواحد مع سجله. RLS تحدد إن كان المستخدم يراه أصلاً
export async function getOrder(id: string) {
  const supabase = await createClient();
  const [orderResult, eventResult] = await Promise.all([
    supabase.from('orders').select(ORDER_SELECT).eq('id', id).maybeSingle(),
    supabase
      .from('order_events')
      .select('id, actor_role, event_type, from_status, to_status, reason, changes, revision, created_at')
      .eq('order_id', id)
      .order('created_at', { ascending: false })
  ]);
  if (orderResult.error || eventResult.error) throw new Error('ERR_DATA_LOAD');
  return { order: (orderResult.data as unknown as OrderRow) ?? null, events: (eventResult.data ?? []) as OrderEvent[] };
}

// ===== بيانات نموذج الطلب =====

export type CatalogProduct = {
  id: string;
  category_id: string | null;
  name_ar: string;
  name_en: string;
  description_ar: string | null;
  description_en: string | null;
  unit: ProductUnit;
  min_quantity: number;
  quantity_step: number;
  lead_days: number;
  daily_capacity: number | null;
  is_active: boolean;
  // Existing rows keep the name and unit that were captured when ordered.
  existing_quantity?: number;
  // The catalogue unit changed after ordering: the saved quantity can only be kept or reduced.
  unit_changed?: boolean;
};

export type OrderFormData = {
  products: CatalogProduct[];
  categories: { id: string; name_ar: string; name_en: string }[];
  // An edited order keeps its current window even if it was deactivated later (is_active=false).
  windows: { id: string; label_ar: string; label_en: string; start_time: string; end_time: string; is_active: boolean }[];
  branches: { id: string; name_ar: string; name_en: string; address: string | null; phone: string | null }[];
  closedDates: { date: string; reason_ar: string | null; reason_en: string | null }[];
  cutoff: string;
  maxDaysAhead: number;
};

export async function getOrderFormData(
  customerId: string,
  existingItems: OrderItem[] = [],
  existingWindowId: string | null = null
): Promise<OrderFormData> {
  const supabase = await createClient();
  const existingIds = existingItems.map((i) => i.product_id);
  const productColumns = 'id, category_id, name_ar, name_en, description_ar, description_en, unit, min_quantity, quantity_step, lead_days, daily_capacity, is_active';
  const windowId = existingWindowId && /^[0-9a-f-]{36}$/i.test(existingWindowId) ? existingWindowId : null;
  // Every picker list is read page by page with a stable order: nothing disappears past the API row limit.
  const [products, categories, windows, branches, closed, settings] = await Promise.all([
    selectAll<CatalogProduct>((from, to) => {
      const q = supabase.from('products').select(productColumns);
      return (existingIds.length ? q.or(`is_active.eq.true,id.in.(${existingIds.join(',')})`) : q.eq('is_active', true))
        .order('sort_order').order('name_ar').order('id').range(from, to);
    }),
    selectAll<{ id: string; name_ar: string; name_en: string }>((from, to) =>
      supabase.from('product_categories').select('id, name_ar, name_en').eq('is_active', true).order('sort_order').order('id').range(from, to)),
    selectAll<OrderFormData['windows'][number]>((from, to) => {
      const q = supabase.from('delivery_windows').select('id, label_ar, label_en, start_time, end_time, is_active');
      return (windowId ? q.or(`is_active.eq.true,id.eq.${windowId}`) : q.eq('is_active', true))
        .order('sort_order').order('start_time').order('id').range(from, to);
    }),
    selectAll<OrderFormData['branches'][number]>((from, to) =>
      supabase.from('customer_branches').select('id, name_ar, name_en, address, phone').eq('customer_id', customerId).eq('is_active', true)
        .order('name_ar').order('id').range(from, to)),
    // Past closures cannot affect a new delivery date; only today onwards is needed.
    selectAll<{ closed_date: string; reason_ar: string | null; reason_en: string | null }>((from, to) =>
      supabase.from('closed_dates').select('closed_date, reason_ar, reason_en').gte('closed_date', riyadhToday()).order('closed_date').range(from, to)),
    supabase.from('app_settings').select('same_day_cutoff, max_days_ahead').maybeSingle()
  ]).catch(() => { throw new Error('ERR_DATA_LOAD'); });
  if (settings.error || !settings.data) throw new Error('ERR_DATA_LOAD');
  const oldItems = new Map(existingItems.map((i) => [i.product_id, i]));
  // Missing existing products are an error, never a reason to silently delete an order row.
  if (existingIds.some((id) => !products.some((p) => p.id === id))) {
    throw new Error('ERR_DATA_LOAD');
  }
  return {
    products: products.map((p) => {
      const old = oldItems.get(p.id);
      return {
        ...p,
        name_ar: old?.product_name_ar ?? p.name_ar,
        name_en: old?.product_name_en ?? p.name_en,
        unit: old?.unit ?? p.unit,
        existing_quantity: old ? Number(old.quantity) : undefined,
        unit_changed: old ? old.unit !== p.unit : undefined,
        min_quantity: Number(p.min_quantity),
        quantity_step: Number(p.quantity_step),
        daily_capacity: p.daily_capacity === null ? null : Number(p.daily_capacity)
      };
    }),
    categories,
    windows,
    branches,
    closedDates: closed.map((c) => ({
      date: c.closed_date,
      reason_ar: c.reason_ar,
      reason_en: c.reason_en
    })),
    cutoff: (settings.data?.same_day_cutoff as string | undefined)?.slice(0, 5) ?? '10:00',
    maxDaysAhead: (settings.data?.max_days_ahead as number | undefined) ?? 30
  };
}
