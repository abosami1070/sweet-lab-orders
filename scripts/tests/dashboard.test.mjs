// Execute the real server component without a Supabase account or a browser.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import * as jsxRuntime from 'react/jsx-runtime';

const root = new URL('../../', import.meta.url);
function dashboard(result) {
  const imports = {
    'react/jsx-runtime': jsxRuntime,
    'next-intl/server': {
      getLocale: async () => 'en',
      getTranslations: async () => (key) => key
    },
    'lucide-react': { ArrowUpRight: 'icon', ChevronLeft: 'icon', ClipboardList: 'icon', Plus: 'icon' },
    '@/i18n/navigation': { Link: 'Link' },
    '@/lib/supabase/server': {
      createClient: async () => ({
        from(table) {
          assert.equal(table, 'order_status_counts');
          return { select: async () => result };
        }
      })
    },
    '@/lib/format': { formatNumber: (_locale, value) => String(value) },
    '@/lib/nav': { navForRole: () => [{ href: '/customer', key: 'home' }, { href: '/customer/orders', key: 'myOrders' }] },
    './status-badge': { StatusBadge: 'StatusBadge' },
    './realtime-refresh': { RealtimeRefresh: 'RealtimeRefresh' },
    './listing/list-controls': { QueryError: 'QueryError' }
  };
  const source = ts.transpileModule(readFileSync(new URL('src/components/role-home.tsx', root), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX }
  }).outputText;
  const exports = {};
  vm.runInNewContext(source, {
    exports,
    require(name) {
      assert.ok(Object.hasOwn(imports, name), `Unexpected dependency: ${name}`);
      return imports[name];
    }
  });
  return exports.RoleHome({ profile: { id: 'customer-1', role: 'customer', full_name: 'Shop owner', customer: { name_ar: 'المحل', name_en: 'Shop' } } });
}

function nodes(node, predicate, found = []) {
  if (Array.isArray(node)) node.forEach((child) => nodes(child, predicate, found));
  else if (node?.props) {
    if (predicate(node)) found.push(node);
    nodes(node.props.children, predicate, found);
  }
  return found;
}
const textNode = (value) => (node) => node.props.children === value;

test('a failed dashboard query shows an error without zero counts or an empty-state claim', async () => {
  for (const data of [null, [{ status: 'ready', total: 10 }]]) {
    const rendered = await dashboard({ data, error: { message: 'Connection failed' } });
    assert.equal(nodes(rendered, (node) => node.type === 'QueryError').length, 1);
    assert.equal(nodes(rendered, (node) => node.type === 'StatusBadge').length, 0);
    assert.equal(nodes(rendered, textNode('emptyCustomer')).length, 0);
    assert.equal(nodes(rendered, textNode('openOrders')).length, 0);
    assert.equal(nodes(rendered, (node) => node.type === 'Link' && node.props.href === '/customer/orders').length, 1);
  }
});

test('a successful empty dashboard displays zero counts and the customer empty state', async () => {
  const rendered = await dashboard({ data: [], error: null });
  assert.equal(nodes(rendered, (node) => node.type === 'QueryError').length, 0);
  assert.equal(nodes(rendered, (node) => node.type === 'StatusBadge').length, 6);
  assert.equal(nodes(rendered, (node) => node.type === 'p' && node.props.children === '0').length, 6);
  assert.equal(nodes(rendered, textNode('emptyCustomer')).length, 1);
});

test('acknowledged customer orders remain visible and contribute to the open-order total', async () => {
  const rendered = await dashboard({ data: [{ status: 'acknowledged', total: 7 }, { status: 'ready', total: 2 }], error: null });
  const cards = nodes(rendered, (node) => node.type === 'li' && nodes(node, (child) => child.type === 'StatusBadge').length > 0);
  const acknowledged = cards.find((card) => nodes(card, (child) => child.type === 'StatusBadge' && child.props.status === 'acknowledged').length > 0);
  assert.ok(acknowledged, 'Acknowledged orders need a visible status card');
  assert.equal(nodes(acknowledged, (node) => node.type === 'p' && node.props.children === '7').length, 1);
  assert.equal(nodes(rendered, (node) => node.type === 'span' && node.props.children === '9').length, 1);
  assert.equal(nodes(rendered, textNode('emptyCustomer')).length, 0);
});
