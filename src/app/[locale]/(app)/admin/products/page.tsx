import { Pagination, QueryError } from '@/components/listing/list-controls';
import { listingHref, pageNumber } from '@/lib/listing';
import { getLocale, getTranslations } from 'next-intl/server';
import { CakeSlice, ChevronLeft, Plus } from 'lucide-react';
import { Link } from '@/i18n/navigation';
import { createClient } from '@/lib/supabase/server';
import { formatNumber } from '@/lib/format';
import { ActiveBadge, EmptyState, PageHeader, Section } from '@/components/ui/page-parts';
import { Categories, type CategoryRow } from './categories';
import type { ProductUnit } from '@/types/app';

const PAGE_SIZE = 30;

export async function generateMetadata() {
  const t = await getTranslations('admin.products');
  return { title: t('title') };
}

type Product = {
  id: string;
  category_id: string | null;
  sku: string | null;
  name_ar: string;
  name_en: string;
  unit: ProductUnit;
  min_quantity: number;
  lead_days: number;
  daily_capacity: number | null;
  is_active: boolean;
};

export default async function ProductsPage({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  const page = pageNumber((await searchParams).page);
  const tl = await getTranslations('listing');
  const locale = await getLocale();
  const t = await getTranslations('admin.products');
  const tc = await getTranslations('admin.common');
  const tu = await getTranslations('units');
  const supabase = await createClient();

  const [{ data: cats, error: catsError, count: categoryCount }, { data: prods, error: prodsError, count }] = await Promise.all([
    supabase.from('product_categories').select('id, name_ar, name_en, sort_order, is_active, products(count)', { count: 'exact' }).order('sort_order').order('created_at').order('id').range(0, 499),
    supabase
      .from('products')
      .select('id, category_id, sku, name_ar, name_en, unit, min_quantity, lead_days, daily_capacity, is_active', { count: 'exact' })
      .order('is_active', { ascending: false })
      .order('sort_order')
      .order(locale === 'ar' ? 'name_ar' : 'name_en').order('id')
      .range((page - 1) * PAGE_SIZE, page * PAGE_SIZE - 1)
  ]);
  if (catsError || prodsError) return <QueryError />;
  const categoryRows = [...(cats ?? [])];
  while (categoryRows.length < (categoryCount ?? 0)) {
    const next = await supabase.from('product_categories')
      .select('id, name_ar, name_en, sort_order, is_active, products(count)')
      .order('sort_order').order('created_at').order('id').range(categoryRows.length, categoryRows.length + 499);
    if (next.error || !next.data?.length) return <QueryError />;
    categoryRows.push(...next.data);
  }
  const products = (prods ?? []) as Product[];
  // Category counts span the whole catalogue, independent of the current product page.
  const categories = (categoryRows as (Omit<CategoryRow, 'products'> & { products: { count: number }[] })[]).map((c) => ({
    ...c,
    products: c.products[0]?.count ?? 0
  }));

  // تجميع حسب التصنيف بترتيبه، ثم "بدون تصنيف" في الأخير
  const groups = [
    ...categories.map((c) => ({ key: c.id, title: locale === 'ar' ? c.name_ar : c.name_en, items: products.filter((p) => p.category_id === c.id) })),
    { key: 'none', title: t('noCategory'), items: products.filter((p) => !p.category_id || !categories.some((c) => c.id === p.category_id)) }
  ].filter((g) => g.items.length > 0);

  const addButton = (
    <Link href="/admin/products/new" className="btn-primary">
      <Plus className="h-4 w-4" aria-hidden />
      {t('add')}
    </Link>
  );

  return (
    <section>
      <PageHeader title={t('title')} description={t('description')} action={products.length > 0 ? addButton : undefined} />

      {products.length === 0 ? (
        <EmptyState icon={<CakeSlice className="h-6 w-6" aria-hidden />} title={count ? tl('emptyPage') : t('emptyTitle')} body={count ? undefined : t('emptyBody')} action={addButton} />
      ) : (
        <div className="space-y-6">
          {groups.map((g) => (
            <div key={g.key}>
              <h2 className="mb-2 text-base text-ink-muted">{g.title}</h2>
              <ul className="card divide-y divide-line">
                {g.items.map((p) => (
                  <li key={p.id}>
                    <Link href={`/admin/products/${p.id}`} className="flex min-h-touch-lg items-center gap-3 px-4 py-3 hover:bg-primary-soft">
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-2">
                          <span className={`font-bold ${p.is_active ? '' : 'text-ink-muted'}`}>{locale === 'ar' ? p.name_ar : p.name_en}</span>
                          {p.sku && <span dir="ltr" className="rounded bg-line px-1.5 text-xs font-bold text-ink-muted">{p.sku}</span>}
                          {!p.is_active && <ActiveBadge active={false} labels={{ on: tc('active'), off: tc('inactive') }} />}
                        </span>
                        <span className="mt-0.5 flex flex-wrap gap-x-4 text-sm text-ink-muted">
                          <span>{t('summaryMin', { qty: formatNumber(locale, p.min_quantity), unit: tu(p.unit) })}</span>
                          {p.lead_days > 0 && <span>{t('summaryLead', { count: p.lead_days, n: formatNumber(locale, p.lead_days) })}</span>}
                          <span>
                            {p.daily_capacity === null
                              ? t('summaryNoCapacity')
                              : t('summaryCapacity', { qty: formatNumber(locale, p.daily_capacity), unit: tu(p.unit) })}
                          </span>
                        </span>
                      </span>
                      <ChevronLeft className="h-5 w-5 shrink-0 text-ink-muted ltr:-scale-x-100" aria-hidden />
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}

      <Pagination page={page} pageSize={PAGE_SIZE} total={count ?? 0} href={(next) => listingHref('/admin/products', { page: next === 1 ? undefined : next })} label={t('title')} />

      <Section title={t('categoriesTitle')} description={t('categoriesDescription')}>
        <Categories categories={categories} />
      </Section>
    </section>
  );
}
