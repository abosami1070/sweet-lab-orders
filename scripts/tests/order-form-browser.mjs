// Browser regression checks for the production OrderForm, using isolated action/router stubs.
// Uses playwright-core with an installed Chromium; no browser download, Supabase project,
// credentials, or application development server is needed.
// Run: node scripts/tests/order-form-browser.mjs
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, writeFile, readFile, rm, access } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const require = createRequire(join(root, 'package.json'));
const { chromium } = require('playwright-core');
const { init } = require('next/dist/compiled/webpack/webpack');
init();
const { webpack } = require('next/dist/compiled/webpack/webpack');
const testDir = await mkdtemp(join(tmpdir(), 'sweet-order-browser-'));
let retainOnFailure = false;
let browserStdout = '';
let browserStderr = '';
let browserPath;
let server;
let browser;
let page;
for (const candidate of [process.env.CHROMIUM_PATH, '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].filter(Boolean)) {
  try { await access(candidate); browserPath = candidate; break; } catch { /* Try the next installation. */ }
}
if (!browserPath) throw new Error('Chromium is required. Set CHROMIUM_PATH to its executable path.');

try {
  const loaderPath = join(testDir, 'typescript-loader.cjs');
  await writeFile(loaderPath, `const ts=require(${JSON.stringify(require.resolve('typescript'))}); module.exports=function(source) { return ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText; };`);
  await writeFile(join(testDir, 'actions.ts'), `export async function placeOrder(input: unknown) { const w = window as unknown as {submission:unknown; submissions:number; holdSubmission?:boolean; finishSubmission?:()=>void}; w.submission=input; w.submissions++; if(w.holdSubmission) await new Promise<void>(resolve=>{w.finishSubmission=resolve}); return {ok:false,error:'errors.ERR_STALE_REVISION'}; } export const updateOrder=placeOrder; export async function loadRemainingCapacity(date: string, orderId?: string | null) { const w = window as unknown as {capacityRequests:unknown[]; capacityByDate:Record<string,Record<string,number>>}; w.capacityRequests.push({date, orderId}); return {ok:true, date, remaining: w.capacityByDate[date] ?? {}}; }`);
  await writeFile(join(testDir, 'navigation.ts'), 'const router={push(){},refresh(){}}; export const useRouter=()=>router;');
  // The scenario lives in a typed fixture so `npm run typecheck` and `npm run lint` cover it too.
  const fixture = join(root, 'scripts/tests/fixtures/order-form.fixture.tsx');
  await new Promise((resolve, reject) => {
    const compiler = webpack({
      mode: 'development', target: 'web', devtool: false,
      context: root, entry: fixture,
      output: { path: testDir, filename: 'bundle.js' },
      resolve: {
        extensions: ['.tsx', '.ts', '.js', '.mjs', '.json'],
        modules: [join(root, 'node_modules')],
        alias: {
          '@/lib/actions/orders$': join(testDir, 'actions.ts'),
          '@/i18n/navigation$': join(testDir, 'navigation.ts'),
          '@': join(root, 'src')
        }
      },
      module: { rules: [{ test: /\.tsx?$/, exclude: /node_modules/, use: [{ loader: loaderPath }] }] }
    });
    compiler.run((error, stats) => compiler.close(() => {
      if (error) reject(error);
      else if (stats.hasErrors()) reject(new Error(stats.toString({ all: false, errors: true })));
      else resolve();
    }));
  });
  const pagePath = join(testDir, 'index.html');
  const diagnostics = `
window.fixtureFailure = function (error) {
  if (document.getElementById('test-results')) return;
  var out = document.createElement('pre'); out.id = 'test-results'; out.dataset.status = 'failed';
  out.textContent = JSON.stringify({error:String(error),stage:document.getElementById('test-progress').textContent});
  document.body.append(out);
};
window.addEventListener('error', function (event) {
  window.fixtureFailure(event.error ? event.error.stack || event.error : event.message || ('Resource failed: ' + event.target.src));
}, true);
window.addEventListener('unhandledrejection', function (event) { window.fixtureFailure(event.reason && event.reason.stack || event.reason); });
setTimeout(function () { window.fixtureFailure('Fixture watchdog expired before completion'); }, 15000);
`;
  await writeFile(pagePath, `<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><pre id="test-progress">HTML loaded; waiting for bundle</pre><main id="root"></main><script>${diagnostics}</script><script src="bundle.js"></script></body></html>`);
  // Managed browsers may block file:// navigation. Serve only these fixture assets
  // on an ephemeral loopback port; no test route is added to the production app.
  server = createServer(async (request, response) => {
    const file = request.url === '/' ? 'index.html' : request.url === '/bundle.js' ? 'bundle.js' : null;
    if (!file) { response.writeHead(404); response.end(); return; }
    try {
      response.setHeader('Content-Type', file.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8');
      response.end(await readFile(join(testDir, file)));
    } catch {
      response.writeHead(500); response.end();
    }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Fixture server did not receive a port');
  const fixtureUrl = `http://127.0.0.1:${address.port}/`;
  const profileDir = join(testDir, 'chromium-profile');
  const cacheDir = join(testDir, 'cache');
  const configDir = join(testDir, 'config');
  await Promise.all([mkdir(cacheDir, { recursive: true }), mkdir(configDir, { recursive: true })]);
  browser = await chromium.launchPersistentContext(profileDir, {
    executablePath: browserPath,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
    timeout: 30000,
    env: { ...process.env, XDG_CACHE_HOME: cacheDir, XDG_CONFIG_HOME: configDir }
  });
  page = await browser.newPage();
  page.on('console', (message) => { browserStderr += `console.${message.type()}: ${message.text()}\n`; });
  page.on('pageerror', (error) => { browserStderr += `pageerror: ${error.stack ?? error}\n`; });
  page.on('requestfailed', (request) => { browserStderr += `requestfailed: ${request.url()} ${request.failure()?.errorText ?? ''}\n`; });
  await page.goto(fixtureUrl, { waitUntil: 'load', timeout: 20000 });
  const result = page.locator('#test-results');
  await result.waitFor({ state: 'attached', timeout: 20000 });
  browserStdout = await page.content();
  const status = await result.getAttribute('data-status');
  const details = await result.textContent();
  if (status !== 'passed') throw new Error(details ?? 'Browser fixture failed without details');
  console.log(`Order form browser regression checks passed: ${details}`);
} catch (error) {
  retainOnFailure = true;
  if (page) browserStdout = await page.content().catch(() => browserStdout);
  await Promise.all([
    writeFile(join(testDir, 'stdout.html'), browserStdout),
    writeFile(join(testDir, 'stderr.log'), browserStderr),
    writeFile(join(testDir, 'failure.txt'), String(error.stack ?? error))
  ]);
  console.error(`Browser fixture and diagnostics retained at ${testDir}`);
  throw error;
} finally {
  if (browser) await browser.close();
  if (server) await new Promise((resolve) => server.close(resolve));
  if (!retainOnFailure && process.env.KEEP_BROWSER_FIXTURE !== '1') await rm(testDir, { recursive: true, force: true });
  else console.log(`Fixture kept at ${testDir}`);
}
