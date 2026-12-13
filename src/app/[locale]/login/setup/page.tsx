import { getTranslations } from 'next-intl/server';
import { BrandMark } from '@/components/brand-mark';
import { PasswordSetupForm } from './setup-form';

export async function generateMetadata() {
  const t = await getTranslations('auth.setup');
  return { title: t('title'), robots: { index: false, follow: false }, referrer: 'no-referrer' as const };
}

export default async function PasswordSetupPage() {
  const t = await getTranslations('auth.setup');
  return (
    <main className="flex min-h-dvh items-center justify-center px-5 py-10">
      <section className="w-full max-w-md">
        <BrandMark className="mb-5 h-12 w-12" />
        <h1 className="text-2xl font-extrabold">{t('title')}</h1>
        <p className="mt-2 text-ink-muted">{t('description')}</p>
        <PasswordSetupForm />
      </section>
    </main>
  );
}
