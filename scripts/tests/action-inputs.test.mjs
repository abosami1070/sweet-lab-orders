import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const root = new URL('../../', import.meta.url);
function load(file, imports = {}) {
  const source = ts.transpileModule(readFileSync(new URL(file, root), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  const exports = {};
  vm.runInNewContext(source, {
    exports, Date, URLSearchParams, process: { env: {} },
    require(name) {
      assert.ok(Object.hasOwn(imports, name), `Unexpected dependency ${name}`);
      return imports[name];
    }
  }, { filename: file });
  return exports;
}

const id = '11111111-1111-4111-8111-111111111111';
const valid = () => ({
  requestId: id, orderId: id, expectedRevision: 2,
  deliveryDate: '2028-02-29', windowId: null, branchId: null,
  notes: '  delivery note  ', items: [{ product_id: id, quantity: 3, notes: '  row note  ' }]
});
function orderActions(active = true) {
  const calls = [];
  const actions = load('src/lib/actions/orders.ts', {
    'next/cache': { revalidatePath: () => calls.push(['refresh']) },
    '@/lib/auth': { getCurrentProfile: async () => ({ is_active: active, role: 'customer' }) },
    '@/lib/forms': load('src/lib/forms.ts'),
    '@/lib/listing': load('src/lib/listing.ts'),
    '@/lib/paged': load('src/lib/paged.ts'),
    '@/types/app': load('src/types/app.ts'),
    '@/lib/supabase/server': { createClient: async () => ({
      rpc(name, args) {
        calls.push([name, args]);
        const result = name === 'capacity_remaining'
          ? { data: [{ product_id: id, remaining: '6.5' }], error: null }
          : { data: { id, revision: 3 }, error: null };
        const q = { order() { return q; }, range() { return q; }, then: (resolve, reject) => Promise.resolve(result).then(resolve, reject) };
        return q;
      }
    }) }
  });
  return { actions, calls };
}

test('malformed order payloads return form errors without writing to the database', async () => {
  const { actions, calls } = orderActions();
  for (const action of [actions.placeOrder, actions.updateOrder]) {
    for (const input of [null, undefined, [], false, 42, 'order', {},
      { ...valid(), reason: 42 }, { ...valid(), customerId: 'invalid' },
      { ...valid(), items: [null] }, { ...valid(), items: [{ product_id: id, quantity: Infinity }] },
      { ...valid(), windowId: {} }, { ...valid(), notes: [] }]) {
      const result = await action(input);
      assert.equal(result.ok, false);
      assert.equal(typeof result.error, 'string');
    }
  }
  assert.equal(calls.length, 0);
});

test('impossible calendar dates are rejected before the database RPC', async () => {
  const { actions, calls } = orderActions();
  for (const deliveryDate of ['2027-02-29', '2028-04-31', '2028-13-01', '2028-00-01']) {
    const result = await actions.placeOrder({ ...valid(), deliveryDate });
    assert.equal(result.ok, false);
    assert.equal(result.error, 'errors.ERR_DATE_REQUIRED');
  }
  assert.equal(calls.length, 0);
});

test('valid leap-day orders retain quantities and normalize notes', async () => {
  const { actions, calls } = orderActions();
  assert.equal((await actions.placeOrder(valid())).ok, true);
  assert.equal(calls[0][0], 'place_order');
  assert.equal(calls[0][1].p_delivery_date, '2028-02-29');
  assert.equal(calls[0][1].p_items[0].quantity, 3);
  assert.equal(calls[0][1].p_items[0].notes, 'row note');
  assert.equal(calls[0][1].p_notes, 'delivery note');
  assert.equal(calls[0][1].p_customer_id, null);
});

test('malformed transition reasons and unsafe revisions never reach the RPC', async () => {
  const { actions, calls } = orderActions();
  assert.equal((await actions.transitionOrder(id, 'cancelled', { text: 'reason' }, 2)).error, 'forms.errors.invalidValue');
  assert.equal((await actions.transitionOrder(id, 'cancelled', null, Number.MAX_SAFE_INTEGER + 1)).error, 'errors.ERR_STALE_REVISION');
  assert.equal((await actions.acknowledgeChange(id, Number.MAX_SAFE_INTEGER + 1)).ok, false);
  assert.equal(calls.length, 0);
});

test('remaining capacity is read for a real calendar day and only the caller\'s order id', async () => {
  const { actions, calls } = orderActions();
  for (const [date, orderId] of [['2027-02-29', null], [null, null], ['2028-02-29', 'not-a-uuid'], ['2028-02-29', 42]]) {
    assert.equal((await actions.loadRemainingCapacity(date, orderId)).ok, false);
  }
  assert.equal(calls.length, 0);
  const result = await actions.loadRemainingCapacity('2028-02-29', id);
  assert.equal(result.ok, true);
  assert.equal(result.date, '2028-02-29');
  assert.equal(result.remaining[id], 6.5);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [['capacity_remaining', { p_delivery_date: '2028-02-29', p_exclude_order: id }]]);
  const inactive = orderActions(false);
  assert.equal((await inactive.actions.loadRemainingCapacity('2028-02-29')).error, 'errors.ERR_FORBIDDEN');
  assert.equal(inactive.calls.length, 0);
});

test('inactive accounts cannot submit otherwise valid order requests', async () => {
  const { actions, calls } = orderActions(false);
  assert.equal((await actions.placeOrder(valid())).error, 'errors.ERR_FORBIDDEN');
  assert.equal((await actions.updateOrder(valid())).error, 'errors.ERR_FORBIDDEN');
  assert.equal(calls.length, 0);
});

test('a valid session without a profile is sent to a login URL the middleware will keep public', async () => {
  const redirects = [];
  const auth = load('src/lib/auth.ts', {
    'server-only': {},
    react: { cache: (fn) => fn },
    '@/i18n/navigation': { redirect: (value) => { redirects.push(value); throw new Error('redirect'); } },
    '@/lib/nav': { homeFor: () => '/customer' },
    '@/lib/supabase/server': { createClient: async () => ({
      auth: { getUser: async () => ({ data: { user: { id } } }) },
      from: () => ({ select() { return this; }, eq() { return this; }, single: async () => ({ data: null }) })
    }) }
  });
  await assert.rejects(auth.requireProfile('ar'), /redirect/);
  assert.equal(redirects[0].href.pathname, '/login');
  assert.equal(redirects[0].href.query.error, 'inactiveAccount');

  const response = { headers: { get: () => null }, cookies: { getAll: () => [], set() {} } };
  const { middleware } = load('src/middleware.ts', {
    'next/server': { NextResponse: { redirect: () => { throw new Error('login loop'); } } },
    'next-intl/middleware': { default: () => () => response },
    '@supabase/ssr': { createServerClient: () => ({ auth: { getUser: async () => ({ data: { user: { id } } }) } }) },
    './i18n/routing': { routing: { locales: ['ar', 'en'], defaultLocale: 'ar' } }
  });
  assert.equal(await middleware({
    cookies: { getAll: () => [] },
    nextUrl: { pathname: '/ar/login', searchParams: new URLSearchParams(redirects[0].href.query) }
  }), response);
});
