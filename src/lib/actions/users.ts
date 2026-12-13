'use server';

import { randomBytes } from 'node:crypto';
import { recoveryLink } from '@/lib/account-recovery';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { currentAdmin, refreshAll } from './guard';
import {
  bool, checkText, dbErrorKey, EMAIL_RE, fail, invalid, isUuid, ok, str,
  type FieldErrors, type FormState
} from '@/lib/forms';
import { APP_ROLES, type AppRole } from '@/types/app';

const serviceError = (e: unknown) =>
  e instanceof Error && e.message === 'ERR_SERVICE_KEY_MISSING' ? 'errors.ERR_SERVICE_KEY_MISSING'
    : e instanceof Error && e.message === 'APP_URL_INVALID' ? 'auth.setup.configurationError' : 'errors.unknown';

// إنشاء حساب: المشرف ينشئ حسابات العملاء فقط، والمشرف العام ينشئ كل الأدوار.
// الدور والمحل يُكتبان في app_metadata، ومنها يُنشئ تريغر القاعدة الملف الشخصي مفعّلاً.
export async function createUser(_prev: FormState, fd: FormData): Promise<FormState> {
  const caller = await currentAdmin();
  if (!caller) return fail('errors.ERR_FORBIDDEN');

  const errors: FieldErrors = {};
  const full_name = str(fd, 'full_name');
  const nameErr = checkText(full_name, { min: 2, max: 120 });
  if (nameErr) errors.full_name = nameErr;

  const email = str(fd, 'email').toLowerCase();
  if (!email) errors.email = 'forms.errors.required';
  else if (!EMAIL_RE.test(email)) errors.email = 'forms.errors.emailInvalid';

  const role = str(fd, 'role') as AppRole;
  if (!APP_ROLES.includes(role)) errors.role = 'forms.errors.required';
  else if (caller.role === 'admin' && role !== 'customer') return fail('errors.ERR_FORBIDDEN');

  const preferred_locale = str(fd, 'preferred_locale') === 'en' ? 'en' : 'ar';

  const supabase = await createClient();
  let customer_id: string | null = null;
  let customerPhone = '';
  if (role === 'customer') {
    customer_id = str(fd, 'customer_id');
    if (!isUuid(customer_id)) errors.customer_id = 'forms.errors.customerRequired';
    else {
      const { data: customer } = await supabase
        .from('customers')
        .select('id, phone, is_active')
        .eq('id', customer_id)
        .maybeSingle<{ id: string; phone: string | null; is_active: boolean }>();
      if (!customer) errors.customer_id = 'forms.errors.customerRequired';
      else if (!customer.is_active) errors.customer_id = 'forms.errors.customerInactive';
      else customerPhone = customer.phone ?? '';
    }
  }
  if (Object.keys(errors).length) return invalid(errors);

  let userId: string;
  let setupLink = '';
  let linkError = '';
  // تحقق من عنوان التطبيق قبل إنشاء الحساب؛ كلمة المرور العشوائية لا تُكشف.
  let linkBase: string;
  try {
    linkBase = recoveryLink(preferred_locale);
  } catch (e) {
    return fail(serviceError(e));
  }
  try {
    const admin = createAdminClient();
    const { data, error } = await admin.auth.admin.createUser({
      email,
      password: `${randomBytes(32).toString('base64url')}Aa9!`,
      email_confirm: true,
      app_metadata: { role, customer_id, is_active: true },
      user_metadata: { full_name, preferred_locale }
    });
    if (error || !data.user) {
      const taken = error?.code === 'email_exists' || /already (been )?registered|already exists/i.test(error?.message ?? '');
      return taken ? invalid({ email: 'forms.errors.emailTaken' }) : fail('errors.unknown');
    }
    userId = data.user.id;
    try {
      const generated = await admin.auth.admin.generateLink({ type: 'recovery', email });
      const token = generated.data.properties?.hashed_token;
      if (generated.error || !token) linkError = 'auth.setup.linkFailed';
      else setupLink = `${linkBase}#token_hash=${encodeURIComponent(token)}`;
    } catch {
      linkError = 'auth.setup.linkFailed';
    }
  } catch (e) {
    return fail(serviceError(e));
  }

  refreshAll();
  // فشل إصدار الرابط لا يخفي إنشاء الحساب؛ يمكن إعادة إصداره من صفحة الحساب.
  return ok({ setupLink, linkError, email, userId, name: full_name, phone: customerPhone });
}

// تعديل الدور والمحل والتفعيل: عبر دالة القاعدة admin_update_profile التي تفرض القيود بنفسها
export async function updateUser(_prev: FormState, fd: FormData): Promise<FormState> {
  if (!(await currentAdmin())) return fail('errors.ERR_FORBIDDEN');

  const user_id = str(fd, 'user_id');
  if (!isUuid(user_id)) return fail('errors.ERR_NOT_FOUND');

  const errors: FieldErrors = {};
  const full_name = str(fd, 'full_name');
  const nameErr = checkText(full_name, { min: 2, max: 120 });
  if (nameErr) errors.full_name = nameErr;
  const role = str(fd, 'role') as AppRole;
  if (!APP_ROLES.includes(role)) errors.role = 'forms.errors.required';
  const is_active = bool(fd, 'is_active');
  const customerRaw = str(fd, 'customer_id');
  const customer_id = role === 'customer' && isUuid(customerRaw) ? customerRaw : null;
  if (role === 'customer' && is_active && !customer_id) errors.customer_id = 'forms.errors.customerRequired';
  if (Object.keys(errors).length) return invalid(errors);

  const supabase = await createClient();
  const { error } = await supabase.rpc('admin_update_profile', {
    p_user_id: user_id,
    p_role: role,
    p_customer_id: customer_id,
    p_is_active: is_active,
    p_full_name: full_name
  });
  if (error) return fail(dbErrorKey(error));
  refreshAll();
  return ok();
}

// رابط إعداد أحادي الاستخدام؛ لا تُعاد كلمة مرور ولا تتغير القديمة حتى يحفظ المالك الجديدة.
export async function resetUserPassword(_prev: FormState, fd: FormData): Promise<FormState> {
  const caller = await currentAdmin();
  if (!caller) return fail('errors.ERR_FORBIDDEN');

  const user_id = str(fd, 'user_id');
  if (!isUuid(user_id)) return fail('errors.ERR_NOT_FOUND');

  const supabase = await createClient();
  const { data: target } = await supabase
    .from('profiles')
    .select('id, role')
    .eq('id', user_id)
    .maybeSingle<{ id: string; role: AppRole }>();
  if (!target) return fail('errors.ERR_NOT_FOUND');
  // المشرف يعيد تعيين كلمات مرور العملاء فقط
  if (caller.role === 'admin' && target.role !== 'customer') return fail('errors.ERR_FORBIDDEN');

  try {
    const admin = createAdminClient();
    const { data: authData, error: lookupError } = await admin.auth.admin.getUserById(user_id);
    if (lookupError || !authData.user?.email) return fail('errors.ERR_NOT_FOUND');
    const locale = authData.user.user_metadata?.preferred_locale === 'en' ? 'en' : 'ar';
    const base = recoveryLink(locale);
    const { data, error } = await admin.auth.admin.generateLink({ type: 'recovery', email: authData.user.email });
    if (error || !data.properties?.hashed_token) return fail('auth.setup.linkFailed');
    return ok({ setupLink: `${base}#token_hash=${encodeURIComponent(data.properties.hashed_token)}` });
  } catch (e) {
    return fail(serviceError(e));
  }
}
