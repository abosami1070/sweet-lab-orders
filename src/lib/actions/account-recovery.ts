'use server';

import { createClient } from '@supabase/supabase-js';
import { fail, invalid, ok, type FormState } from '@/lib/forms';

// عميل مستقل بلا cookies: فتح رابط حساب آخر لا يبدل جلسة المستخدم الحالي.
export async function setRecoveryPassword(_previous: FormState, fd: FormData): Promise<FormState> {
  const token = String(fd.get('token_hash') ?? '');
  const password = String(fd.get('password') ?? '');
  const confirm = String(fd.get('confirm_password') ?? '');
  if (!/^[a-f0-9]{40,128}$/i.test(token)) return fail('auth.setup.invalidLink');
  if (password.length < 12 || password.length > 128) return invalid({ password: 'auth.setup.passwordLength' });
  if (password !== confirm) return invalid({ confirm_password: 'auth.setup.passwordMismatch' });

  const client = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
  });
  let verified = false;
  try {
    const { data, error } = await client.auth.verifyOtp({ token_hash: token, type: 'recovery' });
    if (error || !data.session || !data.user) return fail('auth.setup.invalidLink');
    verified = true;
    const { error: updateError } = await client.auth.updateUser({ password });
    if (updateError) return fail('auth.setup.updateFailed');
    // عند النجاح تلغى جلسات الاسترداد والجلسات السابقة، ثم يسجل المالك دخوله بنفسه.
    const { error: signOutError } = await client.auth.signOut({ scope: 'global' });
    if (signOutError) return fail('auth.setup.savedSignOutFailed');
    return ok();
  } catch {
    return fail(verified ? 'auth.setup.updateFailed' : 'auth.setup.networkError');
  } finally {
    if (verified) await client.auth.signOut({ scope: 'local' }).catch(() => undefined);
  }
}
