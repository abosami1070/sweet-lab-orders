// Exercise production admin pages with failed Data API responses. No Supabase
// credentials are used; assertions cover which forms users can actually render.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import * as jsxRuntime from 'react/jsx-runtime';

const root = new URL('../../', import.meta.url);
const id = '11111111-1111-4111-8111-111111111111';
const missing = new Error('NOT_FOUND');
const failed = { data: null, error: { message: 'Data API unavailable' } };
const good = (data) => ({ data, error: null });

function query(result) {
  const state = { orders: [], filters: [], from: 0, to: 999 };
  const q = {
    select() { return q; },
    eq(key, value) { state.filters.push((row) => row[key] === value); return q; },
    gte(key, value) { state.filters.push((row) => row[key] >= value); return q; },
    order(key, options) { state.orders.push([key, options?.ascending !== false]); return q; },
    range(from, to) { state.from = from; state.to = to; return q; },
    maybeSingle() { return q; },
    then(resolve, reject) {
      if (!Array.isArray(result.data)) return Promise.resolve(result).then(resolve, reject);
      const rows = result.data.filter((row) => state.filters.every((filter) => filter(row)));
      for (let i = state.orders.length - 1; i >= 0; i--) {
        const [key, ascending] = state.orders[i];
        const roleIndex = (value) => ['super_admin', 'admin', 'kitchen_staff', 'customer'].indexOf(value);
        rows.sort((a, b) => (key === 'role' ? roleIndex(a[key]) - roleIndex(b[key]) : String(a[key]).localeCompare(String(b[key]))) * (ascending ? 1 : -1));
      }
      return Promise.resolve({ ...result, count: result.count ?? rows.length, data: rows.slice(state.from, Math.min(state.to + 1, state.from + 1000)) }).then(resolve, reject);
    }
  };
  return q;
}

