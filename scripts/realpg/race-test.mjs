// Real multi-session concurrency checks on PostgreSQL (independent connections and transactions).
// usage: node scripts/realpg/race-test.mjs <database>   (normally via npm run test:db:realpg)
import pg from 'pg';
import { randomUUID } from 'node:crypto';

const database = process.argv[2];
// Connection comes from the standard PG* variables (PGHOST, PGPORT, PGUSER); run.sh checks it is local.
const cfg = { database };
const admin = new pg.Client(cfg);
await admin.connect();
const results = [];
const check = (name, ok, detail) => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` [${detail}]` : ''}`); };

const tag = randomUUID().slice(0, 8);
const ids = { shopA: randomUUID(), shopB: randomUUID(), product: randomUUID(), owners: [randomUUID(), randomUUID()], custA: randomUUID(), custB: randomUUID() };
await admin.query(`insert into public.customers (id, name_ar, name_en) values ($1, 'أ ${tag}', 'A ${tag}'), ($2, 'ب ${tag}', 'B ${tag}')`, [ids.shopA, ids.shopB]);
await admin.query(`insert into public.products (id, name_ar, name_en, min_quantity, quantity_step, daily_capacity) values ($1, 'سباق ${tag}', 'Race ${tag}', 1, 1, 5)`, [ids.product]);
const users = [
  [ids.custA, { role: 'customer', customer_id: ids.shopA, is_active: true }],
  [ids.custB, { role: 'customer', customer_id: ids.shopB, is_active: true }],
  [ids.owners[0], { role: 'super_admin', is_active: true }],
  [ids.owners[1], { role: 'super_admin', is_active: true }]
];
for (const [id, meta] of users) {
  await admin.query(`insert into auth.users (id, email, aud, role, raw_app_meta_data) values ($1, $2, 'authenticated', 'authenticated', $3)`,
    [id, `${id.slice(0, 8)}@race.test`, meta]);
}
const { rows: [{ d }] } = await admin.query(`select (app.riyadh_today() + 2)::text as d`);

// Each call: its own connection, its own transaction, impersonating a user exactly like PostgREST does.
async function asUser(sub, sql, params) {
  const c = new pg.Client(cfg);
  await c.connect();
  try {
    await c.query('begin');
    await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub, role: 'authenticated' })]);
    await c.query('set local role authenticated');
    const r = await c.query(sql, params);
    await c.query('commit');
    return { ok: true, rows: r.rows };
  } catch (e) {
    await c.query('rollback').catch(() => {});
    return { ok: false, error: e.message };
  } finally {
    await c.end();
  }
}
const items = (q) => JSON.stringify([{ product_id: ids.product, quantity: q }]);
const place = (sub, req, q = 1) => asUser(sub, `select id from public.place_order($1, $2::date, $3::jsonb)`, [req, d, items(q)]);

// 1) 20 shops' sessions race for a capacity of 5.
const capRes = await Promise.all(Array.from({ length: 20 }, (_, i) => place(i % 2 ? ids.custA : ids.custB, randomUUID())));
const accepted = capRes.filter((r) => r.ok).length;
const unexpected = capRes.filter((r) => !r.ok && !r.error.includes('ERR_CAPACITY_EXCEEDED'));
const { rows: [{ booked }] } = await admin.query(`select coalesce(sum(quantity),0)::int as booked from public.order_items where product_id = $1`, [ids.product]);
check('20 concurrent sessions never exceed capacity 5', accepted === 5 && booked === 5 && unexpected.length === 0,
  `accepted=${accepted} booked=${booked} other_errors=${unexpected.map((r) => r.error).join('; ')}`);

// 2) Same request id submitted 8 times concurrently -> one order.
await admin.query(`update public.products set daily_capacity = null where id = $1`, [ids.product]);
const req = randomUUID();
const dup = await Promise.all(Array.from({ length: 8 }, () => place(ids.custA, req)));
const distinct = new Set(dup.filter((r) => r.ok).map((r) => r.rows[0].id));
const { rows: [{ n }] } = await admin.query(`select count(*)::int as n from public.orders where client_request_id = $1`, [req]);
check('8 concurrent submissions with one request id create one order', n === 1 && distinct.size === 1 && dup.every((r) => r.ok),
  `rows=${n} distinct_ids=${distinct.size} failures=${dup.filter((r) => !r.ok).map((r) => r.error).join('; ')}`);

// 3) Two editors race on the same revision -> exactly one wins, the other gets ERR_STALE_REVISION.
const orderId = [...distinct][0];
const edit = (q) => asUser(ids.custA, `select revision from public.update_order($1, 1, $2::date, $3::jsonb)`, [orderId, d, items(q)]);
const [e1, e2] = await Promise.all([edit(2), edit(3)]);
const winners = [e1, e2].filter((r) => r.ok).length;
const stale = [e1, e2].filter((r) => !r.ok && r.error.includes('ERR_STALE_REVISION')).length;
check('two concurrent edits of revision 1: one wins, one is told it is stale', winners === 1 && stale === 1,
  `winners=${winners} stale=${stale} ${[e1, e2].map((r) => r.error ?? 'ok').join(' | ')}`);

// 4) Two super admins demote each other at the same time -> at least one active super admin remains.
const { rows: [{ before }] } = await admin.query(`select count(*)::int as before from public.profiles where role='super_admin' and is_active`);
const demote = (actor, target) => asUser(actor, `select role from public.admin_update_profile($1, 'admin', null, true, null)`, [target]);
const [d1, d2] = await Promise.all([demote(ids.owners[0], ids.owners[1]), demote(ids.owners[1], ids.owners[0])]);
const { rows: [{ left }] } = await admin.query(`select count(*)::int as left from public.profiles where role='super_admin' and is_active and id = any($1::uuid[])`, [ids.owners]);
check('two super admins demoting each other concurrently leave one super admin', left === 1 && [d1, d2].filter((r) => r.ok).length === 1,
  `before_total=${before} fixture_owners_left=${left} ${[d1, d2].map((r) => r.error ?? 'ok').join(' | ')}`);

await admin.end();
console.log(`Race checks: ${results.filter(Boolean).length}/${results.length} passed`);
process.exitCode = results.every(Boolean) ? 0 : 1;
