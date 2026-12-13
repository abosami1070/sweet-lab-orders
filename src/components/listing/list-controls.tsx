import { getTranslations } from 'next-intl/server';
import { Link } from '@/i18n/navigation';
import { RetryButton } from './retry-button';

export async function QueryError() {
  const t = await getTranslations('listing');
  return (
    <div role="alert" className="card space-y-3 border-danger p-5">
      <p className="font-bold text-danger">{t('loadError')}</p>
      <p className="text-sm text-ink-muted">{t('loadErrorBody')}</p>
      <RetryButton />
    </div>
  );
}

export async function Pagination({ page, pageSize, total, href, label }: {
  page: number;
  pageSize: number;
  total: number;
  href: (page: number) => string;
  label: string;
}) {
  const t = await getTranslations('listing');
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages === 1 && page === 1) return null;
  return (
    <nav aria-label={label} className="mt-4 flex flex-wrap items-center justify-between gap-3 print:hidden">
      <p className="text-sm text-ink-muted">{t('page', { page, pages, total })}</p>
      <div className="flex flex-wrap gap-2">
        {page > 1 && <Link href={href(1)} className="btn-ghost btn-sm">{t('first')}</Link>}
        {page > 1 && <Link href={href(Math.min(page - 1, pages))} className="btn-ghost btn-sm">{t('previous')}</Link>}
        {page < pages && <Link href={href(page + 1)} className="btn-ghost btn-sm">{t('next')}</Link>}
      </div>
    </nav>
  );
}
