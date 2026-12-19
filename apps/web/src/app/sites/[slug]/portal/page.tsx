import { asLocale, localeDir } from '@codela/shared/src/locales';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { PortalApp } from '@/components/PortalApp';
import { serverApi, siteHost } from '@/lib/server-api';
import type { Locale } from '@/lib/i18n';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Account', robots: { index: false } };

export default async function Portal(props: { params: Promise<{ slug: string }> }) {
  const { slug } = await props.params; const site = await serverApi<{ brand: { name: string }; locale: Locale; currency: string }>('/public/site', await siteHost(slug));
  if (!site.data) notFound();
  const locale = asLocale(site.data.locale);
  return (
    <main id="main" className="container" dir={localeDir(locale)} lang={locale} style={{ paddingBlock: 32 }}>
      <PortalApp site={slug === '_host' ? undefined : slug} locale={locale} currency={site.data.currency} brandName={site.data.brand.name} />
    </main>
  );
}
