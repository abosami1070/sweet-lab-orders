import { getLocale, getTranslations } from 'next-intl/server';
import { ClipboardList, Plus } from 'lucide-react';
import { Link } from '@/i18n/navigation';
import { createClient } from '@/lib/supabase/server';
import { ORDER_SELECT, type OrderRow } from '@/lib/orders';
import { isUuid, toLatinDigits } from '@/lib/forms';
import { selectAll } from '@/lib/paged';
import { EmptyState, PageHeader } from '@/components/ui/page-parts';
import { OrderList } from '@/components/orders/order-list';
import { RealtimeRefresh } from '@/components/realtime-refresh';
import { Pagination, QueryError } from '@/components/listing/list-controls';
import { calendarDate, listingHref, pageNumber } from '@/lib/listing';
import type { OrderStatus } from '@/types/app';

const TABS = {
  review: ['pending_approval', 'needs_review'],
  active: ['awaiting_kitchen', 'acknowledged', 'in_production', 'ready'],
  closed: ['delivered', 'rejected', 'cancelled']
} as const satisfies Record<string, readonly OrderStatus[]>;
type Tab = keyof typeof TABS;
const PAGE_SIZE = 30;

export async function generateMetadata() {
  const t = await getTranslations('orders.admin');
  return { title: t('title') };
}

