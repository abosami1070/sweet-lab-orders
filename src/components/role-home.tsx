import { getLocale, getTranslations } from 'next-intl/server';
import { ArrowUpRight, ChevronLeft, ClipboardList, Plus } from 'lucide-react';
import { Link } from '@/i18n/navigation';
import { createClient } from '@/lib/supabase/server';
import { formatNumber } from '@/lib/format';
import { navForRole } from '@/lib/nav';
import { StatusBadge } from './status-badge';
import { RealtimeRefresh } from './realtime-refresh';
import { QueryError } from './listing/list-controls';
import type { OrderStatus, Profile } from '@/types/app';

const STATUSES_BY_ROLE: Record<Profile['role'], OrderStatus[]> = {
  customer: ['pending_approval', 'needs_review', 'awaiting_kitchen', 'acknowledged', 'in_production', 'ready'],
  admin: ['pending_approval', 'needs_review', 'awaiting_kitchen', 'acknowledged', 'in_production', 'ready'],
  super_admin: ['pending_approval', 'needs_review', 'awaiting_kitchen', 'acknowledged', 'in_production', 'ready'],
  kitchen_staff: ['awaiting_kitchen', 'acknowledged', 'in_production', 'ready']
};

// Counts come from a security-invoker view, so every role sees only its own orders.
export async function RoleHome({ profile }: { profile: Profile }) {
  const locale = await getLocale();
  const t = await getTranslations('home');
  const tn = await getTranslations('nav');
  const tr = await getTranslations('roles');

  const supabase = await createClient();
  const { data, error } = await supabase.from('order_status_counts').select('status, total');
  const rows = (data ?? []) as { status: OrderStatus; total: number }[];
  const counts = new Map<OrderStatus, number>(rows.map((r) => [r.status, r.total] as const));
  const statuses = STATUSES_BY_ROLE[profile.role];
  const total = statuses.reduce((sum, status) => sum + Number(counts.get(status) ?? 0), 0);

  const customer = profile.role === 'customer';
  const staff = profile.role === 'admin' || profile.role === 'super_admin';
  const shop = profile.customer ? (locale === 'ar' ? profile.customer.name_ar : profile.customer.name_en) : '';
  const links = navForRole(profile.role).slice(1);

  return (
    <section>
      <RealtimeRefresh channel={`home-${profile.id}`} />
      <header className="dashboard-welcome mb-7 flex flex-wrap items-center justify-between gap-5 rounded-card border border-line px-5 py-6 sm:px-7 sm:py-8">
        <div className="min-w-0">
          <p className="mb-2 text-sm font-bold text-ink-muted">{t('workspace')}</p>
          <h1 className="break-words text-2xl font-extrabold sm:text-[28px]">{t('greeting', { name: profile.full_name || tr(profile.role) })}</h1>
          <p className="mt-2 text-sm text-ink-muted">
            {customer ? t('customerIntro', { shop }) : t('staffIntro', { role: tr(profile.role) })}
          </p>
        </div>
        {(customer || staff) && (
          <Link href={customer ? '/customer/orders/new' : '/admin/orders/new'} className="btn-primary shrink-0 shadow-sm">
            <Plus className="h-4 w-4" aria-hidden />
            {tn('newOrder')}
          </Link>
        )}
      </header>

      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-lg">{t('summary')}</h2>
          <p className="mt-1 text-xs text-ink-muted">{t('liveHint')}</p>
        </div>
        {!error && (
          <p className="rounded-full border border-line bg-surface px-3 py-1 text-sm">
            <span className="font-extrabold tabular-nums">{formatNumber(locale, total)}</span>{' '}
            <span className="text-ink-muted">{t('openOrders')}</span>
          </p>
        )}
      </div>

      {error ? <QueryError /> : (
        <>
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
            {statuses.map((status) => (
              <li key={status} className="card min-w-0 px-3 py-4 sm:px-4">
                <StatusBadge status={status} />
                <p className="mt-4 text-[34px] font-extrabold leading-none tabular-nums">
                  {formatNumber(locale, counts.get(status) ?? 0)}
                </p>
              </li>
            ))}
          </ul>
          {total === 0 && (
            <div className="mt-3 flex items-start gap-2 rounded-control bg-surface-raised p-4 text-sm text-ink-muted">
              <ClipboardList className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              <p>{customer ? t('emptyCustomer') : t('emptyStaff')}</p>
            </div>
          )}
        </>
      )}

      <h2 className="mb-3 mt-8 text-lg">{t('quickAccess')}</h2>
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {links.map((link) => (
          <li key={link.href}>
            <Link href={link.href} className="shortcut-card card flex h-full min-h-touch-lg items-center justify-between gap-3 p-5">
              <span className="min-w-0">
                <span className="block font-bold">{tn(link.key)}</span>
                <span className="mt-1 block text-xs text-ink-muted">{t(`shortcuts.${link.key}`)}</span>
              </span>
              <ChevronLeft className="h-5 w-5 shrink-0 text-ink-muted ltr:-scale-x-100" aria-hidden />
            </Link>
          </li>
        ))}
      </ul>
      <p className="mt-4 flex items-center gap-1.5 text-xs text-ink-muted">
        <ArrowUpRight className="h-3.5 w-3.5 rtl:-scale-x-100" aria-hidden />
        {t('accessHint')}
      </p>
    </section>
  );
}
