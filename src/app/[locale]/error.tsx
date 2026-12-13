'use client';

import { useTranslations } from 'next-intl';
import { CircleAlert, RotateCcw } from 'lucide-react';

export default function PageError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const t = useTranslations('dataLoad');

  return (
    <section role="alert" className="card mx-auto my-8 max-w-xl space-y-4 p-6">
      <CircleAlert className="h-8 w-8 text-danger" aria-hidden />
      <h1 className="text-xl font-bold">{t('title')}</h1>
      <p className="text-ink-muted">{t('body')}</p>
      <button type="button" onClick={reset} className="btn-primary">
        <RotateCcw className="h-4 w-4" aria-hidden />
        {t('retry')}
      </button>
    </section>
  );
}
