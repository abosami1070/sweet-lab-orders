import 'server-only';

// لا نبني رابطاً حساساً من Host/Origin المُرسَلين من الطلب.
export function recoveryLink(locale: string): string {
  const configured = process.env.APP_URL || (process.env.NODE_ENV !== 'production' ? 'http://localhost:3000' : '');
  try {
    const url = new URL(configured);
    const localHost = (h: string) => ['localhost', '127.0.0.1', '[::1]'].includes(h);
    const local = localHost(url.hostname);
    // http محلي مسموح في التطوير، أو في بناء الإنتاج حين تكون Supabase محلية أيضًا (اختبار محلي بـ next start)؛
    // أي نشر حقيقي يستخدم Supabase بعيدة فيلزمه https.
    let localStack = false;
    try { localStack = localHost(new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? '').hostname); } catch { /* not local */ }
    if (url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new Error();
    if (url.protocol !== 'https:' && !(local && url.protocol === 'http:' && (process.env.NODE_ENV !== 'production' || localStack))) throw new Error();
    return `${url.origin}/${locale === 'en' ? 'en' : 'ar'}/login/setup`;
  } catch {
    throw new Error('APP_URL_INVALID');
  }
}
