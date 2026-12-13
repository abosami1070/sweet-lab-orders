'use server';

import { revalidatePath } from 'next/cache';
import { createClient } from '@/lib/supabase/server';
import { getCurrentProfile } from '@/lib/auth';
import { dbErrorKey, isUuid } from '@/lib/forms';
import { calendarDate } from '@/lib/listing';
import { ORDER_STATUSES, type OrderStatus } from '@/types/app';
import { selectAll } from '@/lib/paged';

// نتيجة موحدة لإجراءات الطلبات: مفتاح خطأ مترجم، أو معرّف الطلب عند النجاح
export type OrderResult = { ok: true; orderId: string; revision: number } | { ok: false; error: string; detail?: string };

export type OrderInput = {
  requestId?: string;
  orderId?: string;
  expectedRevision?: number;
  deliveryDate: string;
  windowId: string | null;
  branchId: string | null;
  notes: string;
  reason?: string;
  customerId?: string;
  items: { product_id: string; quantity: number; notes?: string }[];
};

const fail = (error: { code?: string; message?: string; details?: string | null } | null): OrderResult => ({
  ok: false,
  error: dbErrorKey(error),
  // بعض أخطاء القاعدة تحمل معرّف المنتج المعني في detail لتمييزه في النموذج
  detail: error?.details && isUuid(error.details) ? error.details : undefined
});

const refresh = () => revalidatePath('/', 'layout');

// تحقق بنيوي سريع قبل الوصول للقاعدة. القواعد الفعلية (التاريخ، الطاقة، الحد الأدنى…) في place_order/update_order
function cleanInput(input: OrderInput) {
  // Server Action arguments come from the client; TypeScript does not validate them at runtime.
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { error: 'forms.errors.invalidValue' } as const;
  if (typeof input.deliveryDate !== 'string' || !calendarDate(input.deliveryDate)) return { error: 'errors.ERR_DATE_REQUIRED' } as const;
  if (!Array.isArray(input.items) || input.items.length === 0) return { error: 'errors.ERR_ITEMS_REQUIRED' } as const;
  // Reject an invalid row instead of silently dropping it from the saved order.
  if (input.items.some((i) => !i || typeof i.product_id !== 'string' || !isUuid(i.product_id)
    || typeof i.quantity !== 'number' || !Number.isFinite(i.quantity) || i.quantity <= 0
    || (i.notes !== undefined && typeof i.notes !== 'string'))) {
    return { error: 'forms.errors.invalidValue' } as const;
  }
  if ((input.notes !== undefined && typeof input.notes !== 'string')
    || (input.reason !== undefined && typeof input.reason !== 'string')
    || (input.customerId !== undefined && (typeof input.customerId !== 'string' || !isUuid(input.customerId)))
    || (input.windowId !== null && (typeof input.windowId !== 'string' || !isUuid(input.windowId)))
    || (input.branchId !== null && (typeof input.branchId !== 'string' || !isUuid(input.branchId)))) {
    return { error: 'forms.errors.invalidValue' } as const;
  }
  const items = input.items
    .map((i) => ({ product_id: i.product_id, quantity: i.quantity, notes: (i.notes ?? '').trim().slice(0, 300) }));
  if (items.length === 0) return { error: 'errors.ERR_ITEMS_REQUIRED' } as const;
  return {
    items,
    windowId: input.windowId && isUuid(input.windowId) ? input.windowId : null,
    branchId: input.branchId && isUuid(input.branchId) ? input.branchId : null,
    notes: (input.notes ?? '').trim().slice(0, 1000)
  } as const;
}

export async function placeOrder(input: OrderInput): Promise<OrderResult> {
  const profile = await getCurrentProfile();
  if (!profile?.is_active) return { ok: false, error: 'errors.ERR_FORBIDDEN' };
  const c = cleanInput(input);
  if ('error' in c) return { ok: false, error: c.error as string };
  if (typeof input.requestId !== 'string' || !isUuid(input.requestId)) return { ok: false, error: 'errors.ERR_REQUEST_ID_REQUIRED' };

  const supabase = await createClient();
  const { data, error } = await supabase.rpc('place_order', {
    p_client_request_id: input.requestId,
    p_delivery_date: input.deliveryDate,
    p_items: c.items,
    p_delivery_window_id: c.windowId,
    p_branch_id: c.branchId,
    p_notes: c.notes || null,
    p_customer_id: profile.role === 'customer' ? null : input.customerId ?? null
  });
  if (error || !data) return fail(error);
  refresh();
  return { ok: true, orderId: data.id, revision: data.revision };
}

