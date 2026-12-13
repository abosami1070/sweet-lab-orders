// Real browser E2E: the four roles through the built app (next start) against a LOCAL Supabase stack.
// Real GoTrue sign-in, real setup links, real server actions, RTL/LTR and print — nothing is stubbed.
//
//   npx supabase start && npm run build && npx next start -p 3000   (with .env.local pointing to the local stack)
//   npm run test:e2e:roles
//
// Refuses anything that is not localhost. Creates its own tagged accounts/shop/product/window and removes them.
import { createRequire } from 'node:module';
import { execFile } from 'node:child_process';
import { mkdir, writeFile, access } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { promisify } from 'node:util';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');
const { createClient } = require('@supabase/supabase-js');
const ar = require('../../messages/ar.json');
const en = require('../../messages/en.json');
const run = promisify(execFile);

const env = process.env;
const APP = env.APP_URL || 'http://localhost:3000';
const SUPA = env.NEXT_PUBLIC_SUPABASE_URL;
const SERVICE = env.SUPABASE_SERVICE_ROLE_KEY;
const local = (u) => ['localhost', '127.0.0.1'].includes(new URL(u).hostname);
if (!SUPA || !SERVICE) { console.error('REFUSED: run with --env-file=.env.local (local stack).'); process.exit(2); }
if (!local(APP) || !local(SUPA)) { console.error('REFUSED: APP_URL and Supabase must both be localhost.'); process.exit(2); }

const OUT = env.E2E_OUT || join(process.cwd(), 'test-results', 'e2e-roles');
await mkdir(OUT, { recursive: true });
let browserPath;
for (const c of [env.CHROMIUM_PATH, '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome', '/usr/bin/chromium', '/usr/bin/google-chrome'].filter(Boolean)) {
  try { await access(c); browserPath = c; break; } catch { /* next */ }
}
if (!browserPath) { console.error('Chromium not found. Set CHROMIUM_PATH.'); process.exit(2); }

const service = createClient(SUPA, SERVICE, { auth: { persistSession: false, autoRefreshToken: false } });
const tag = `ui${Date.now().toString(36)}${randomBytes(2).toString('hex')}`;
const pw = () => `${randomBytes(12).toString('base64url')}Aa9!xy`; // >= 12 chars, never printed
const riyadhToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(new Date());
const addDays = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const get = (m, path) => path.split('.').reduce((a, k) => a?.[k], m);
const T = (locale, path, vars = {}) => {
  let s = get(locale === 'ar' ? ar : en, path);
  if (typeof s !== 'string') throw new Error(`missing message ${path}`);
  for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, String(v));
  return s;
};

const results = [];
let browser;
const pages = [];
async function step(name, fn) {
  try { await fn(); results.push({ name, ok: true }); console.log(`PASS ${name}`); }
  catch (e) {
    results.push({ name, ok: false, error: String(e?.message ?? e).split('\n')[0] });
    console.log(`FAIL ${name}\n     ${String(e?.message ?? e).split('\n')[0]}`);
    for (const [i, p] of pages.entries()) { try { await p.screenshot({ path: join(OUT, `fail-${results.length}-${i}.png`), fullPage: true }); } catch { /* closed */ } }
  }
}
const assert = (c, m) => { if (!c) throw new Error(m); };

const created = { emails: [], customers: [], products: [], windows: [] };
const accounts = {};
const date = addDays(riyadhToday(), 2);

