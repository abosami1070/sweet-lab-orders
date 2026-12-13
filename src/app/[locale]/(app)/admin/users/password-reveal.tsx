'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Check, Copy, KeyRound } from 'lucide-react';

// الرابط حساس ومحدود العمر؛ ينسخه المشرف صراحة ولا يرسل تلقائياً إلى طرف ثالث.
export function SetupLinkReveal({ email, setupLink, name }: { email: string; setupLink: string; name?: string }) {
  const t = useTranslations('admin.users');
  const [copied, setCopied] = useState<'link' | 'message' | null>(null);
  const message = t('shareSetupMessage', { name: name || email, url: setupLink, email });
  const copy = async (value: string, which: 'link' | 'message') => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(which);
      setTimeout(() => setCopied(null), 2500);
    } catch {
      window.prompt(t('copyManually'), value);
    }
  };
  return (
    <div className="space-y-4 rounded-card border-2 border-primary bg-surface p-5">
      <div className="flex items-start gap-3">
        <KeyRound className="mt-1 h-6 w-6 shrink-0" aria-hidden />
        <div>
          <p className="font-bold">{t('setupLinkTitle')}</p>
          <p className="text-sm text-ink-muted">{t('setupLinkHint')}</p>
        </div>
      </div>
      <p dir="ltr" className="break-all font-bold rtl:text-right">{email}</p>
      <label className="block text-sm font-bold" htmlFor="setup-link">{t('setupLinkLabel')}</label>
      <textarea id="setup-link" value={setupLink} readOnly rows={3} dir="ltr" className="field select-all text-sm" />
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => copy(setupLink, 'link')} className="btn-primary">
          {copied === 'link' ? <Check className="h-4 w-4" aria-hidden /> : <Copy className="h-4 w-4" aria-hidden />}
          {copied === 'link' ? t('copied') : t('copySetupLink')}
        </button>
        <button type="button" onClick={() => copy(message, 'message')} className="btn-ghost">
          {copied === 'message' ? <Check className="h-4 w-4" aria-hidden /> : <Copy className="h-4 w-4" aria-hidden />}
          {copied === 'message' ? t('copied') : t('copyMessage')}
        </button>
      </div>
    </div>
  );
}
