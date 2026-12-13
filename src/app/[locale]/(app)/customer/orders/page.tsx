import { getTranslations } from 'next-intl/server';
import { ClipboardList, Plus } from 'lucide-react';
import { Link } from '@/i18n/navigation';
import { createClient } from '@/lib/supabase/server';
import { ORDER_SELECT, type OrderRow } from '@/lib/orders';
import { OPEN_STATUSES } from '@/lib/order-rules';
import { EmptyState, PageHeader, Section } from '@/components/ui/page-parts';
import { OrderList } from '@/components/orders/order-list';
import { RealtimeRefresh } from '@/components/realtime-refresh';
import { Pagination, QueryError } from '@/components/listing/list-controls';
import { listingHref, pageNumber } from '@/lib/listing';

const PAGE_SIZE = 25;
const CLOSED_STATUSES = ['delivered', 'rejected', 'cancelled'];

export async function generateMetadata() {
  const t = await getTranslations('orders.mine');
  return { title: t('title') };
}

// طلبات المحل: الجارية أولاً ثم آخر الطلبات المنتهية
export default async function MyOrdersPage({ searchParams }: { searchParams: Promise<{ openPage?: string; pastPage?: string }> }) {
  const t = await getTranslations('orders.mine');
  const tl = await getTranslations('listing');
  const sp = await searchParams;
  const openPage = pageNumber(sp.openPage);
  const pastPage = pageNumber(sp.pastPage);
  const supabase = await createClient();
  // Each section has its own query and page: historical rows can never displace open orders.
  const [openResult, pastResult] = await Promise.all([
    supabase.from('orders').select(ORDER_SELECT, { count: 'exact' }).in('status', OPEN_STATUSES)
      .order('delivery_date').order('created_at', { ascending: false }).order('id')
      .range((openPage - 1) * PAGE_SIZE, openPage * PAGE_SIZE - 1),
    supabase.from('orders').select(ORDER_SELECT, { count: 'exact' }).in('status', CLOSED_STATUSES)
      .order('delivery_date', { ascending: false }).order('created_at', { ascending: false }).order('id')
      .range((pastPage - 1) * PAGE_SIZE, pastPage * PAGE_SIZE - 1)
  ]);
  const open = (openResult.data ?? []) as unknown as OrderRow[];
  const past = (pastResult.data ?? []) as unknown as OrderRow[];
  const hasError = Boolean(openResult.error || pastResult.error);
  const isEmpty = !hasError && openResult.count === 0 && pastResult.count === 0;
  const href = (next: { openPage?: number; pastPage?: number }) => listingHref('/customer/orders', {
    openPage: (next.openPage ?? openPage) === 1 ? undefined : next.openPage ?? openPage,
    pastPage: (next.pastPage ?? pastPage) === 1 ? undefined : next.pastPage ?? pastPage
  });

  const newButton = (
    <Link href="/customer/orders/new" className="btn-primary">
      <Plus className="h-4 w-4" aria-hidden />
      {t('new')}
    </Link>
  );

  return (
    <section>
      <RealtimeRefresh channel="my-orders" />
      <PageHeader title={t('title')} description={t('description')} action={newButton} />
      {isEmpty ? (
        <EmptyState icon={<ClipboardList className="h-6 w-6" aria-hidden />} title={t('emptyTitle')} body={t('emptyBody')} action={newButton} />
      ) : (
        <>
          <Section title={t('open')}>
            {openResult.error ? <QueryError /> : (
              <>
                {open.length ? <OrderList orders={open} basePath="/customer/orders" /> : <p className="text-sm text-ink-muted">{openResult.count ? tl('emptyPage') : t('noOpen')}</p>}
                <Pagination page={openPage} pageSize={PAGE_SIZE} total={openResult.count ?? 0} href={(page) => href({ openPage: page })} label={t('open')} />
              </>
            )}
          </Section>
          {(pastResult.error || (pastResult.count ?? 0) > 0 || pastPage > 1) && (
            <Section title={t('past')}>
              {pastResult.error ? <QueryError /> : (
                <>
                  {past.length ? <OrderList orders={past} basePath="/customer/orders" /> : <p className="text-sm text-ink-muted">{tl('emptyPage')}</p>}
                  <Pagination page={pastPage} pageSize={PAGE_SIZE} total={pastResult.count ?? 0} href={(page) => href({ pastPage: page })} label={t('past')} />
                </>
              )}
            </Section>
          )}
        </>
      )}
    </section>
  );
}
