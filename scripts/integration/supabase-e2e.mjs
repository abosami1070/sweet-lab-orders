// Integration test against a REAL Supabase stack (local `supabase start`, or a separate staging project).
// It uses real GoTrue sign-in, PostgREST RPC/RLS, parallel requests and Realtime — none are emulated.
//
// Never point this at production. It creates and then deletes tagged test shops, products, users and
// orders. Remote projects are refused unless E2E_ALLOW_REMOTE_REF equals the project ref in the URL.
//
// Local:    eval "$(npx supabase status -o env)" && npm run test:integration
// Staging:  E2E_SUPABASE_URL=https://<ref>.supabase.co E2E_SUPABASE_ANON_KEY=... \
//           E2E_SUPABASE_SERVICE_ROLE_KEY=... E2E_ALLOW_REMOTE_REF=<ref> npm run test:integration
import { randomBytes, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const env = { ...process.env };
// Without explicit E2E_* variables, read the LOCAL stack from `supabase status` (plain `eval` does not export them).
if (!env.E2E_SUPABASE_URL && !(env.API_URL && env.ANON_KEY && env.SERVICE_ROLE_KEY)) {
  try {
    const out = execFileSync('npx', ['supabase', 'status', '-o', 'env'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    for (const line of out.split('\n')) {
      const m = line.match(/^([A-Z_]+)="?(.*?)"?$/);
      if (m && ['API_URL', 'ANON_KEY', 'SERVICE_ROLE_KEY'].includes(m[1])) env[m[1]] = m[2];
    }
  } catch { /* the safety gate below explains what is missing */ }
}
const url = env.E2E_SUPABASE_URL || env.API_URL;
const anonKey = env.E2E_SUPABASE_ANON_KEY || env.ANON_KEY;
const serviceKey = env.E2E_SUPABASE_SERVICE_ROLE_KEY || env.SERVICE_ROLE_KEY;

// ---------- Safety gate (before anything is imported or written) ----------
function refuse(message) {
  console.error(`REFUSED: ${message}`);
  process.exit(2);
}
if (!url || !anonKey || !serviceKey) {
  refuse('Set E2E_SUPABASE_URL, E2E_SUPABASE_ANON_KEY and E2E_SUPABASE_SERVICE_ROLE_KEY (or run `eval "$(npx supabase status -o env)"` for local).');
}
let host;
try { host = new URL(url).hostname; } catch { refuse(`Invalid URL: ${url}`); }
const isLocal = ['localhost', '127.0.0.1', '::1', 'host.docker.internal'].includes(host);
if (!isLocal) {
  const ref = host.split('.')[0];
  if (!env.E2E_ALLOW_REMOTE_REF || env.E2E_ALLOW_REMOTE_REF !== ref) {
    refuse(`Remote project "${ref}". Set E2E_ALLOW_REMOTE_REF=${ref} only if this is a disposable STAGING project.`);
  }
  if (env.PRODUCTION_PROJECT_REF && env.PRODUCTION_PROJECT_REF === ref) refuse('This ref equals PRODUCTION_PROJECT_REF.');
}

const { createClient } = await import('@supabase/supabase-js');
const opts = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };
const service = createClient(url, serviceKey, opts);
const tag = `e2e-${Date.now().toString(36)}-${randomBytes(2).toString('hex')}`;
console.log(`Target: ${isLocal ? 'local' : host} · tag ${tag}`);

// ---------- Tiny test harness ----------
const results = [];
async function check(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`PASS ${name}`);
  } catch (error) {
    results.push({ name, ok: false, error: String(error?.message ?? error) });
    console.log(`FAIL ${name}\n     ${String(error?.message ?? error)}`);
  }
}
function assert(condition, message) { if (!condition) throw new Error(message); }
function must({ data, error }, what) {
  if (error) throw new Error(`${what}: ${error.message ?? JSON.stringify(error)}`);
  return data;
}
async function expectErr(promise, ...codes) {
  const { data, error } = await promise;
  if (!error) throw new Error(`expected ${codes.join(' | ')}, call succeeded (${JSON.stringify(data)?.slice(0, 120)})`);
  const hit = codes.find((c) => (error.message ?? '').includes(c) || error.code === c);
  if (!hit) throw new Error(`expected ${codes.join(' | ')}, got ${error.code ?? ''} ${error.message}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- Dates (Asia/Riyadh, same as app.riyadh_today) ----------
const riyadhToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(new Date());
const addDays = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

const created = { customers: [], products: [], windows: [], users: [], closedDates: [] };
const clients = {};

async function cleanup() {
  const problems = [];
  const run = async (what, p) => { const { error } = await p; if (error) problems.push(`${what}: ${error.message}`); };
  if (created.customers.length) await run('orders', service.from('orders').delete().in('customer_id', created.customers));
  for (const id of created.users) {
    const { error } = await service.auth.admin.deleteUser(id);
    if (error) problems.push(`user ${id}: ${error.message}`);
  }
  if (created.closedDates.length) await run('closed dates', service.from('closed_dates').delete().in('closed_date', created.closedDates));
  if (created.products.length) await run('products', service.from('products').delete().in('id', created.products));
  if (created.windows.length) await run('windows', service.from('delivery_windows').delete().in('id', created.windows));
  if (created.customers.length) await run('customers', service.from('customers').delete().in('id', created.customers));
  if (problems.length) console.error(`CLEANUP INCOMPLETE for tag ${tag}:\n  ${problems.join('\n  ')}`);
  else console.log(`Cleanup complete for tag ${tag}.`);
}

try {
  // ---------- Fixtures ----------
  const settings = must(await service.from('app_settings').select('same_day_cutoff, max_days_ahead').single(), 'settings');
  const closed = new Set(must(await service.from('closed_dates').select('closed_date'), 'closed dates').map((r) => r.closed_date));
  const today = riyadhToday();
  // Open dates between +2 and +6 days keep prep-time (7 days) and lead-time tests deterministic.
  const open = [];
  for (let n = 2; n <= Math.min(6, settings.max_days_ahead); n++) if (!closed.has(addDays(today, n))) open.push(addDays(today, n));
  if (open.length < 3) throw new Error('Need three open delivery dates within +2..+6 days and max_days_ahead >= 4.');
  const [dA, dB, dC] = open;

  const customers = must(await service.from('customers').insert([
    { name_ar: `محل أ ${tag}`, name_en: `Shop A ${tag}` },
    { name_ar: `محل ب ${tag}`, name_en: `Shop B ${tag}` }
  ]).select('id'), 'customers');
  const [shopA, shopB] = customers.map((c) => c.id);
  created.customers.push(shopA, shopB);

  const productRows = {
    basic: { min_quantity: 1, quantity_step: 1 },
    step: { min_quantity: 2, quantity_step: 2 },
    lead: { min_quantity: 1, quantity_step: 1 },
    prep: { min_quantity: 1, quantity_step: 1, prep_minutes: 10080 },
    retire: { min_quantity: 1, quantity_step: 1 },
    cap: { min_quantity: 1, quantity_step: 1, daily_capacity: 10 },
    race: { min_quantity: 1, quantity_step: 1, daily_capacity: 5 }
  };
  const P = {};
  for (const [key, extra] of Object.entries(productRows)) {
    const row = must(await service.from('products').insert({ name_ar: `${key} ${tag}`, name_en: `${key} ${tag}`, ...extra }).select('id').single(), `product ${key}`);
    P[key] = row.id;
    created.products.push(row.id);
  }
  const win = must(await service.from('delivery_windows').insert({ label_ar: `فترة ${tag}`, label_en: `Window ${tag}`, start_time: '09:00', end_time: '11:00' }).select('id').single(), 'window');
  created.windows.push(win.id);
  const early = must(await service.from('delivery_windows').insert({ label_ar: `مبكرة ${tag}`, label_en: `Early ${tag}`, start_time: '00:00', end_time: '00:30' }).select('id').single(), 'early window');
  created.windows.push(early.id);

  const passwords = {};
  async function makeUser(key, appMeta) {
    const email = `${tag}-${key}@example.com`;
    const password = `${randomBytes(18).toString('base64url')}Aa9!`;
    const { data, error } = await service.auth.admin.createUser({
      email, password, email_confirm: true, app_metadata: appMeta, user_metadata: { full_name: `${key} ${tag}` }
    });
    if (error) throw new Error(`create ${key}: ${error.message}`);
    created.users.push(data.user.id);
    passwords[key] = { email, password, id: data.user.id };
    const client = createClient(url, anonKey, opts);
    const signIn = await client.auth.signInWithPassword({ email, password });
    if (signIn.error) throw new Error(`sign in ${key}: ${signIn.error.message}`);
    clients[key] = client;
  }
  await makeUser('custA', { role: 'customer', customer_id: shopA, is_active: true });
  await makeUser('custB', { role: 'customer', customer_id: shopB, is_active: true });
  await makeUser('admin', { role: 'admin', is_active: true });
  await makeUser('kitchen', { role: 'kitchen_staff', is_active: true });
  await makeUser('inactive', { role: 'customer', customer_id: shopA, is_active: false });
  const { custA, custB, admin, kitchen } = clients;
  const anon = createClient(url, anonKey, opts);

  const items = (...pairs) => pairs.map(([product_id, quantity, notes]) => ({ product_id, quantity, ...(notes ? { notes } : {}) }));
  const place = (client, date, list, extra = {}) => client.rpc('place_order', {
    p_client_request_id: extra.requestId ?? randomUUID(), p_delivery_date: date, p_items: list,
    p_delivery_window_id: extra.window ?? null, p_branch_id: null, p_notes: extra.notes ?? null, p_customer_id: extra.customerId ?? null
  });
  const update = (client, order, revision, date, list, extra = {}) => client.rpc('update_order', {
    p_order_id: order, p_expected_revision: revision, p_delivery_date: date, p_items: list,
    p_delivery_window_id: extra.window ?? null, p_notes: extra.notes ?? null, p_reason: extra.reason ?? null
  });
  const move = (client, order, to, revision, reason = null) =>
    client.rpc('transition_order', { p_order_id: order, p_to: to, p_reason: reason, p_expected_revision: revision });
  const getOrder = async (id) => must(await service.from('orders').select('*, order_items(*)').eq('id', id).single(), 'read order');

  // =====================================================================
  // 1) Create, edit, approve, through to delivery
  // =====================================================================
  let o1;
  await check('1.1 customer places an order (pending approval, revision 1)', async () => {
    const reqId = randomUUID();
    o1 = must(await place(custA, dA, items([P.basic, 2]), { requestId: reqId }), 'place');
    assert(o1.status === 'pending_approval' && o1.revision === 1, `got ${o1.status}/${o1.revision}`);
    const again = must(await place(custA, dA, items([P.basic, 2]), { requestId: reqId }), 'retry');
    assert(again.id === o1.id, 'retry with the same request id created a second order');
  });
  await check('1.2 five parallel submissions with one request id create one order', async () => {
    const reqId = randomUUID();
    const res = await Promise.all(Array.from({ length: 5 }, () => place(custA, dA, items([P.basic, 1]), { requestId: reqId })));
    const ids = new Set(res.map((r) => must(r, 'parallel place').id));
    const rows = must(await service.from('orders').select('id').eq('client_request_id', reqId), 'count');
    assert(ids.size === 1 && rows.length === 1, `ids=${ids.size} rows=${rows.length}`);
  });
  await check('1.3 other shop, kitchen (before approval) and anonymous cannot see it', async () => {
    assert(must(await custB.from('orders').select('id').eq('id', o1.id), 'B').length === 0, 'shop B sees it');
    await expectErr(move(custB, o1.id, 'cancelled', 1), 'ERR_NOT_FOUND');
    assert(must(await kitchen.from('orders').select('id').eq('id', o1.id), 'kitchen').length === 0, 'kitchen sees pending order');
    const a = await anon.from('orders').select('id').eq('id', o1.id);
    assert(a.error || (a.data ?? []).length === 0, 'anonymous read returned rows');
  });
  await check('1.4 approval must name the reviewed revision', async () => {
    await expectErr(move(admin, o1.id, 'awaiting_kitchen', null), 'ERR_STALE_REVISION');
    await expectErr(move(custA, o1.id, 'awaiting_kitchen', 1), 'ERR_TRANSITION_NOT_ALLOWED');
    const r = must(await move(admin, o1.id, 'awaiting_kitchen', 1), 'approve');
    assert(r.status === 'awaiting_kitchen', r.status);
  });
  await check('1.5 kitchen acknowledges, produces, readies and delivers', async () => {
    assert(must(await kitchen.from('orders').select('id').eq('id', o1.id), 'kitchen').length === 1, 'kitchen cannot see approved order');
    await expectErr(move(kitchen, o1.id, 'ready', 1), 'ERR_TRANSITION_NOT_ALLOWED');
    const ack = must(await move(kitchen, o1.id, 'acknowledged', 1), 'ack');
    assert(ack.kitchen_seen_revision === 1, `seen ${ack.kitchen_seen_revision}`);
    for (const to of ['in_production', 'ready', 'delivered']) must(await move(kitchen, o1.id, to, 1), to);
    const final = await getOrder(o1.id);
    assert(final.status === 'delivered' && final.delivered_at, final.status);
  });
  await check('1.6 audit trail has every step with an actor; delivered order is locked', async () => {
    const ev = must(await service.from('order_events').select('event_type, actor_id').eq('order_id', o1.id), 'events');
    assert(ev.length >= 6 && ev.every((e) => e.actor_id), `events=${ev.length}`);
    await expectErr(update(custA, o1.id, 1, dA, items([P.basic, 3])), 'ERR_ORDER_LOCKED');
  });
  await check('1.7 returned (previously approved) order: customer edits without reason, goes back to approval', async () => {
    const o = must(await place(custA, dA, items([P.basic, 1])), 'place');
    must(await move(admin, o.id, 'awaiting_kitchen', 1), 'approve');
    await expectErr(move(admin, o.id, 'needs_review', 1), 'ERR_REASON_REQUIRED');
    must(await move(admin, o.id, 'needs_review', 1, 'please confirm quantity'), 'needs review');
    const edited = must(await update(custA, o.id, 1, dA, items([P.basic, 2])), 'customer edit');
    assert(edited.status === 'pending_approval' && edited.revision === 2, `${edited.status}/${edited.revision}`);
    must(await move(custA, o.id, 'cancelled', 2), 'customer cancels pending');
  });

  // =====================================================================
  // 2) Retired products are preserved when editing an old order
  // =====================================================================
  await check('2.x retired product: kept, reducible, removable; never increased or moved', async () => {
    const o = must(await place(custA, dA, items([P.retire, 4], [P.basic, 1])), 'place');
    must(await service.from('products').update({ is_active: false, name_en: `renamed ${tag}`, name_ar: `اسم جديد ${tag}` }).eq('id', P.retire), 'retire');
    let r = must(await update(custA, o.id, 1, dA, items([P.retire, 4], [P.basic, 1]), { notes: 'notes only' }), 'notes edit');
    const row = (await getOrder(o.id)).order_items.find((i) => i.product_id === P.retire);
    assert(row && row.product_name_en === `retire ${tag}`, `snapshot changed to ${row?.product_name_en}`);
    await expectErr(update(custA, o.id, r.revision, dA, items([P.retire, 5], [P.basic, 1]), { notes: 'notes only' }), 'ERR_PRODUCT_UNAVAILABLE');
    await expectErr(update(custA, o.id, r.revision, dB, items([P.retire, 4], [P.basic, 1]), { notes: 'notes only' }), 'ERR_PRODUCT_UNAVAILABLE');
    r = must(await update(custA, o.id, r.revision, dA, items([P.retire, 3], [P.basic, 1]), { notes: 'notes only' }), 'reduce');
    await expectErr(update(custA, o.id, r.revision, dA, items([P.retire, 3], [P.basic, 1]), { notes: 'notes only' }), 'ERR_NO_CHANGES');
    r = must(await update(custA, o.id, r.revision, dA, items([P.basic, 1]), { notes: 'notes only' }), 'remove');
    assert((await getOrder(o.id)).order_items.length === 1, 'removed item still present');
    await expectErr(place(custA, dA, items([P.retire, 1])), 'ERR_PRODUCT_UNAVAILABLE');
    // Production plan keeps one row per product and unit.
    const plan = must(await service.from('production_plan').select('product_id').eq('product_id', P.basic).eq('delivery_date', dA), 'plan');
    assert(plan.length === 1, `plan rows ${plan.length}`);
  });

  // =====================================================================
  // 3) Change diffs and kitchen acknowledgement of the right revision
  // =====================================================================
  await check('3.x kitchen must acknowledge exactly the displayed revision before continuing', async () => {
    const o = must(await place(custA, dA, items([P.basic, 1])), 'place');
    must(await move(admin, o.id, 'awaiting_kitchen', 1), 'approve');
    must(await move(kitchen, o.id, 'acknowledged', 1), 'ack receipt');
    await expectErr(update(admin, o.id, 1, dA, items([P.basic, 2])), 'ERR_REASON_REQUIRED');
    must(await update(admin, o.id, 1, dA, items([P.basic, 2]), { reason: 'shop called' }), 'edit r2');
    must(await update(admin, o.id, 2, dA, items([P.basic, 2], [P.step, 2]), { reason: 'add trays' }), 'edit r3');
    await expectErr(move(kitchen, o.id, 'in_production', 3), 'ERR_CHANGE_NOT_ACKNOWLEDGED');
    await expectErr(kitchen.rpc('acknowledge_order_change', { p_order_id: o.id, p_expected_revision: 2 }), 'ERR_STALE_REVISION');
    await expectErr(kitchen.rpc('acknowledge_order_change', { p_order_id: o.id, p_expected_revision: null }), 'ERR_STALE_REVISION');
    // What the kitchen page composes: first unseen "before" vs last "after", read under kitchen RLS.
    const edits = must(await kitchen.from('order_events').select('revision, changes').eq('order_id', o.id)
      .eq('event_type', 'items_edited').gt('revision', 1).order('revision'), 'kitchen reads edits');
    assert(edits.length === 2 && edits[1].revision === 3, `edits ${edits.length}`);
    const before = edits[0].changes.before.items, after = edits[1].changes.after.items;
    assert(before.length === 1 && Number(before[0].quantity) === 1, 'before snapshot wrong');
    assert(after.length === 2 && after.some((i) => i.product_id === P.step), 'after snapshot wrong');
    const seen = must(await kitchen.rpc('acknowledge_order_change', { p_order_id: o.id, p_expected_revision: 3 }), 'ack change');
    assert(seen.kitchen_seen_revision === 3, `seen ${seen.kitchen_seen_revision}`);
    must(await move(kitchen, o.id, 'in_production', 3), 'start');
    await expectErr(move(admin, o.id, 'cancelled', 3), 'ERR_REASON_REQUIRED');
    must(await move(admin, o.id, 'cancelled', 3, 'shop closed'), 'cancel');
    assert(must(await kitchen.from('orders').select('status').eq('id', o.id), 'kitchen sees cancel')[0]?.status === 'cancelled', 'kitchen lost the cancelled order');
  });

  // =====================================================================
  // 4) Delivery dates, preparation time and capacity
  // =====================================================================
  await check('4.1 date rules: past, too far, closed day, elapsed window/cutoff', async () => {
    await expectErr(place(custA, addDays(today, -1), items([P.basic, 1])), 'ERR_DATE_IN_PAST');
    await expectErr(place(custA, addDays(today, settings.max_days_ahead + 1), items([P.basic, 1])), 'ERR_DATE_TOO_FAR');
    must(await service.from('closed_dates').insert({ closed_date: dC, reason_en: tag }), 'close day');
    created.closedDates.push(dC);
    await expectErr(place(custA, dC, items([P.basic, 1])), 'ERR_DATE_CLOSED');
    must(await service.from('closed_dates').delete().eq('closed_date', dC), 'reopen day');
    created.closedDates.splice(created.closedDates.indexOf(dC), 1);
    await expectErr(place(custA, today, items([P.basic, 1]), { window: early.id }), 'ERR_WINDOW_PASSED', 'ERR_CUTOFF_PASSED', 'ERR_DATE_CLOSED');
  });
  await check('4.2 preparation time and lead time (untouched items are not re-checked)', async () => {
    await expectErr(place(custA, dA, items([P.prep, 1])), 'ERR_PREP_TIME');
    const o = must(await place(custA, dA, items([P.lead, 1])), 'place');
    must(await service.from('products').update({ lead_days: 30 }).eq('id', P.lead), 'raise lead time');
    const r = must(await update(custA, o.id, 1, dA, items([P.lead, 1], [P.basic, 1])), 'add another item');
    await expectErr(update(custA, o.id, r.revision, dA, items([P.lead, 2], [P.basic, 1])), 'ERR_LEAD_TIME');
    await expectErr(update(custA, o.id, r.revision, dB, items([P.lead, 1], [P.basic, 1])), 'ERR_LEAD_TIME');
  });
  await check('4.3 capacity, lowered capacity and min/step on changed quantities', async () => {
    const o = must(await place(custA, dB, items([P.cap, 8])), 'place 8 of 10');
    await expectErr(place(custB, dB, items([P.cap, 3])), 'ERR_CAPACITY_EXCEEDED');
    must(await service.from('product_capacity_overrides').insert({ product_id: P.cap, capacity_date: dB, max_quantity: 6 }), 'lower capacity');
    const r = must(await update(custA, o.id, 1, dB, items([P.cap, 8], [P.basic, 1])), 'untouched booking survives');
    await expectErr(update(custA, o.id, r.revision, dB, items([P.cap, 9], [P.basic, 1])), 'ERR_CAPACITY_EXCEEDED');
    await expectErr(place(custA, dB, items([P.step, 3])), 'ERR_QUANTITY_STEP');
    const s = must(await place(custA, dB, items([P.step, 6])), 'place step');
    await expectErr(update(custA, s.id, 1, dB, items([P.step, 1])), 'ERR_QUANTITY_BELOW_MIN');
    await expectErr(update(custA, s.id, 1, dB, items([P.step, 3])), 'ERR_QUANTITY_STEP');
    must(await update(custA, s.id, 1, dB, items([P.step, 4])), 'valid reduction');
  });
  await check('4.3b remaining capacity over the Data API equals what the database accepts (phase 3)', async () => {
    const day = dC;
    const read = async (client, exclude = null) => must(await client.rpc('capacity_remaining', { p_delivery_date: day, p_exclude_order: exclude }), 'capacity_remaining')
      .find((r) => r.product_id === P.cap);
    const before = await read(custA);
    assert(before && before.capacity === null, 'customer must not see the capacity itself');
    const left = Number(before.remaining);
    const staff = await read(admin);
    assert(Number(staff.capacity) === 10, `staff capacity ${staff.capacity}`);
    if (left > 0) {
      await expectErr(place(custB, day, items([P.cap, left + 1])), 'ERR_CAPACITY_EXCEEDED');
      const o = must(await place(custB, day, items([P.cap, left])), 'book exactly the remaining');
      assert(Number((await read(custA)).remaining) === 0, 'remaining reaches zero');
      assert(Number((await read(custB, o.id)).remaining) === left, 'own order excluded while editing');
      must(await move(custB, o.id, 'cancelled', 1), 'free the day again');
    }
    await expectErr(custA.rpc('capacity_overview', { p_from: day, p_to: day, p_product_id: null }), 'ERR_FORBIDDEN');
    const unitChange = await admin.from('products').update({ unit: 'box' }).eq('id', P.cap).select('id');
    assert(unitChange.error && unitChange.error.message.includes('ERR_UNIT_LOCKED'), 'ordered product unit must be frozen');
  });
  await check('4.4 parallel orders from two shops never exceed capacity (real concurrent sessions)', async () => {
    const res = await Promise.all(Array.from({ length: 10 }, (_, i) => place(i % 2 ? custB : custA, dC, items([P.race, 1]))));
    const ok = res.filter((r) => !r.error).length;
    const bad = res.filter((r) => r.error && !r.error.message.includes('ERR_CAPACITY_EXCEEDED'));
    const booked = must(await service.from('order_items').select('quantity').eq('product_id', P.race), 'booked')
      .reduce((s, r) => s + Number(r.quantity), 0);
    assert(bad.length === 0, `unexpected errors: ${bad.map((r) => r.error.message).join('; ')}`);
    assert(ok === 5 && booked === 5, `accepted=${ok} booked=${booked} (capacity 5)`);
  });
  await check('4.5 retired delivery window: same-schedule edits keep it, new demand must choose another', async () => {
    const o = must(await place(custA, dA, items([P.basic, 1]), { window: win.id }), 'place');
    must(await service.from('delivery_windows').update({ is_active: false }).eq('id', win.id), 'retire window');
    const r = must(await update(custA, o.id, 1, dA, items([P.basic, 1]), { window: win.id, notes: 'gate 2' }), 'notes edit');
    await expectErr(update(custA, o.id, r.revision, dA, items([P.basic, 2]), { window: win.id, notes: 'gate 2' }), 'ERR_WINDOW_INVALID');
    must(await update(custA, o.id, r.revision, dA, items([P.basic, 2]), { notes: 'gate 2' }), 'without the window');
  });

  // =====================================================================
  // 5) Password setup links and account permissions
  // =====================================================================
  await check('5.1 role and account permissions enforced by the database', async () => {
    const own = await custA.from('profiles').update({ role: 'admin' }).eq('id', passwords.custA.id).select();
    assert(own.error, 'customer could change own role');
    assert(must(await custA.from('profiles').select('id'), 'profiles').length === 1, 'customer sees other profiles');
    await expectErr(custA.rpc('admin_update_profile', { p_user_id: passwords.custA.id, p_role: 'admin', p_customer_id: null, p_is_active: true }), 'ERR_FORBIDDEN');
    await expectErr(admin.rpc('admin_update_profile', { p_user_id: passwords.custB.id, p_role: 'admin', p_customer_id: null, p_is_active: true }), 'ERR_FORBIDDEN');
    await expectErr(admin.rpc('admin_update_profile', { p_user_id: passwords.kitchen.id, p_role: 'kitchen_staff', p_customer_id: null, p_is_active: false }), 'ERR_FORBIDDEN');
    await expectErr(place(kitchen, dA, items([P.basic, 1])), 'ERR_FORBIDDEN');
    await expectErr(place(clients.inactive, dA, items([P.basic, 1])), 'ERR_FORBIDDEN');
    must(await admin.rpc('admin_update_profile', { p_user_id: passwords.custB.id, p_role: 'customer', p_customer_id: shopB, p_is_active: false }), 'deactivate B');
    await expectErr(place(custB, dA, items([P.basic, 1])), 'ERR_FORBIDDEN');
    must(await admin.rpc('admin_update_profile', { p_user_id: passwords.custB.id, p_role: 'customer', p_customer_id: shopB, p_is_active: true }), 'reactivate B');
    must(await place(custB, dA, items([P.basic, 1])), 'B orders again');
  });
  await check('5.2 password setup link: one-time use, revokes old sessions, new password works', async () => {
    const link = must(await service.auth.admin.generateLink({ type: 'recovery', email: passwords.custA.email }), 'generate link');
    const token = link.properties?.hashed_token;
    assert(/^[a-f0-9]{40,128}$/i.test(token ?? ''), `token format not accepted by /login/setup: ${token}`);
    const setup = createClient(url, anonKey, opts);
    const v = await setup.auth.verifyOtp({ token_hash: token, type: 'recovery' });
    assert(!v.error && v.data.session, `verify failed: ${v.error?.message}`);
    const newPassword = `${randomBytes(18).toString('base64url')}Bb8!`;
    must(await setup.auth.updateUser({ password: newPassword }), 'update password');
    const out = await setup.auth.signOut({ scope: 'global' });
    assert(!out.error, `global sign-out failed: ${out.error?.message}`);
    const reuse = await createClient(url, anonKey, opts).auth.verifyOtp({ token_hash: token, type: 'recovery' });
    assert(reuse.error, 'setup link worked twice');
    const refreshed = await custA.auth.refreshSession();
    assert(refreshed.error, 'old refresh token still works after password setup');
    const oldLogin = await createClient(url, anonKey, opts).auth.signInWithPassword({ email: passwords.custA.email, password: passwords.custA.password });
    assert(oldLogin.error, 'old password still works');
    const fresh = createClient(url, anonKey, opts);
    must(await fresh.auth.signInWithPassword({ email: passwords.custA.email, password: newPassword }), 'new password sign-in');
    clients.custA = fresh;
  });

  // =====================================================================
  // Realtime respects RLS (kitchen gets approved order; other shop gets nothing)
  // =====================================================================
  await check('R.1 Realtime: kitchen is notified of approval, other shop is not', async () => {
    const seen = { kitchen: [], custB: [] };
    const channels = [];
    for (const key of ['kitchen', 'custB']) {
      const client = clients[key];
      const { data } = await client.auth.getSession();
      client.realtime.setAuth(data.session.access_token);
      const ch = client.channel(`${tag}-${key}`).on('postgres_changes', { event: '*', schema: 'public', table: 'orders' }, (p) => seen[key].push(p.new?.id));
      await new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error(`${key} channel not subscribed`)), 10000);
        ch.subscribe((s) => { if (s === 'SUBSCRIBED') { clearTimeout(t); resolve(); } });
      });
      channels.push([client, ch]);
    }
    const o = must(await place(clients.custA, dA, items([P.basic, 1])), 'place');
    must(await move(admin, o.id, 'awaiting_kitchen', 1), 'approve');
    for (let i = 0; i < 40 && !seen.kitchen.includes(o.id); i++) await sleep(250);
    await sleep(1000);
    for (const [client, ch] of channels) await client.removeChannel(ch);
    assert(seen.kitchen.includes(o.id), 'kitchen did not receive the approval event (is Realtime enabled for public.orders?)');
    assert(!seen.custB.includes(o.id), 'another shop received this order over Realtime');
  });
} catch (error) {
  results.push({ name: 'setup', ok: false, error: String(error?.message ?? error) });
  console.error(`SETUP FAILED: ${error?.message ?? error}`);
} finally {
  for (const c of Object.values(clients)) await c.removeAllChannels?.();
  await cleanup();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed against ${isLocal ? 'local Supabase' : host}.`);
if (failed.length) {
  console.log(failed.map((f) => `- ${f.name}: ${f.error}`).join('\n'));
  process.exitCode = 1;
}
