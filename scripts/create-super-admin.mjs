// إنشاء أول مشرف عام برابط إعداد آمن — يُشغَّل من جهاز المالك فقط (يستخدم مفتاح الخدمة).
// لا كلمة مرور في الملفات أو سجل الأوامر: يطبع رابطًا أحادي الاستخدام يفتحه المالك ليختار كلمته بنفسه.
//
//   npm run bootstrap:admin -- owner@lab.com "اسم المشرف"            # أول مشرف عام
//   npm run bootstrap:admin -- owner@lab.com --reissue               # رابط جديد لنفس المشرف إن انتهى الأول
//   npm run bootstrap:admin -- second@lab.com "اسم" --allow-additional  # مشرف عام إضافي (نادر)
//   أضف --en ليفتح الرابط بالإنجليزية.
//
// يقرأ من .env.local: NEXT_PUBLIC_SUPABASE_URL و SUPABASE_SERVICE_ROLE_KEY و APP_URL.
import { randomBytes } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { parseBootstrapArgs, setupLink, setupLinkBase } from './lib/setup-link.mjs';

const stop = (message) => {
  console.error(message);
  process.exit(1);
};

let args;
try {
  args = parseBootstrapArgs(process.argv.slice(2));
} catch {
  stop('الاستخدام: npm run bootstrap:admin -- owner@lab.com "اسم المشرف" [--reissue] [--allow-additional] [--en]');
}

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !serviceKey) stop('يلزم NEXT_PUBLIC_SUPABASE_URL و SUPABASE_SERVICE_ROLE_KEY في .env.local');
if (process.env.BOOTSTRAP_ADMIN_PASSWORD) {
  console.warn('تنبيه: BOOTSTRAP_ADMIN_PASSWORD لم يعد مستخدمًا. احذفه من .env.local.');
}

let base;
try {
  const host = new URL(url).hostname;
  const localStack = ['localhost', '127.0.0.1', '[::1]'].includes(host);
  // http مسموح فقط حين يكون Supabase و APP_URL محليين معًا.
  base = setupLinkBase(process.env.APP_URL, args.locale, { production: !localStack });
} catch {
  stop('APP_URL غير صالح: استخدم https://نطاقك بلا مسار، أو http://localhost:3000 مع Supabase محلي فقط.');
}

const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

const { data: owners, error: ownersError } = await admin
  .from('profiles').select('id').eq('role', 'super_admin').eq('is_active', true).limit(5);
if (ownersError) stop(`تعذر قراءة الحسابات (هل طُبّقت migrations؟): ${ownersError.message}`);

if (args.reissue) {
  // رابط جديد لحساب مشرف عام قائم فقط؛ لا يغيّر الدور ولا كلمة المرور الحالية حتى يستخدم الرابط.
  // نطابق البريد مع المشرفين النشطين قبل إصدار أي رابط، حتى لا يُبطل رابط حساب آخر بالخطأ.
  let match = false;
  for (const { id } of owners ?? []) {
    const { data } = await admin.auth.admin.getUserById(id);
    if (data?.user?.email?.toLowerCase() === args.email) match = true;
  }
  if (!match) stop('لا يوجد مشرف عام نشط بهذا البريد.');
  const { data: link, error } = await admin.auth.admin.generateLink({ type: 'recovery', email: args.email });
  if (error || !link?.properties?.hashed_token) stop('تعذر إصدار الرابط. حاول مرة أخرى.');
  console.log(`\nرابط إعداد جديد للمشرف العام ${args.email}:\n${setupLink(base, link.properties.hashed_token)}\n`);
  console.log('الرابط سري ويُستخدم مرة واحدة. لا ترسله في مجموعة ولا تحفظه في ملف.');
  process.exit(0);
}

if ((owners ?? []).length > 0 && !args.allowAdditional) {
  stop('يوجد مشرف عام نشط بالفعل. استخدم --reissue لرابط جديد لحسابه، أو أضف المشرفين من شاشة المستخدمين.');
}

const { data: created, error: createError } = await admin.auth.admin.createUser({
  email: args.email,
  // كلمة مؤقتة عشوائية لا تُطبع ولا تُحفظ؛ يستبدلها المالك من رابط الإعداد.
  password: `${randomBytes(32).toString('base64url')}Aa9!`,
  email_confirm: true,
  // app_metadata لا يستطيع المستخدم تعديله؛ منه ينشئ التريغر الملف بدوره.
  app_metadata: { role: 'super_admin', is_active: true },
  user_metadata: { full_name: args.fullName, preferred_locale: args.locale }
});
if (createError || !created?.user) {
  const taken = createError?.code === 'email_exists' || /already/i.test(createError?.message ?? '');
  stop(taken ? 'البريد مستخدم لحساب آخر. اختر بريدًا آخر أو أدر الحساب من شاشة المستخدمين.' : `فشل الإنشاء: ${createError?.message}`);
}

const { data: profile, error: profileError } = await admin
  .from('profiles').select('role, is_active').eq('id', created.user.id).maybeSingle();
if (profileError || profile?.role !== 'super_admin' || !profile?.is_active) {
  stop('أُنشئ حساب الدخول لكن ملف المشرف لم يُنشأ كما يجب. راجع تريغر on_auth_user_created قبل المتابعة.');
}

const { data: link, error: linkError } = await admin.auth.admin.generateLink({ type: 'recovery', email: args.email });
if (linkError || !link?.properties?.hashed_token) {
  stop('أُنشئ المشرف العام لكن تعذر إصدار الرابط. أعد التشغيل مع --reissue.');
}

console.log(`\nتم إنشاء المشرف العام ${args.email}.`);
console.log(`افتح هذا الرابط لاختيار كلمة المرور:\n${setupLink(base, link.properties.hashed_token)}\n`);
console.log('الرابط سري ويُستخدم مرة واحدة وتنتهي صلاحيته حسب إعداد Auth (OTP expiry). لا ترسله في مجموعة ولا تحفظه في ملف.');
