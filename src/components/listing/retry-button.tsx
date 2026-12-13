'use client';

import { useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';

export function RetryButton() {
  const router = useRouter();
  const t = useTranslations('listing');
  const [pending, startTransition] = useTransition();
  return (
    <button type="button" className="btn-ghost" disabled={pending} aria-busy={pending} onClick={() => startTransition(() => router.refresh())}>
      {pending ? t('retrying') : t('retry')}
    </button>
  );
}
