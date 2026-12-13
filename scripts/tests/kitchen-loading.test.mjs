// Render the real kitchen page against a Data API replacement that enforces row limits.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import * as jsxRuntime from 'react/jsx-runtime';

const root = new URL('../../', import.meta.url);
const today = '2026-12-12';

function sourceModule(file, imports = {}) {
  const source = ts.transpileModule(readFileSync(new URL(file, root), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX }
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

function nodesOfType(node, type, found = []) {
  if (Array.isArray(node)) node.forEach((child) => nodesOfType(child, type, found));
  else if (node?.props) {
    if (node.type === type) found.push(node);
    nodesOfType(node.props.children, type, found);
  }
  return found;
}

function loadPage(size = 1205, failLater = false) {
  const dates = [];
  const order = (index) => ({
    id: `order-${index}`, order_number: index, status: 'awaiting_kitchen', revision: 1,
    kitchen_seen_revision: 1, customer: null, branch: null, window: null, order_items: []
  });
  const from = () => {
    let isOverdue = false;
    let first = 0;
    let last = 999;
    const query = {
      select() { return query; },
      eq(column, value) { if (column === 'delivery_date') dates.push(value); return query; },
      lt() { isOverdue = true; return query; },
      in() { return query; },
      order() { return query; },
      range(start, end) { first = start; last = end; return query; },
      limit(limit) { last = first + limit - 1; return query; },
      then(resolve, reject) {
        const result = isOverdue
          ? { data: [{ delivery_date: '2026-12-01' }], count: 137, error: null }
          : failLater && first > 0
            ? { data: null, count: null, error: { message: 'Lost connection' } }
            : { data: Array.from({ length: Math.max(0, Math.min(size - first, last - first + 1)) }, (_, i) => order(first + i)), count: size, error: null };
        return Promise.resolve(result).then(resolve, reject);
      }
    };
    return query;
  };
  const translations = (key, values) => values ? `${key}:${JSON.stringify(values)}` : key;
  const page = sourceModule('src/app/[locale]/(app)/kitchen/page.tsx', {
    'react/jsx-runtime': jsxRuntime,
    'next-intl/server': { getLocale: async () => 'en', getTranslations: async () => translations },
    'lucide-react': { Clock: 'Clock', MapPin: 'MapPin', MessageSquareText: 'MessageSquareText', TriangleAlert: 'TriangleAlert' },
    '@/i18n/navigation': { Link: 'Link' },
    '@/lib/supabase/server': { createClient: async () => ({ from }) },
    '@/lib/orders': { ORDER_SELECT: '*' },
    '@/lib/order-rules': sourceModule('src/lib/order-rules.ts'),
    '@/lib/listing': sourceModule('src/lib/listing.ts'),
    '@/lib/format': { riyadhToday: () => today, formatDate: (_locale, value) => value, formatNumber: (_locale, value) => String(value), hhmm: (value) => value },
    '@/components/orders/order-details': { ItemsList: 'ItemsList', OrderDiff: 'OrderDiff' },
    '@/components/orders/order-actions': { AcknowledgeChangeButton: 'AcknowledgeChangeButton', StaffActions: 'StaffActions' },
    '@/components/orders/kitchen-alerts': { KitchenAlerts: 'KitchenAlerts' },
    '@/components/print-button': { PrintButton: 'PrintButton' }
  }).default;
  return { page, dates };
}

test('busy kitchen day renders every order beyond the Data API response limit', async () => {
  const { page } = loadPage();
  const rendered = await page({ searchParams: Promise.resolve({}) });
  const actions = nodesOfType(rendered, 'StaffActions');
  assert.equal(actions.length, 1205);
  assert.equal(actions.at(-1).props.orderId, 'order-1204');
  const alerts = nodesOfType(rendered, 'KitchenAlerts');
  assert.equal(Object.keys(alerts[0].props.known).length, 1205);
});

test('kitchen overdue notice uses exact count rather than a truncated result page', async () => {
  const { page } = loadPage(1);
  const rendered = await page({ searchParams: Promise.resolve({}) });
  const overdue = nodesOfType(rendered, 'p').find((node) => node.props.children?.some?.((child) => typeof child === 'string' && child.startsWith('overdue:')));
  assert.ok(overdue);
  const message = overdue.props.children.find((child) => typeof child === 'string' && child.startsWith('overdue:'));
  assert.ok(message.includes('"count":137'));
});

test('invalid kitchen calendar date falls back to Riyadh today', async () => {
  const { page, dates } = loadPage(1);
  await page({ searchParams: Promise.resolve({ date: '2026-02-31' }) });
  assert.ok(dates.length > 0);
  assert.ok(dates.every((date) => date === today));
});

test('failure on a later kitchen page never renders a partial preparation board', async () => {
  const { page } = loadPage(1205, true);
  await assert.rejects(page({ searchParams: Promise.resolve({}) }), /ERR_DATA_LOAD/);
});
