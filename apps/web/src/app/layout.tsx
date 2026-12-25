import { asLocale } from '@codela/shared/src/locales';
import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import './globals.css';
import './design-v2.css';
import './site-engine.css';
import { Providers } from '@/components/Providers';
import { cookies, headers } from 'next/headers';
import { getLocale } from '@/lib/locale';
import { serverApi, siteHost } from '@/lib/server-api';
import { dirOf } from '@/lib/i18n';

export const metadata: Metadata = { title: { default: 'Codela Technology', template: '%s · Codela' }, description: 'Ten specialised SaaS products — one website and one complete management system per business.' };
export const viewport: Viewport = { width: 'device-width', initialScale: 1 };

export default async function RootLayout({ children }: { children: ReactNode }) {
  const locale = await getLocale();
  // A business's site declares the language of its content, not the visitor's interface language (audit L-3, WCAG 3.1.1).
  // Same request as the site page makes, so it is fetched once per render.
  const site = (await headers()).get('x-site-slug');
  const siteLang = site ? (await serverApi<{ locale?: string }>('/public/site', await siteHost(site))).data?.locale : undefined;
  const lang = siteLang === undefined ? locale : asLocale(siteLang);
  // the chosen light / dark mode is in the first HTML, so a dark screen never opens with a white flash
  const theme = site ? undefined : (await cookies()).get('theme')?.value;
  return (
    <html lang={lang} dir={dirOf(lang)} data-theme={theme === 'dark' || theme === 'light' ? theme : undefined}>
      <body suppressHydrationWarning><a className="skip" href="#main">{lang === 'ar' ? 'تخطَّ إلى المحتوى' : 'Skip to content'}</a><Providers locale={locale}>{children}</Providers></body>
    </html>
  );
}
