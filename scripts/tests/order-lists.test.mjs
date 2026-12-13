// Exercise the real server page with a small in-memory Data API replacement.
// These tests need installed development dependencies, but no Supabase account.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import * as jsxRuntime from 'react/jsx-runtime';

const root = new URL('../../', import.meta.url);

function sourceModule(file, imports = {}) {
  const source = ts.transpileModule(readFileSync(new URL(file, root), 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX
    }
  }).outputText;
  const exports = {};
  vm.runInNewContext(source, {
    exports,
    require(name) {
      assert.ok(Object.hasOwn(imports, name), `Unexpected dependency: ${name}`);
      return imports[name];
    },
    URLSearchParams
  }, { filename: file });
  return exports;
}

function historicalOrders() {
  return Array.from({ length: 210 }, (_, i) => ({
    id: `past-${i}`,
    status: 'delivered',
    delivery_date: '2026-01-01',
    created_at: String(i).padStart(4, '0')
  }));
}

function currentOrders() {
  return [
    { id: 'new-open-1', status: 'pending_approval', delivery_date: '2026-11-11', created_at: '9999' },
    { id: 'new-open-2', status: 'in_production', delivery_date: '2026-11-12', created_at: '9998' }
  ];
}

function dataQuery(dataset, fail) {
  const state = { filters: [], orders: [], from: 0, to: 999 };
  const query = {
    select() { return query; },
    in(key, values) { state.filters.push([key, values]); return query; },
    order(key, options) { state.orders.push([key, options?.ascending !== false]); return query; },
    range(from, to) { state.from = from; state.to = to; return query; },
    limit(size) { state.to = state.from + size - 1; return query; },
    then(resolve, reject) {
      if (fail) return Promise.resolve({ data: null, error: { message: 'Connection failed' }, count: null }).then(resolve, reject);
      const rows = dataset.filter((row) => state.filters.every(([key, values]) => values.includes(row[key])));
      for (let i = state.orders.length - 1; i >= 0; i--) {
        const [key, ascending] = state.orders[i];
        rows.sort((a, b) => String(a[key]).localeCompare(String(b[key])) * (ascending ? 1 : -1));
      }
      return Promise.resolve({ data: rows.slice(state.from, state.to + 1), count: rows.length, error: null }).then(resolve, reject);
    }
  };
  return query;
}

function loadPage(dataset, { fail = false } = {}) {
  const imports = {
    'react/jsx-runtime': jsxRuntime,
    'next-intl/server': { getTranslations: async () => (key) => key },
    'lucide-react': { ClipboardList: 'icon', Plus: 'plus' },
    '@/i18n/navigation': { Link: 'Link' },
    '@/lib/supabase/server': { createClient: async () => ({ from: () => dataQuery(dataset, fail) }) },
    '@/lib/orders': { ORDER_SELECT: '*' },
    '@/lib/order-rules': sourceModule('src/lib/order-rules.ts'),
    '@/components/ui/page-parts': { EmptyState: 'EmptyState', PageHeader: 'PageHeader', Section: 'Section' },
    '@/components/orders/order-list': { OrderList: 'OrderList' },
    '@/components/realtime-refresh': { RealtimeRefresh: 'RealtimeRefresh' },
    '@/components/listing/list-controls': { Pagination: 'Pagination', QueryError: 'QueryError' },
    '@/lib/listing': sourceModule('src/lib/listing.ts')
  };
  return sourceModule('src/app/[locale]/(app)/customer/orders/page.tsx', imports).default;
}

function nodesOfType(node, type, found = []) {
  if (Array.isArray(node)) node.forEach((child) => nodesOfType(child, type, found));
  else if (node?.props) {
    if (node.type === type) found.push(node);
    nodesOfType(node.props.children, type, found);
  }
  return found;
}

test('more than 200 historical orders never displace new open orders', async () => {
  const page = loadPage([...historicalOrders(), ...currentOrders()]);
  const rendered = await page({ searchParams: Promise.resolve({}) });
  const [open, past] = nodesOfType(rendered, 'OrderList');
  assert.deepEqual(open.props.orders.map((order) => order.id), ['new-open-1', 'new-open-2']);
  assert.equal(past.props.orders.length, 25);
  assert.equal(past.props.orders[0].id, 'past-209');
  assert.deepEqual(nodesOfType(rendered, 'Pagination').map((nav) => nav.props.total), [2, 210]);
});

test('past orders paginate independently and retain newest-first order', async () => {
  const page = loadPage([...historicalOrders(), ...currentOrders()]);
  const rendered = await page({ searchParams: Promise.resolve({ pastPage: '2' }) });
  const [open, past] = nodesOfType(rendered, 'OrderList');
  assert.equal(open.props.orders.length, 2);
  assert.equal(open.props.orders[0].id, 'new-open-1');
  assert.equal(past.props.orders[0].id, 'past-184');
  assert.equal(past.props.orders.at(-1).id, 'past-160');
});

test('failed reads display an error instead of an empty order history', async () => {
  const page = loadPage([], { fail: true });
  const rendered = await page({ searchParams: Promise.resolve({}) });
  assert.equal(nodesOfType(rendered, 'QueryError').length, 2);
  assert.equal(nodesOfType(rendered, 'EmptyState').length, 0);
  assert.equal(nodesOfType(rendered, 'OrderList').length, 0);
});
