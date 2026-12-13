// Shared rules for building an account setup link outside Next.js (bootstrap script).
// Mirrors src/lib/account-recovery.ts: the base comes only from APP_URL, never from request headers.
// The token travels in the URL fragment (#token_hash=…), so it is not sent to servers or written to access logs.

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export function setupLinkBase(appUrl, locale, { production = true } = {}) {
  let url;
  try {
    url = new URL(appUrl ?? '');
  } catch {
    throw new Error('APP_URL_INVALID');
  }
  const local = LOCAL_HOSTS.has(url.hostname);
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new Error('APP_URL_INVALID');
  if (url.protocol !== 'https:' && !(!production && local && url.protocol === 'http:')) throw new Error('APP_URL_INVALID');
  return `${url.origin}/${locale === 'en' ? 'en' : 'ar'}/login/setup`;
}

export function setupLink(base, hashedToken) {
  if (!/^[a-f0-9]{40,128}$/i.test(hashedToken ?? '')) throw new Error('TOKEN_INVALID');
  return `${base}#token_hash=${encodeURIComponent(hashedToken)}`;
}

export function parseBootstrapArgs(argv) {
  const out = { email: '', fullName: '', locale: 'ar', reissue: false, allowAdditional: false };
  const rest = [];
  for (const arg of argv) {
    if (arg === '--reissue') out.reissue = true;
    else if (arg === '--allow-additional') out.allowAdditional = true;
    else if (arg === '--en') out.locale = 'en';
    else rest.push(arg);
  }
  out.email = (rest[0] ?? '').trim().toLowerCase();
  out.fullName = (rest[1] ?? '').trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(out.email) || out.email.length > 254) throw new Error('EMAIL_INVALID');
  if (out.fullName.length > 120) throw new Error('NAME_INVALID');
  return out;
}