// The real paging helper, so tests cover what pages do past the Data API row limit.
function realModule(file) {
  const source = ts.transpileModule(readFileSync(new URL(file, root), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  const exports = {};
  vm.runInNewContext(source, { exports, require() { throw new Error('no imports expected'); } }, { filename: file });
  return exports;
}
const paged = realModule('src/lib/paged.ts');

function page(file, responses) {
  const source = ts.transpileModule(readFileSync(new URL(`src/app/[locale]/(app)/admin/${file}`, root), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX }
  }).outputText;
  const imports = {
    'react/jsx-runtime': jsxRuntime,
    'next/navigation': { notFound() { throw missing; } },
    'next-intl/server': { getLocale: async () => 'ar', getTranslations: async () => (key) => key },
    'lucide-react': { CheckCircle2: 'Icon', ChevronLeft: 'Icon', UserPlus: 'Icon', Users: 'Icon', CakeSlice: 'Icon', Plus: 'Icon', Store: 'Icon', KeyRound: 'Icon' },
    '@/i18n/navigation': { Link: 'Link', redirect() { throw new Error('Unexpected redirect'); } },
    '@/lib/supabase/server': { createClient: async () => ({
      from(table) {
        assert.ok(Object.hasOwn(responses, table), `Unexpected table: ${table}`);
        return query(responses[table]);
      },
      rpc(name) {
        assert.ok(Object.hasOwn(responses, `rpc:${name}`), `Unexpected rpc: ${name}`);
        return query(responses[`rpc:${name}`]);
      }
    }) },
    '@/lib/paged': paged,
    '@/lib/supabase/admin': { hasServiceKey: () => false },
    '@/lib/auth': { getCurrentProfile: async () => ({ id, role: 'super_admin' }) },
    '@/lib/forms': { isUuid: (value) => value === id, displayPhone: (value) => value },
    '@/lib/format': { riyadhToday: () => '2026-12-12', formatNumber: (_, value) => String(value), formatDate: (_, value) => value },
    '@/components/ui/page-parts': { PageHeader: 'PageHeader', Section: 'Section', ActiveBadge: 'ActiveBadge', EmptyState: 'EmptyState' },
    '@/components/listing/list-controls': { QueryError: 'QueryError', Pagination: 'Pagination' },
    '@/lib/listing': { pageNumber: (value) => typeof value === 'string' && /^[1-9]\d{0,5}$/.test(value) ? Number(value) : 1, listingHref: (path, values) => {
      const query = new URLSearchParams(Object.entries(values).filter(([, value]) => value !== undefined).map(([key, value]) => [key, String(value)]));
      return `${path}${query.size ? `?${query}` : ''}`;
    } },
    '../product-form': { ProductForm: 'ProductForm' },
    './capacity-overrides': { CapacityOverrides: 'CapacityOverrides' },
    './categories': { Categories: 'Categories' },
    '../customer-form': { CustomerForm: 'CustomerForm' },
    './branches': { Branches: 'Branches' },
    '../user-forms': { EditUserForm: 'EditUserForm', ResetPassword: 'ResetPassword', CreateUserForm: 'CreateUserForm' },
    './settings-forms': { GeneralSettingsForm: 'GeneralSettingsForm', DeliveryWindows: 'DeliveryWindows', ClosedDates: 'ClosedDates' }
  };
  const exports = {};
  vm.runInNewContext(source, { exports, require(name) {
    assert.ok(Object.hasOwn(imports, name), `Unexpected import: ${name}`);
    return imports[name];
  } }, { filename: file });
  return exports.default;
}

function nodes(node, type) {
  if (Array.isArray(node)) return node.flatMap((child) => nodes(child, type));
  if (!node?.props) return [];
  return [...(node.type === type ? [node] : []), ...nodes(node.props.children, type)];
}
const params = { params: Promise.resolve({ id }), searchParams: Promise.resolve({}) };
const product = { id, category_id: 'saved-category', is_active: true, name_ar: 'كيك', name_en: 'Cake' };
const catalog = {
  products: good(product), product_categories: good([{ id: 'saved-category', is_active: true }]), product_capacity_overrides: good([]),
  order_items: { data: null, error: null, count: 0 }, 'rpc:capacity_overview': good([])
};

test('failed category or capacity lookup cannot render an editable product form', async () => {
  for (const table of ['product_categories', 'product_capacity_overrides', 'order_items', 'rpc:capacity_overview']) {
    const rendered = await page('products/[id]/page.tsx', { ...catalog, [table]: failed })(params);
    assert.equal(nodes(rendered, 'QueryError').length, 1);
    assert.equal(nodes(rendered, 'ProductForm').length, 0);
  }
});

test('successful product lookup keeps the existing category assignment', async () => {
  const rendered = await page('products/[id]/page.tsx', catalog)(params);
  const [form] = nodes(rendered, 'ProductForm');
  assert.equal(form.props.product.category_id, 'saved-category');
  assert.equal(form.props.categories[0].id, 'saved-category');
});

test('an ordered product shows its unit as locked and the coming days\' capacity', async () => {
  const days = [{ delivery_date: '2026-12-13', capacity: '10', has_override: false, booked: '4', remaining: '6', open_orders: 2 }];
  const rendered = await page('products/[id]/page.tsx', { ...catalog, order_items: { data: null, error: null, count: 3 }, 'rpc:capacity_overview': good(days) })(params);
  const [form] = nodes(rendered, 'ProductForm');
  assert.equal(form.props.unitLocked, true);
  const [capacity] = nodes(rendered, 'CapacityOverrides');
  // The page runs in a separate VM realm, so compare plain data.
  assert.deepEqual(JSON.parse(JSON.stringify(capacity.props.upcoming[0])), { ...days[0], capacity: 10, booked: 4, remaining: 6 });
  const fresh = await page('products/[id]/page.tsx', catalog)(params);
  assert.equal(nodes(fresh, 'ProductForm')[0].props.unitLocked, false);
});

test('user account pickers list every shop beyond the Data API row limit', async () => {
  const shops = Array.from({ length: 1205 }, (_, i) => ({ id: `shop-${String(i).padStart(4, '0')}`, name_ar: `محل ${String(i).padStart(4, '0')}`, name_en: `Shop ${i}`, is_active: true }));
  const rendered = await page('users/[id]/page.tsx', { profiles: good({ id, role: 'customer' }), customers: good(shops) })(params);
  const [form] = nodes(rendered, 'EditUserForm');
  assert.equal(form.props.shops.length, 1205);
  assert.equal(new Set(form.props.shops.map((shop) => shop.id)).size, 1205);
});

test('detail lookup failures show a retry error, while a missing product remains 404', async () => {
  const rendered = await page('products/[id]/page.tsx', { ...catalog, products: failed })(params);
  assert.equal(nodes(rendered, 'QueryError').length, 1);
  await assert.rejects(page('products/[id]/page.tsx', { ...catalog, products: good(null) })(params), (error) => error === missing);
});

test('failed category read prevents creating a product with a silently empty category list', async () => {
  const rendered = await page('products/new/page.tsx', { product_categories: failed })();
  assert.equal(nodes(rendered, 'QueryError').length, 1);
  assert.equal(nodes(rendered, 'ProductForm').length, 0);
});

test('settings failures and missing singleton cannot become editable default values', async () => {
  const settings = { app_settings: good({ same_day_cutoff: '08:30', max_days_ahead: 60 }), delivery_windows: good([]), closed_dates: good([]) };
  for (const responses of [
    { ...settings, app_settings: failed },
    { ...settings, app_settings: good(null) },
    { ...settings, delivery_windows: failed },
    { ...settings, closed_dates: failed }
  ]) {
    const rendered = await page('settings/page.tsx', responses)();
    assert.equal(nodes(rendered, 'QueryError').length, 1);
    assert.equal(nodes(rendered, 'GeneralSettingsForm').length, 0);
  }
});

test('admin lists never present failed reads as empty directories', async () => {
  for (const [file, responses] of [
    ['customers/page.tsx', { customers: failed }],
    ['users/page.tsx', { profiles: failed }],
    ['products/page.tsx', { products: failed, product_categories: good([]) }]
  ]) {
    const rendered = await page(file, responses)(params);
    assert.equal(nodes(rendered, 'QueryError').length, 1);
    assert.equal(nodes(rendered, 'EmptyState').length, 0);
  }
});

test('customer and user detail failures do not render partial editing screens', async () => {
  const customerResponses = { customers: good({ id }), customer_branches: good([]), profiles: good([]) };
  for (const table of ['customers', 'customer_branches', 'profiles']) {
    const rendered = await page('customers/[id]/page.tsx', { ...customerResponses, [table]: failed })(params);
    assert.equal(nodes(rendered, 'QueryError').length, 1);
    assert.equal(nodes(rendered, 'CustomerForm').length, 0);
  }
  const userResponses = { profiles: good({ id, role: 'customer' }), customers: good([]) };
  for (const table of ['profiles', 'customers']) {
    const rendered = await page('users/[id]/page.tsx', { ...userResponses, [table]: failed })(params);
    assert.equal(nodes(rendered, 'QueryError').length, 1);
    assert.equal(nodes(rendered, 'EditUserForm').length, 0);
  }
});


test('admin directories paginate beyond the Data API limit with exact totals', async () => {
  const customers = Array.from({ length: 1055 }, (_, i) => ({
    id: `row-${String(i).padStart(4, '0')}`, name_ar: `اسم ${String(i).padStart(4, '0')}`, name_en: `Name ${i}`,
    is_active: true, customer_branches: [], profiles: []
  }));
  const products = customers.map((row) => ({ ...row, category_id: 'one', sort_order: 0, unit: 'piece', min_quantity: 1, lead_days: 0, daily_capacity: null }));
  const profiles = customers.map((row) => ({ ...row, full_name: row.name_ar, role: 'customer', customer: null }));
  for (const [directory, responses] of [
    ['customers', { customers: good(customers) }],
    ['products', { products: good(products), product_categories: good([{ id: 'one', name_ar: 'تصنيف', name_en: 'Category', products: [{ count: 1055 }] }]) }],
    ['users', { profiles: good(profiles) }]
  ]) {
    const rendered = await page(`${directory}/page.tsx`, responses)({ searchParams: Promise.resolve({ page: '36' }) });
    const links = nodes(rendered, 'Link').filter((link) => link.props.href.startsWith(`/admin/${directory}/row-`));
    assert.equal(links.length, 5, directory);
    assert.equal(links[0].props.href, `/admin/${directory}/row-1050`);
    assert.equal(links.at(-1).props.href, `/admin/${directory}/row-1054`);
    const [pagination] = nodes(rendered, 'Pagination');
    assert.equal(pagination.props.total, 1055);
    assert.equal(pagination.props.page, 36);
    assert.equal(pagination.props.href(35), `/admin/${directory}?page=35`);
    if (directory === 'products') assert.equal(nodes(rendered, 'Categories')[0].props.categories[0].products, 1055);
  }
});

test('user pages preserve role-first sorting before taking the page', async () => {
  const profiles = Array.from({ length: 35 }, (_, i) => ({ id: `customer-${i}`, full_name: `A customer ${i}`, role: 'customer', is_active: true, customer: null }));
  profiles.push({ id: 'owner', full_name: 'Z owner', role: 'super_admin', is_active: true, customer: null });
  const rendered = await page('users/page.tsx', { profiles: good(profiles) })(params);
  const links = nodes(rendered, 'Link').filter((link) => link.props.href.startsWith('/admin/users/') && link.props.href !== '/admin/users/new');
  assert.equal(links.length, 30);
  assert.equal(links[0].props.href, '/admin/users/owner');
});
