import { getLocale, getTranslations } from 'next-intl/server';
import { Clock, MapPin, MessageSquareText, TriangleAlert } from 'lucide-react';
import { Link } from '@/i18n/navigation';
import { createClient } from '@/lib/supabase/server';
import { ORDER_SELECT, type OrderEvent, type OrderRow } from '@/lib/orders';
import { kitchenNextAction } from '@/lib/order-rules';
import { calendarDate } from '@/lib/listing';
import { formatDate, formatNumber, hhmm, riyadhToday } from '@/lib/format';
import { ItemsList, OrderDiff } from '@/components/orders/order-details';
import { AcknowledgeChangeButton, StaffActions } from '@/components/orders/order-actions';
import { KitchenAlerts } from '@/components/orders/kitchen-alerts';
import { PrintButton } from '@/components/print-button';
import type { OrderStatus } from '@/types/app';

const COLUMNS: OrderStatus[] = ['awaiting_kitchen', 'acknowledged', 'in_production', 'ready'];
const addDays = (iso: string, days: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

export async function generateMetadata() {
  const t = await getTranslations('kitchen');
  return { title: t('title') };
}

// لوحة المعمل: الطلبات المعتمدة ليوم التسليم المختار، في أعمدة حسب مرحلة التجهيز.
// الطلب المعدّل بعد الاستلام لا يتقدم قبل أن يؤكد المعمل اطلاعه على التعديل (تفرضه القاعدة).
export default async function KitchenPage({ searchParams }: { searchParams: Promise<{ date?: string }> }) {
  const locale = await getLocale();
  const t = await getTranslations('kitchen');
  const ts = await getTranslations('status');
  const tu = await getTranslations('units');
  const tl = await getTranslations('listing');
  const ar = locale === 'ar';
  const today = riyadhToday();
  const sp = await searchParams;
  const date = calendarDate(sp.date) || today;

  const supabase = await createClient();
  const [orderResult, overdueResult] = await Promise.all([
    supabase.from('orders').select(ORDER_SELECT, { count: 'exact' }).eq('delivery_date', date)
      .in('status', [...COLUMNS, 'cancelled', 'delivered']).order('created_at').order('id').range(0, 499),
    // طلبات أيام سابقة لم تُسلَّم بعد: تظهر كتنبيه حتى لا تضيع
    supabase.from('orders').select('delivery_date', { count: 'exact' }).lt('delivery_date', today)
      .in('status', COLUMNS).order('delivery_date').limit(1)
  ]);
  if (orderResult.error || overdueResult.error) throw new Error('ERR_DATA_LOAD');
  const orders = (orderResult.data ?? []) as unknown as OrderRow[];
  // The Data API caps a single response. Fetch every board row so a busy day cannot
  // silently hide orders, and fail the whole board if a later page cannot be read.
  while (orders.length < (orderResult.count ?? 0)) {
    const next = await supabase.from('orders').select(ORDER_SELECT).eq('delivery_date', date)
      .in('status', [...COLUMNS, 'cancelled', 'delivered']).order('created_at').order('id')
      .range(orders.length, orders.length + 499);
    if (next.error || !next.data?.length) throw new Error('ERR_DATA_LOAD');
    orders.push(...(next.data as unknown as OrderRow[]));
  }
  const overdueRows = (overdueResult.data ?? []) as { delivery_date: string }[];
  const overdueCount = overdueResult.count ?? overdueRows.length;

  // Compare the first unseen edit with the displayed revision, so multiple edits
  // cannot hide a removed item. The acknowledgement uses this same revision.
  const changedOrders = orders.filter((o) => o.revision > o.kitchen_seen_revision && ['acknowledged', 'in_production', 'ready'].includes(o.status));
  const diffEntries = await Promise.all(changedOrders.map(async (order) => {
    const edits = () => supabase.from('order_events')
      .select('id, actor_role, event_type, from_status, to_status, reason, changes, revision, created_at')
      .eq('order_id', order.id)
      .eq('event_type', 'items_edited')
      .gt('revision', order.kitchen_seen_revision)
      .lte('revision', order.revision);
    const [firstResult, lastResult] = await Promise.all([
      edits().order('revision', { ascending: true }).limit(1).maybeSingle(),
      edits().order('revision', { ascending: false }).limit(1).maybeSingle()
    ]);
    if (firstResult.error || lastResult.error) throw new Error('ERR_DATA_LOAD');
    const first = firstResult.data as OrderEvent | null;
    const last = lastResult.data as OrderEvent | null;
    const firstChanges = first?.changes as { before?: unknown } | null;
    const lastChanges = last?.changes as { after?: unknown } | null;
    const diff = firstChanges?.before && lastChanges?.after && last?.revision === order.revision
      ? { ...last, changes: { before: firstChanges.before, after: lastChanges.after } }
      : null;
    return [order.id, diff] as const;
  }));
  const diffs = new Map(diffEntries);

  const known = Object.fromEntries(orders.map((o) => [o.id, { status: o.status, revision: o.revision }]));
  const days = [0, 1, 2].map((n) => addDays(today, n));
  const name = (x: { name_ar: string; name_en: string } | null) => (x ? (ar ? x.name_ar : x.name_en) : '');
  const cancelled = orders.filter((o) => o.status === 'cancelled');
  const deliveredCount = orders.filter((o) => o.status === 'delivered').length;

  return (
    <section>
      <header className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold">{t('title')}</h1>
          <p className="text-ink-muted">{formatDate(locale, `${date}T12:00:00Z`, { weekday: 'long', day: 'numeric', month: 'long' })}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <PrintButton label={t('print')} />
          <KitchenAlerts known={known} />
        </div>
      </header>

      <nav aria-label={t('daysLabel')} className="mb-5 flex flex-wrap gap-2 print:hidden">
        {days.map((d, i) => (
          <Link key={d} href={i === 0 ? '/kitchen' : `/kitchen?date=${d}`} aria-current={d === date ? 'page' : undefined} className={d === date ? 'btn-primary' : 'btn-ghost'}>
            {i === 0 ? t('today') : i === 1 ? t('tomorrow') : formatDate(locale, `${d}T12:00:00Z`, { weekday: 'long' })}
          </Link>
        ))}
        <Link href="/planner" className="btn-ghost">{t('planner')}</Link>
      </nav>

      <form action="" className="mb-5 flex flex-wrap items-end gap-2 print:hidden">
        <label className="text-sm font-bold">
          <span className="mb-1 block">{tl('chooseDate')}</span>
          <input type="date" name="date" defaultValue={date} dir="ltr" className="field h-10" required />
        </label>
        <button type="submit" className="btn-ghost btn-sm h-10">{tl('showDate')}</button>
      </form>

      {overdueRows.length > 0 && date === today && (
        <p role="alert" className="mb-5 flex flex-wrap items-center gap-2 rounded-card border-2 border-primary p-4 font-bold print:hidden">
          <TriangleAlert className="h-5 w-5" aria-hidden />
          {t('overdue', { count: overdueCount, n: formatNumber(locale, overdueCount) })}
          <Link href={`/kitchen?date=${overdueRows[0].delivery_date}`} className="btn-ghost btn-sm">{t('showOverdue')}</Link>
        </p>
      )}

      {cancelled.length > 0 && (
        <div role="alert" className="mb-5 rounded-card border-2 border-danger p-4">
          <p className="flex items-center gap-2 font-extrabold text-danger">
            <TriangleAlert className="h-5 w-5" aria-hidden />
            {t('cancelledTitle')}
          </p>
          <ul className="mt-2 space-y-1 text-sm">
            {cancelled.map((o) => (
              <li key={o.id}>
                <b dir="ltr">#{o.order_number}</b> — {name(o.customer)}
                {o.closed_reason && <span className="text-ink-muted"> · {o.closed_reason}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        {COLUMNS.map((status) => {
          const list = orders.filter((o) => o.status === status);
          return (
            <section key={status} aria-label={ts(status)} className="rounded-card bg-surface-raised p-3">
              <h2 className="mb-3 flex items-center justify-between px-1 text-base">
                <span className="status-badge" data-status={status}>{ts(status)}</span>
                <span className="text-xl font-extrabold">{formatNumber(locale, list.length)}</span>
              </h2>
              {list.length === 0 ? (
                <p className="px-1 py-6 text-center text-sm text-ink-muted">{t('emptyColumn')}</p>
              ) : (
                <ul className="space-y-3">
                  {list.map((o) => {
                    const changed = o.revision > o.kitchen_seen_revision && status !== 'awaiting_kitchen';
                    const next = kitchenNextAction(o.status);
                    return (
                      <li key={o.id} className={`card p-4 ${changed ? 'border-2 border-primary' : ''}`}>
                        <div className="flex items-start justify-between gap-2">
                          <span className="text-2xl font-extrabold" dir="ltr">#{o.order_number}</span>
                          {o.window && (
                            <span className="flex items-center gap-1 text-sm font-bold">
                              <Clock className="h-4 w-4" aria-hidden />
                              <span dir="ltr">{hhmm(o.window.start_time)}–{hhmm(o.window.end_time)}</span>
                            </span>
                          )}
                        </div>
                        <p className="mt-1 text-lg font-bold">{name(o.customer)}</p>
                        {o.branch && (
                          <p className="flex items-center gap-1 text-sm text-ink-muted">
                            <MapPin className="h-4 w-4" aria-hidden />
                            {name(o.branch)}
                          </p>
                        )}

                        {changed && (
                          <div className="mt-3 space-y-2">
                            <p className="rounded-control bg-primary-soft p-2 text-sm font-extrabold">{t('changedNotice')}</p>
                            {diffs.get(o.id)
                              ? <OrderDiff event={diffs.get(o.id)!} />
                              : <p role="alert" className="text-sm font-bold text-danger">{t('changeDetailsUnavailable')}</p>}
                          </div>
                        )}

                        <ItemsList items={o.order_items} unitLabel={(u) => tu(u)} locale={locale} large />

                        {o.customer_notes && (
                          <p className="mt-2 flex items-start gap-2 rounded-control bg-surface-raised p-2 text-sm">
                            <MessageSquareText className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                            <span className="whitespace-pre-line">{o.customer_notes}</span>
                          </p>
                        )}

                        <div className="mt-4 print:hidden">
                          {changed ? (
                            diffs.get(o.id) ? <AcknowledgeChangeButton orderId={o.id} revision={o.revision} size="lg" /> : null
                          ) : next ? (
                            <StaffActions orderId={o.id} status={o.status} revision={o.revision} actions={[next]} size="lg" />
                          ) : null}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          );
        })}
      </div>

      {deliveredCount > 0 && <p className="mt-5 text-sm text-ink-muted">{t('deliveredCount', { count: deliveredCount, n: formatNumber(locale, deliveredCount) })}</p>}
    </section>
  );
}
