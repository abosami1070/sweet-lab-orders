import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const root = new URL('../../', import.meta.url);
function load(file, imports = {}, env = {}) {
  const source = ts.transpileModule(readFileSync(new URL(file, root), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  const exports = {};
  vm.runInNewContext(source, {
    exports, URL, FormData, process: { env },
    require(name) {
      assert.ok(Object.hasOwn(imports, name), `Unexpected dependency ${name}`);
      return imports[name];
    }
  }, { filename: file });
  return exports;
}
const forms = {
  fail: (error) => ({ status: 'error', error }),
  invalid: (fields) => ({ status: 'error', fields }),
  ok: () => ({ status: 'ok' })
};
function recoveryAction({ verifyError = false, updateError = false, updateThrows = false } = {}) {
  const calls = [];
  const auth = {
    async verifyOtp(input) {
      calls.push(['verify', input]);
      return verifyError ? { data: {}, error: { code: 'otp_expired' } } : { data: { user: { id: 'target' }, session: { access_token: 'mock' } }, error: null };
    },
    async updateUser(input) {
      calls.push(['update', input]);
      if (updateThrows) throw new Error('offline');
      return { error: updateError ? { message: 'password rejected' } : null };
    },
    async signOut(input) { calls.push(['signOut', input.scope]); return { error: null }; }
  };
  const { setRecoveryPassword } = load('src/lib/actions/account-recovery.ts', {
    '@/lib/forms': forms,
    '@supabase/supabase-js': { createClient(url, key, config) { calls.push(['client', url, key, config]); return { auth }; } }
  }, { NEXT_PUBLIC_SUPABASE_URL: 'https://example.supabase.co', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'public-key' });
  return { action: setRecoveryPassword, calls };
}
function form({ token = 'a'.repeat(64), password = 'a long password 123', confirm = password } = {}) {
  const fd = new FormData();
  fd.set('token_hash', token); fd.set('password', password); fd.set('confirm_password', confirm);
  return fd;
}

test('recovery URLs use only a configured origin and require HTTPS in production', () => {
  const link = (env) => load('src/lib/account-recovery.ts', { 'server-only': {} }, env).recoveryLink;
  assert.equal(link({ NODE_ENV: 'production', APP_URL: 'https://sweet.example' })('en'), 'https://sweet.example/en/login/setup');
  assert.equal(link({ NODE_ENV: 'development' })('ar'), 'http://localhost:3000/ar/login/setup');
  // A production build against a LOCAL stack (next start for browser tests) may use http://localhost; a remote stack may not.
  assert.equal(link({ NODE_ENV: 'production', APP_URL: 'http://localhost:3000', NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321' })('en'), 'http://localhost:3000/en/login/setup');
  assert.throws(() => link({ NODE_ENV: 'production', APP_URL: 'http://localhost:3000', NEXT_PUBLIC_SUPABASE_URL: 'https://abc.supabase.co' })('ar'), /APP_URL_INVALID/);
  for (const APP_URL of [undefined, 'http://sweet.example', 'https://user:pass@sweet.example', 'https://sweet.example/path', 'https://sweet.example/?redirect=evil', 'javascript:evil']) {
    assert.throws(() => link({ NODE_ENV: 'production', APP_URL })('ar'), /APP_URL_INVALID/);
    assert.throws(() => link({ NODE_ENV: 'production', APP_URL, NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321' })('ar'), /APP_URL_INVALID/);
  }
});

test('invalid token, short passwords and mismatches never consume the link', async () => {
  for (const input of [{ token: 'invalid' }, { password: 'short' }, { confirm: 'different' }]) {
    const { action, calls } = recoveryAction();
    assert.equal((await action({}, form(input))).status, 'error');
    assert.equal(calls.length, 0);
  }
});

test('an expired or used link cannot update a password', async () => {
  const { action, calls } = recoveryAction({ verifyError: true });
  assert.equal((await action({}, form())).error, 'auth.setup.invalidLink');
  assert.equal(calls.some(([name]) => name === 'update'), false);
});

test('password setup uses an isolated client then revokes sessions', async () => {
  const { action, calls } = recoveryAction();
  assert.equal((await action({}, form())).status, 'ok');
  assert.equal(calls[0][3].auth.persistSession, false);
  assert.equal(calls[0][3].auth.detectSessionInUrl, false);
  assert.equal(calls[1][1].type, 'recovery');
  assert.deepEqual(calls.filter(([name]) => name === 'signOut').map(([, scope]) => scope), ['global', 'local']);
});

test('password update failure or exception closes the isolated recovery session', async () => {
  for (const config of [{ updateError: true }, { updateThrows: true }]) {
    const { action, calls } = recoveryAction(config);
    assert.equal((await action({}, form())).error, 'auth.setup.updateFailed');
    assert.equal(calls.at(-1)[0], 'signOut');
    assert.equal(calls.at(-1)[1], 'local');
  }
});
