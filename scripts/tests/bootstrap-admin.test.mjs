import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseBootstrapArgs, setupLink, setupLinkBase } from '../lib/setup-link.mjs';

test('setup link base only accepts a clean trusted APP_URL', () => {
  assert.equal(setupLinkBase('https://orders.example.com', 'ar'), 'https://orders.example.com/ar/login/setup');
  assert.equal(setupLinkBase('https://orders.example.com/', 'en'), 'https://orders.example.com/en/login/setup');
  for (const bad of ['', 'orders.example.com', 'http://orders.example.com', 'https://orders.example.com/app',
    'https://user:pw@orders.example.com', 'https://orders.example.com/?x=1', 'https://orders.example.com/#a']) {
    assert.throws(() => setupLinkBase(bad, 'ar'), /APP_URL_INVALID/, bad);
  }
  // http only for a fully local stack
  assert.throws(() => setupLinkBase('http://localhost:3000', 'ar'), /APP_URL_INVALID/);
  assert.equal(setupLinkBase('http://localhost:3000', 'ar', { production: false }), 'http://localhost:3000/ar/login/setup');
  assert.throws(() => setupLinkBase('http://evil.example', 'ar', { production: false }), /APP_URL_INVALID/);
});

test('setup link carries the token in the fragment and rejects malformed tokens', () => {
  const token = 'a'.repeat(56);
  const link = setupLink('https://orders.example.com/ar/login/setup', token);
  assert.equal(new URL(link).hash, `#token_hash=${token}`);
  assert.equal(new URL(link).search, '');
  assert.throws(() => setupLink('https://x.example/ar/login/setup', 'not-a-token'), /TOKEN_INVALID/);
  assert.throws(() => setupLink('https://x.example/ar/login/setup', undefined), /TOKEN_INVALID/);
});

test('bootstrap arguments are validated and normalized', () => {
  assert.deepEqual(parseBootstrapArgs(['Owner@Lab.com', 'مالك المعمل']),
    { email: 'owner@lab.com', fullName: 'مالك المعمل', locale: 'ar', reissue: false, allowAdditional: false });
  assert.equal(parseBootstrapArgs(['owner@lab.com', '--reissue', '--en']).reissue, true);
  assert.equal(parseBootstrapArgs(['owner@lab.com', '--en']).locale, 'en');
  assert.throws(() => parseBootstrapArgs([]), /EMAIL_INVALID/);
  assert.throws(() => parseBootstrapArgs(['not-an-email']), /EMAIL_INVALID/);
  assert.throws(() => parseBootstrapArgs(['a@b.co', 'x'.repeat(121)]), /NAME_INVALID/);
});

test('bootstrap script never takes or prints a password and refuses a second first-admin', () => {
  const source = readFileSync(new URL('../create-super-admin.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /=\s*process\.env\.BOOTSTRAP_ADMIN_PASSWORD/);
  assert.match(source, /generateLink\(\{ type: 'recovery'/);
  assert.match(source, /يوجد مشرف عام نشط بالفعل/);
  assert.doesNotMatch(source, /console\.log\([^)]*password/i);
});