// طلبات الإدارة: بانتظار القرار أولاً، ثم الجارية في المعمل، ثم المنتهية. مع تصفية بتاريخ التسليم
export default async function AdminOrdersPage({ searchParams }: { searchParams: Promise<{ tab?: string; date?: string; q?: string; page?: string; shop?: string; branch?: string }> }) {
  const t = await getTranslations('orders.admin');
  const tl = await getTranslations('listing');
  const sp = await searchParams;
  const tab: Tab = sp.tab && Object.hasOwn(TABS, sp.tab) ? (sp.tab as Tab) : 'review';
  const date = calendarDate(sp.date);
  const page = pageNumber(sp.page);
  const search = typeof sp.q === 'string' ? sp.q.trim().slice(0, 40) : '';
  const orderNumber = toLatinDigits(search).replace(/^#\s*/, '');
  const invalidSearch = search !== '' && (!/^[1-9]\d{0,18}$/.test(orderNumber) || BigInt(orderNumber) > 9223372036854775807n);

  const locale = await getLocale();
  const ar = locale === 'ar';
  const shop = typeof sp.shop === 'string' && isUuid(sp.shop) ? sp.shop : '';
  const branch = shop && typeof sp.branch === 'string' && isUuid(sp.branch) ? sp.branch : '';

  const supabase = await createClient();
  // Filter options are read in full (paged), so no shop or branch is missing from the list.
  const [shops, branches] = await Promise.all([
    selectAll<{ id: string; name_ar: string; name_en: string }>((from, to) =>
      supabase.from('customers').select('id, name_ar, name_en').order(ar ? 'name_ar' : 'name_en').order('id').range(from, to)).catch(() => null),
    shop
      ? selectAll<{ id: string; name_ar: string; name_en: string }>((from, to) =>
        supabase.from('customer_branches').select('id, name_ar, name_en').eq('customer_id', shop).order(ar ? 'name_ar' : 'name_en').order('id').range(from, to)).catch(() => null)
      : Promise.resolve([])
  ]);
  let query = supabase.from('orders').select(ORDER_SELECT, { count: 'exact' }).in('status', [...TABS[tab]]);
  if (date) query = query.eq('delivery_date', date);
  if (shop) query = query.eq('customer_id', shop);
  if (branch) query = query.eq('branch_id', branch);
  if (search) query = query.eq('order_number', invalidSearch ? '-1' : orderNumber);
  query = query.order('delivery_date', { ascending: tab !== 'closed' }).order('created_at', { ascending: tab !== 'closed' }).order('id')
    .range((page - 1) * PAGE_SIZE, page * PAGE_SIZE - 1);
  const { data, error, count } = await query;
  const orders = (data ?? []) as unknown as OrderRow[];

  const href = (next: { tab?: Tab; date?: string; search?: string; page?: number; shop?: string; branch?: string }) => {
    const nt = next.tab ?? tab;
    const nd = next.date ?? date;
    const ns = next.search ?? search;
    const np = next.page ?? 1;
    const nshop = next.shop ?? shop;
    const nbranch = next.branch ?? (nshop === shop ? branch : '');
    return listingHref('/admin/orders', { tab: nt === 'review' ? undefined : nt, date: nd, q: ns, shop: nshop, branch: nbranch, page: np === 1 ? undefined : np });
  };

  return (
    <section>
      <RealtimeRefresh channel="admin-orders" />
      <PageHeader
        title={t('title')}
        description={t('description')}
        action={
          <Link href="/admin/orders/new" className="btn-primary">
            <Plus className="h-4 w-4" aria-hidden />
            {t('newForShop')}
          </Link>
        }
      />

      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <nav aria-label={t('tabsLabel')} className="flex flex-wrap gap-2">
          {(Object.keys(TABS) as Tab[]).map((k) => (
            <Link key={k} href={href({ tab: k })} aria-current={k === tab ? 'page' : undefined} className={k === tab ? 'btn-primary btn-sm' : 'btn-ghost btn-sm'}>
              {t(`tabs.${k}`)}
            </Link>
          ))}
        </nav>
        <form className="flex flex-wrap items-end gap-2" action="">
          {tab !== 'review' && <input type="hidden" name="tab" value={tab} />}
          <label className="text-sm">
            <span className="mb-1 block font-bold">{tl('orderNumber')}</span>
            <input type="search" name="q" defaultValue={search} maxLength={40} dir="ltr" className="field h-10 w-40" placeholder="#1001" aria-invalid={invalidSearch || undefined} aria-describedby={invalidSearch ? 'order-search-error' : undefined} />
          </label>
          <label className="text-sm">
            <span className="mb-1 block font-bold">{t('shopFilter')}</span>
            <select name="shop" defaultValue={shop} className="field h-10 max-w-[14rem]" disabled={!shops}>
              <option value="">{t('allShops')}</option>
              {(shops ?? []).map((c) => <option key={c.id} value={c.id}>{ar ? c.name_ar : c.name_en}</option>)}
            </select>
          </label>
          {shop && branches && branches.length > 0 && (
            <label className="text-sm">
              <span className="mb-1 block font-bold">{t('branchFilter')}</span>
              <select name="branch" defaultValue={branch} className="field h-10 max-w-[12rem]">
                <option value="">{t('allBranches')}</option>
                {branches.map((b) => <option key={b.id} value={b.id}>{ar ? b.name_ar : b.name_en}</option>)}
              </select>
            </label>
          )}
          <label className="text-sm">
            <span className="mb-1 block font-bold">{t('dateFilter')}</span>
            <input type="date" name="date" defaultValue={date} dir="ltr" className="field h-10" />
          </label>
          <button type="submit" className="btn-ghost btn-sm h-10">{t('apply')}</button>
          {(date || search || shop) && <Link href={href({ date: '', search: '', shop: '', branch: '' })} className="btn-ghost btn-sm h-10">{tl('clearFilters')}</Link>}
        </form>
      </div>

      {(!shops || !branches) && <p role="alert" className="mb-4 text-sm text-danger">{t('filtersUnavailable')}</p>}
      {invalidSearch && <p id="order-search-error" role="alert" className="mb-4 text-sm text-danger">{tl('orderNumberInvalid')}</p>}
      {error ? <QueryError /> : orders.length === 0 ? (
        <EmptyState icon={<ClipboardList className="h-6 w-6" aria-hidden />} title={count ? tl('emptyPage') : t(`empty.${tab}`)} />
      ) : (
        <OrderList orders={orders} basePath="/admin/orders" showShop />
      )}
      {!error && <Pagination page={page} pageSize={PAGE_SIZE} total={count ?? 0} href={(next) => href({ page: next })} label={t('title')} />}
    </section>
  );
}