export async function updateOrder(input: OrderInput): Promise<OrderResult> {
  const profile = await getCurrentProfile();
  if (!profile?.is_active) return { ok: false, error: 'errors.ERR_FORBIDDEN' };
  const c = cleanInput(input);
  if ('error' in c) return { ok: false, error: c.error as string };
  if (typeof input.orderId !== 'string' || !isUuid(input.orderId) || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision! < 1) {
    return { ok: false, error: 'errors.ERR_NOT_FOUND' };
  }

  const supabase = await createClient();
  const { data, error } = await supabase.rpc('update_order', {
    p_order_id: input.orderId,
    p_expected_revision: input.expectedRevision,
    p_delivery_date: input.deliveryDate,
    p_items: c.items,
    p_delivery_window_id: c.windowId,
    p_notes: c.notes || null,
    p_reason: (input.reason ?? '').trim().slice(0, 500) || null
  });
  if (error || !data) return fail(error);
  refresh();
  return { ok: true, orderId: data.id, revision: data.revision };
}

export async function transitionOrder(orderId: string, to: OrderStatus, reason: string | null, expectedRevision: number): Promise<OrderResult> {
  const profile = await getCurrentProfile();
  if (!profile?.is_active) return { ok: false, error: 'errors.ERR_FORBIDDEN' };
  if (typeof orderId !== 'string' || !isUuid(orderId) || !ORDER_STATUSES.includes(to)) return { ok: false, error: 'errors.ERR_NOT_FOUND' };
  if (reason !== null && typeof reason !== 'string') return { ok: false, error: 'forms.errors.invalidValue' };
  // Every screen sends the revision it displayed; approval and kitchen receipt require it in the DB.
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) return { ok: false, error: 'errors.ERR_STALE_REVISION' };

  const supabase = await createClient();
  const { data, error } = await supabase.rpc('transition_order', {
    p_order_id: orderId,
    p_to: to,
    p_reason: (reason ?? '').trim().slice(0, 500) || null,
    p_expected_revision: expectedRevision
  });
  if (error || !data) return fail(error);
  refresh();
  return { ok: true, orderId: data.id, revision: data.revision };
}

export async function acknowledgeChange(orderId: string, expectedRevision: number): Promise<OrderResult> {
  const profile = await getCurrentProfile();
  if (!profile?.is_active) return { ok: false, error: 'errors.ERR_FORBIDDEN' };
  if (typeof orderId !== 'string' || !isUuid(orderId) || !Number.isSafeInteger(expectedRevision) || expectedRevision < 1) return { ok: false, error: 'errors.ERR_NOT_FOUND' };

  const supabase = await createClient();
  const { data, error } = await supabase.rpc('acknowledge_order_change', {
    p_order_id: orderId,
    p_expected_revision: expectedRevision
  });
  if (error || !data) return fail(error);
  refresh();
  return { ok: true, orderId: data.id, revision: data.revision };
}

export type RemainingResult = { ok: true; date: string; remaining: Record<string, number> } | { ok: false; date: string; error: string };

// What each capacity-limited product can still take on a delivery day, computed by the database
// with the same formula that accepts or refuses the order (public.capacity_remaining).
export async function loadRemainingCapacity(deliveryDate: string, orderId?: string | null): Promise<RemainingResult> {
  const date = typeof deliveryDate === 'string' ? calendarDate(deliveryDate) : '';
  if (!date) return { ok: false, date: '', error: 'errors.ERR_DATE_REQUIRED' };
  if (orderId !== undefined && orderId !== null && (typeof orderId !== 'string' || !isUuid(orderId))) {
    return { ok: false, date, error: 'errors.ERR_NOT_FOUND' };
  }
  const profile = await getCurrentProfile();
  if (!profile?.is_active) return { ok: false, date, error: 'errors.ERR_FORBIDDEN' };
  const supabase = await createClient();
  try {
    const rows = await selectAll<{ product_id: string; remaining: number | string }>((from, to) =>
      supabase.rpc('capacity_remaining', { p_delivery_date: date, p_exclude_order: orderId ?? null })
        .order('product_id').range(from, to));
    return { ok: true, date, remaining: Object.fromEntries(rows.map((r) => [r.product_id, Number(r.remaining)])) };
  } catch {
    return { ok: false, date, error: 'errors.ERR_DATA_LOAD' };
  }
}
