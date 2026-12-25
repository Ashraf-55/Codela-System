import { Icon } from '@/components/site2/Icon';
import { asLocale, localeDir } from '@codela/shared/src/locales';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { contrastRatio } from '@codela/design';
import { FontLinks } from '@/components/FontLinks';
import { serverApi, siteHost } from '@/lib/server-api';
import type { Locale } from '@/lib/i18n';
import { StoreOrder } from '@/components/StoreOrder';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Order', robots: { index: false } };
interface Site { brand: Record<string, any>; locale: Locale; currency: string; productSlug: string }
const SAFE = /^#[0-9a-fA-F]{6}$/; const onColor = (bg: string) => (contrastRatio('#ffffff', bg) >= 4.5 ? '#ffffff' : '#0b1b2b');

/** The store's order page: follow an order and pay for it (plan 6.2: tracking and InstaPay / Vodafone Cash live here, not on the home page). */
export default async function OrderPage(props: { params: Promise<{ slug: string }> }) {
  const { slug } = await props.params; const r = await serverApi<Site>('/public/site', await siteHost(slug)); const s = r.data;
  if (!s || s.productSlug !== 'ecommerce') notFound();
  const locale: Locale = asLocale(s.locale); const t = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const primary = SAFE.test(s.brand.primaryColor ?? '') ? s.brand.primaryColor : '#0f766e'; const accent = SAFE.test(s.brand.secondaryColor ?? '') ? s.brand.secondaryColor : '#b45309';
  const home = slug === '_host' ? '/' : `/sites/${slug}`;
  return (
    <div className="tsite" data-product="ecommerce" dir={localeDir(locale)} lang={locale} style={{ ['--color-primary' as string]: primary, ['--color-on-primary' as string]: onColor(primary), ['--color-accent' as string]: accent, ['--color-on-accent' as string]: onColor(accent) }}>
      <FontLinks slug={'ecommerce'} />
      <header className="top"><div className="container row between"><a className="row" href={home} style={{ textDecoration: 'none', color: 'inherit' }}>{s.brand.logoUrl ? <img className="logo-img" src={s.brand.logoUrl} alt={s.brand.name} /> : <span className="brand-mark" aria-hidden="true">{String(s.brand.name ?? '?').trim().slice(0, 1).toUpperCase()}</span>}<b style={{ fontSize: '1.25rem' }}>{s.brand.name}</b></a>
        <nav className="row" aria-label="Site"><a href={`${home}#store`}>{t('المتجر', 'Shop')}</a><a href={`${home}#contact`}>{t('تواصل', 'Contact')}</a><a className="cta" href={`${home}#cart`}><Icon name="cart" size={16} /> {t('السلة', 'Cart')}</a></nav></div></header>
      <main id="main" className="block"><div className="container">
        <StoreOrder locale={locale} currency={s.currency} site={slug === '_host' ? undefined : slug} home={home} />
      </div></main>
    </div>
  );
}