async function newPage(viewport = { width: 390, height: 844 }) {
  const ctx = await browser.newContext({ viewport, locale: 'ar-SA', timezoneId: 'Asia/Riyadh' });
  const page = await ctx.newPage();
  page.setDefaultTimeout(20000);
  pages.push(page);
  return page;
}
async function setPassword(page, link, password, locale) {
  await page.goto(link);
  await page.locator('#password').fill(password);
  await page.locator('#confirm_password').fill(password);
  await page.getByRole('button', { name: T(locale, 'auth.setup.save') }).click();
  await page.getByText(T(locale, 'auth.setup.saved')).waitFor();
}
async function signIn(page, locale, email, password) {
  await page.goto(`${APP}/${locale}/login`);
  await page.locator('#email').fill(email);
  await page.locator('#password').fill(password);
  await page.getByRole('button', { name: T(locale, 'auth.submit'), exact: true }).click();
  await page.waitForURL((u) => !u.pathname.endsWith('/login'));
}
async function direction(page) {
  return page.evaluate(() => ({ dir: document.documentElement.dir, lang: document.documentElement.lang }));
}
async function createAccount(page, locale, { name, email, role, shopLabel, prefLocale }) {
  await page.goto(`${APP}/${locale}/admin/users/new`);
  await page.locator('#full_name').fill(name);
  await page.locator('#email').fill(email);
  if (role && await page.locator('#role').count()) await page.locator('#role').selectOption(role);
  if (shopLabel) await page.locator('#customer_id').selectOption({ label: shopLabel });
  await page.locator('#preferred_locale').selectOption(prefLocale);
  await page.getByRole('button', { name: T(locale, 'admin.users.create'), exact: true }).click();
  const link = await page.locator('#setup-link').inputValue();
  assert(/^http:\/\/localhost:3000\/(ar|en)\/login\/setup#token_hash=[a-f0-9]{40,}$/i.test(link), 'setup link has the expected shape');
  created.emails.push(email);
  return link;
}

try {
  browser = await chromium.launch({ executablePath: browserPath, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });

  // ---------------------------------------------------------------- Super admin bootstrap (setup link)
  const owner = { email: `${tag}-owner@example.com`, password: pw() };
  let ownerLink;
  await step('B.1 bootstrap script creates the first super admin and prints a setup link (no password)', async () => {
    // On a fresh local stack this is the real first-owner path; a stack that already has an owner needs the flag.
    const { count } = await service.from('profiles').select('id', { count: 'exact', head: true }).eq('role', 'super_admin').eq('is_active', true);
    const args = ['scripts/create-super-admin.mjs', owner.email, 'مالك الاختبار', ...(count ? ['--allow-additional'] : [])];
    const { stdout } = await run('node', args, { env });
    created.emails.push(owner.email);
    const m = stdout.match(/http:\/\/localhost:3000\/ar\/login\/setup#token_hash=[a-f0-9]+/i);
    assert(m, 'no setup link in output');
    assert(!/password\s*[:=]/i.test(stdout), 'output must not contain a password');
    ownerLink = m[0];
    const { data } = await service.from('profiles').select('role,is_active').eq('id', (await service.auth.admin.listUsers({ perPage: 1000 })).data.users.find((u) => u.email === owner.email).id).single();
    assert(data.role === 'super_admin' && data.is_active, `profile is ${data.role}/${data.is_active}`);
  });
  await step('B.2 a second super admin is refused without --allow-additional', async () => {
    let failed = false; let out = '';
    try { await run('node', ['scripts/create-super-admin.mjs', `${tag}-second@example.com`, 'ثاني'], { env }); }
    catch (e) { failed = e.code === 1; out = String(e.stderr); }
    assert(failed && /يوجد مشرف عام نشط/.test(out), 'second bootstrap was not refused');
  });
  const ownerPage = await newPage({ width: 1280, height: 900 });
  await step('B.3 owner opens the link (Arabic), sets a password; the link cannot be reused', async () => {
    await setPassword(ownerPage, ownerLink, owner.password, 'ar');
    const again = await newPage();
    await again.goto(ownerLink);
    await again.locator('#password').fill(owner.password + 'x');
    await again.locator('#confirm_password').fill(owner.password + 'x');
    await again.getByRole('button', { name: T('ar', 'auth.setup.save') }).click();
    await again.getByText(T('ar', 'auth.setup.invalidLink')).waitFor();
    await again.context().close(); pages.splice(pages.indexOf(again), 1);
  });
  await step('B.4 super admin signs in (Arabic, RTL) and lands on the dashboard', async () => {
    await signIn(ownerPage, 'ar', owner.email, owner.password);
    assert(/\/ar\/admin$/.test(new URL(ownerPage.url()).pathname), `landed on ${ownerPage.url()}`);
    const d = await direction(ownerPage);
    assert(d.dir === 'rtl' && d.lang === 'ar', `dir=${d.dir} lang=${d.lang}`);
  });

  // ---------------------------------------------------------------- Super admin opens admin + kitchen accounts
  accounts.admin = { email: `${tag}-admin@example.com`, password: pw() };
  accounts.kitchen = { email: `${tag}-kitchen@example.com`, password: pw() };
  const links = {};
  await step('S.1 super admin can open admin and kitchen accounts (role list includes staff roles)', async () => {
    await ownerPage.goto(`${APP}/ar/admin/users/new`);
    const roles = await ownerPage.locator('#role option').evaluateAll((o) => o.map((x) => x.value));
    assert(['customer', 'admin', 'kitchen_staff', 'super_admin'].every((r) => roles.includes(r)), `roles: ${roles}`);
    links.admin = await createAccount(ownerPage, 'ar', { name: 'مشرف الاختبار', email: accounts.admin.email, role: 'admin', prefLocale: 'en' });
    links.kitchen = await createAccount(ownerPage, 'ar', { name: 'معمل الاختبار', email: accounts.kitchen.email, role: 'kitchen_staff', prefLocale: 'ar' });
  });

  const adminPage = await newPage({ width: 1280, height: 900 });
  await step('A.1 admin sets password from the English link and signs in (LTR)', async () => {
    assert(links.admin.includes('/en/login/setup'), 'admin link should follow the chosen English interface');
    await setPassword(adminPage, links.admin, accounts.admin.password, 'en');
    await signIn(adminPage, 'en', accounts.admin.email, accounts.admin.password);
    assert(/\/en\/admin$/.test(new URL(adminPage.url()).pathname), `landed on ${adminPage.url()}`);
    const d = await direction(adminPage);
    assert(d.dir === 'ltr' && d.lang === 'en', `dir=${d.dir} lang=${d.lang}`);
  });

  // ---------------------------------------------------------------- Admin sets up catalogue through the UI
  const shop = { ar: `محل ${tag}`, en: `Shop ${tag}` };
  const product = { ar: `كيكة ${tag}`, en: `Cake ${tag}` };
  let productId;
  await step('A.2 admin adds a delivery window, a shop and a product (capacity 10) through the screens', async () => {
    await adminPage.goto(`${APP}/en/admin/settings`);
    if (!(await adminPage.locator('#win-new-label_ar').isVisible())) await adminPage.getByText(T('en', 'admin.windows.add'), { exact: true }).first().click();
    await adminPage.locator('#win-new-label_ar').fill(`صباحية ${tag}`);
    await adminPage.locator('#win-new-label_en').fill(`Morning ${tag}`);
    await adminPage.locator('#win-new-start_time').fill('09:00');
    await adminPage.locator('#win-new-end_time').fill('11:00');
    await adminPage.locator('form:has(#win-new-label_ar) button[type=submit]').click();
    await adminPage.getByText(`Morning ${tag}`).first().waitFor();
    const { data: w } = await service.from('delivery_windows').select('id').eq('label_en', `Morning ${tag}`).single();
    created.windows.push(w.id);

    await adminPage.goto(`${APP}/en/admin/customers/new`);
    await adminPage.locator('#name_ar').fill(shop.ar);
    await adminPage.locator('#name_en').fill(shop.en);
    await adminPage.locator('#contact_name').fill('Contact');
    await adminPage.locator('#phone').fill('0501234567');
    await adminPage.locator('form:has(#name_ar) button[type=submit]').click();
    await adminPage.waitForURL(/\/en\/admin\/customers\/[0-9a-f-]{36}/);
    created.customers.push(adminPage.url().match(/customers\/([0-9a-f-]{36})/)[1]);

    await adminPage.goto(`${APP}/en/admin/products/new`);
    await adminPage.locator('#name_ar').fill(product.ar);
    await adminPage.locator('#name_en').fill(product.en);
    await adminPage.locator('#unit').selectOption('piece');
    await adminPage.locator('#min_quantity').fill('1');
    await adminPage.locator('#quantity_step').fill('1');
    await adminPage.locator('#daily_capacity').fill('10');
    await adminPage.locator('form:has(#name_ar) button[type=submit]').click();
    await adminPage.waitForURL(/\/en\/admin\/products\/[0-9a-f-]{36}/);
    productId = adminPage.url().match(/products\/([0-9a-f-]{36})/)[1];
    created.products.push(productId);
  });

  accounts.customer = { email: `${tag}-shop@example.com`, password: pw() };
  await step('A.3 admin can only open shop accounts (no staff roles) and gets a setup link', async () => {
    await adminPage.goto(`${APP}/en/admin/users/new`);
    assert(await adminPage.locator('#role').count() === 0, 'admin should not see the role selector');
    links.customer = await createAccount(adminPage, 'en', { name: 'Shop owner', email: accounts.customer.email, shopLabel: shop.en, prefLocale: 'ar' });
    assert(links.customer.includes('/ar/login/setup'), 'shop link should follow the chosen Arabic interface');
  });

  // ---------------------------------------------------------------- Customer orders (Arabic, phone size)
  const custPage = await newPage();
  let orderId;
  await step('C.1 shop sets password and signs in (Arabic, phone width)', async () => {
    await setPassword(custPage, links.customer, accounts.customer.password, 'ar');
    await signIn(custPage, 'ar', accounts.customer.email, accounts.customer.password);
    assert(/\/ar\/customer$/.test(new URL(custPage.url()).pathname), `landed on ${custPage.url()}`);
  });
  await step('C.2 order form shows remaining capacity (10) for the delivery day, then the shop sends 3', async () => {
    await custPage.goto(`${APP}/ar/customer/orders/new`);
    await custPage.locator('#delivery_date').fill(date);
    const line = custPage.locator(`[data-remaining="${productId}"]`);
    await line.filter({ hasText: '10' }).waitFor();
    for (let i = 0; i < 3; i++) await custPage.getByRole('button', { name: T('ar', 'orders.form.increase', { name: product.ar }) }).click();
    await custPage.locator('#delivery_window').selectOption({ index: 1 });
    await custPage.screenshot({ path: join(OUT, 'customer-order-form-ar.png'), fullPage: true });
    await custPage.getByRole('button', { name: T('ar', 'orders.form.submit') }).click();
    await custPage.waitForURL(/\/ar\/customer\/orders\/[0-9a-f-]{36}\?placed=1/);
    orderId = custPage.url().match(/orders\/([0-9a-f-]{36})/)[1];
    const { data } = await service.from('orders').select('status, revision, order_items(quantity)').eq('id', orderId).single();
    assert(data.status === 'pending_approval' && data.revision === 1 && Number(data.order_items[0].quantity) === 3, JSON.stringify(data));
  });
  await step('C.3 a new order for the same day now shows 7 left', async () => {
    await custPage.goto(`${APP}/ar/customer/orders/new`);
    await custPage.locator('#delivery_date').fill(date);
    await custPage.locator(`[data-remaining="${productId}"]`).filter({ hasText: '7' }).waitFor();
  });

  // ---------------------------------------------------------------- Kitchen cannot see it before approval
  const kitchenPage = await newPage({ width: 1024, height: 768 });
  await step('K.1 kitchen sets password, signs in, and does not see the unapproved order', async () => {
    await setPassword(kitchenPage, links.kitchen, accounts.kitchen.password, 'ar');
    await signIn(kitchenPage, 'ar', accounts.kitchen.email, accounts.kitchen.password);
    assert(/\/ar\/kitchen$/.test(new URL(kitchenPage.url()).pathname), `landed on ${kitchenPage.url()}`);
    await kitchenPage.goto(`${APP}/ar/kitchen?date=${date}`);
    assert(await kitchenPage.getByText(shop.ar).count() === 0, 'kitchen sees an order before approval');
  });

  // ---------------------------------------------------------------- Admin approves + prints (EN and AR)
  await step('A.4 admin approves the order (English)', async () => {
    await adminPage.goto(`${APP}/en/admin/orders/${orderId}`);
    await adminPage.getByText(shop.en).first().waitFor();
    await adminPage.getByRole('button', { name: T('en', 'orders.actions.approve'), exact: true }).click();
    await adminPage.getByRole('button', { name: T('en', 'orders.actions.approve'), exact: true }).waitFor({ state: 'detached' });
    const { data } = await service.from('orders').select('status').eq('id', orderId).single();
    assert(data.status === 'awaiting_kitchen', data.status);
  });
  await step('P.1 order receipt prints in English (LTR) and Arabic (RTL) as PDF', async () => {
    for (const lc of ['en', 'ar']) {
      await adminPage.goto(`${APP}/${lc}/admin/orders/${orderId}`);
      await adminPage.emulateMedia({ media: 'print' });
      await adminPage.screenshot({ path: join(OUT, `receipt-print-${lc}.png`), fullPage: true });
      const pdf = await adminPage.pdf({ path: join(OUT, `receipt-${lc}.pdf`), format: 'A4', printBackground: true });
      assert(pdf.length > 5000, `pdf too small (${pdf.length})`);
      const shown = await adminPage.evaluate(() => document.body.innerText);
      assert(shown.includes(lc === 'ar' ? 'كيكة' : 'Cake'), 'product missing from receipt');
      await adminPage.emulateMedia({ media: 'screen' });
    }
  });

  // ---------------------------------------------------------------- Kitchen moves it to delivery
  await step('K.2 kitchen receives, starts, readies and delivers it (Arabic)', async () => {
    await kitchenPage.goto(`${APP}/ar/kitchen?date=${date}`);
    await kitchenPage.getByText(shop.ar).first().waitFor();
    for (const a of ['acknowledge', 'start', 'ready', 'deliver']) {
      const btn = kitchenPage.getByRole('button', { name: T('ar', `orders.actions.${a}`), exact: true });
      await btn.click();
      await btn.waitFor({ state: 'detached' });
    }
    await kitchenPage.screenshot({ path: join(OUT, 'kitchen-board-ar.png'), fullPage: true });
    const { data } = await service.from('orders').select('status').eq('id', orderId).single();
    assert(data.status === 'delivered', data.status);
  });
  await step('C.4 shop sees "delivered" and the full history with actors', async () => {
    await custPage.goto(`${APP}/ar/customer/orders/${orderId}`);
    await custPage.getByText(T('ar', 'status.delivered')).first().waitFor();
    const { data } = await service.from('order_events').select('to_status, actor_id').eq('order_id', orderId).order('created_at');
    const steps = data.map((e) => e.to_status).join(',');
    assert(steps.includes('pending_approval') && steps.endsWith('delivered') && data.every((e) => e.actor_id), steps);
    await custPage.screenshot({ path: join(OUT, 'customer-order-delivered-ar.png'), fullPage: true });
  });

  // ---------------------------------------------------------------- Permissions in the browser
  await step('X.1 each role is kept out of the others’ screens', async () => {
    const outOf = async (page, path, forbidden) => {
      await page.goto(`${APP}${path}`);
      assert(!new URL(page.url()).pathname.startsWith(forbidden), `${path} stayed at ${page.url()}`);
    };
    await outOf(custPage, '/ar/admin', '/ar/admin');
    await outOf(custPage, '/ar/kitchen', '/ar/kitchen');
    await outOf(kitchenPage, '/ar/admin/users', '/ar/admin');
    await outOf(kitchenPage, '/ar/customer/orders/new', '/ar/customer');
    await outOf(adminPage, '/en/kitchen', '/en/kitchen');
  });
  await step('X.2 another shop’s order is not visible to the shop by URL', async () => {
    const other = await service.from('customers').insert({ name_ar: `آخر ${tag}`, name_en: `Other ${tag}` }).select('id').single();
    created.customers.push(other.data.id);
    // The admin places it on behalf of the other shop through the same database function the app uses.
    const adminApi = createClient(SUPA, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
    await adminApi.auth.signInWithPassword({ email: accounts.admin.email, password: accounts.admin.password });
    const { data: w } = await service.from('delivery_windows').select('id').eq('id', created.windows[0]).single();
    const { data: foreignId, error } = await adminApi.rpc('place_order', {
      p_client_request_id: crypto.randomUUID(), p_delivery_date: date, p_items: [{ product_id: productId, quantity: 1 }],
      p_delivery_window_id: w.id, p_branch_id: null, p_notes: null, p_customer_id: other.data.id
    });
    if (error) throw new Error(`fixture: ${error.message}`);
    const fid = typeof foreignId === 'string' ? foreignId : foreignId?.id ?? foreignId?.order_id;
    assert(fid, `unexpected place_order result ${JSON.stringify(foreignId)}`);
    await custPage.goto(`${APP}/ar/customer/orders/${fid}`);
    assert(await custPage.getByText(`آخر ${tag}`).count() === 0, 'foreign order rendered');
  });
} finally {
  // ---------------------------------------------------------------- Cleanup
  const { data: list } = await service.auth.admin.listUsers({ perPage: 1000 });
  const ids = (list?.users ?? []).filter((u) => created.emails.includes(u.email) || u.email?.startsWith(`${tag}-`)).map((u) => u.id);
  // Anything this run (or an interrupted earlier run) created carries a "ui…" tag in its English name.
  for (const [table, col, ids] of [['customers', 'name_en', created.customers], ['products', 'name_en', created.products], ['delivery_windows', 'label_en', created.windows]]) {
    const { data } = await service.from(table).select('id').like(col, '% ui%');
    for (const r of data ?? []) if (!ids.includes(r.id)) ids.push(r.id);
  }
  if (created.customers.length) await service.from('orders').delete().in('customer_id', created.customers);
  for (const id of ids) await service.auth.admin.deleteUser(id);
  if (created.products.length) await service.from('products').delete().in('id', created.products);
  if (created.windows.length) await service.from('delivery_windows').delete().in('id', created.windows);
  if (created.customers.length) await service.from('customers').delete().in('id', created.customers);
  await browser?.close();
  await writeFile(join(OUT, 'results.json'), JSON.stringify({ tag, date, results }, null, 2));
  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed}/${results.length} browser checks passed (local Supabase + next start). Artifacts: ${OUT}`);
  process.exitCode = passed === results.length && results.length > 0 ? 0 : 1;
}
