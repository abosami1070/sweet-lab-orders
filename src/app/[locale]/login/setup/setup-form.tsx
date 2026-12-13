'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Link } from '@/i18n/navigation';
import { setRecoveryPassword } from '@/lib/actions/account-recovery';
import { describe, Field, FormAlert, SubmitButton, useServerForm } from '@/components/ui/form-bits';

export function PasswordSetupForm() {
  const t = useTranslations('auth.setup');
  const [token, setToken] = useState<string | null>(null);
  const tokenRead = useRef(false);
  const { state, pending, formRef, onSubmit, err } = useServerForm(setRecoveryPassword);
  useEffect(() => {
    if (tokenRead.current) return;
    tokenRead.current = true;
    // URL fragments لا تصل للخادم أو Referer؛ لا نستهلك الرابط عند مجرد فتح الصفحة.
    const value = new URLSearchParams(window.location.hash.slice(1)).get('token_hash') ?? '';
    setToken(/^[a-f0-9]{40,128}$/i.test(value) ? value : '');
    window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
  }, []);

  if (token === null) return <p className="mt-6" role="status">{t('loading')}</p>;
  if (state.status === 'ok') return (
    <div className="card mt-6 space-y-4 p-5" role="status">
      <p className="font-bold text-success">{t('saved')}</p>
      <Link href="/login" className="btn-primary">{t('signIn')}</Link>
    </div>
  );
  if (!token) return <p className="card mt-6 p-5 text-danger" role="alert">{t('invalidLink')}</p>;

  return (
    <form ref={formRef} onSubmit={onSubmit} className="card mt-6 space-y-4 p-5" noValidate>
      <input type="hidden" name="token_hash" value={token} />
      <FormAlert state={state} />
      <Field id="password" label={t('password')} error={err('password')} hint={t('passwordLength')}>
        <input {...describe('password', err('password'), t('passwordLength'))} type="password" autoComplete="new-password" minLength={12} maxLength={128} className="field" dir="ltr" disabled={pending} />
      </Field>
      <Field id="confirm_password" label={t('confirmPassword')} error={err('confirm_password')}>
        <input {...describe('confirm_password', err('confirm_password'))} type="password" autoComplete="new-password" minLength={12} maxLength={128} className="field" dir="ltr" disabled={pending} />
      </Field>
      <p className="text-sm text-ink-muted">{t('confirmHint')}</p>
      <SubmitButton pending={pending}>{t('save')}</SubmitButton>
    </form>
  );
}
