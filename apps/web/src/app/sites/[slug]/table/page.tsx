import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { contrastRatio } from '@codela/design';
import { fontsHref } from '@/lib/fonts';
import { ROOT_DOMAIN, requestHost, serverApi } from '@/lib/server-api';
import type { Locale } from '@/lib/i18n';
import { RestaurantMenu } from '@/components/RestaurantSite';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Menu', robots: { index: false } };
interface Site { brand: Record<string, any>; locale: Locale; currency: string; productSlug: string }
const host = async (slug: string) => (slug === '_host' ? await requestHost() : `${slug}.${ROOT_DOMAIN}`);
const SAFE = /^#[0-9a-fA-F]{6}$/; const onColor = (bg: string) => (contrastRatio('#ffffff', bg) >= 4.5 ? '#ffffff' : '#0b1b2b');

/** The QR menu of one table: the restaurant's menu, ordering straight to that table (a waiter confirms before the kitchen sees it). */
export default async function TableMenu(props: { params: Promise<{ slug: string }>; searchParams: Promise<{ t?: string }> }) {
  const { slug } = await props.params; const { t: token } = await props.searchParams; const h = await host(slug);
  const s = (await serverApi<Site>('/public/site', h)).data; if (!s || s.productSlug !== 'restaurant') notFound();
  const locale: Locale = s.locale === 'en' ? 'en' : 'ar'; const t = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const table = token ? (await serverApi<{ number: string; zone: string | null }>(`/public/actions/table?t=${encodeURIComponent(token)}`, h)).data : null;
  const all = async (entity: string) => { const out: any[] = []; for (let p = 1; p <= 10; p++) { const r = await serverApi<any[]>(`/public/catalog/${entity}?pageSize=50&page=${p}`, h); out.push(...(r.data ?? [])); if (out.length >= ((r as any).meta?.total ?? 0) || !(r.data ?? []).length) break; } return out; };
  const [cats, items, groups] = await Promise.all([all('menuCategory'), all('menuItem'), all('modifierGroup')]);
  const primary = SAFE.test(s.brand.primaryColor ?? '') ? s.brand.primaryColor : '#0f766e'; const accent = SAFE.test(s.brand.secondaryColor ?? '') ? s.brand.secondaryColor : '#b45309';
  const home = slug === '_host' ? '/' : `/sites/${slug}`;
  return (
    <div className="tsite" data-product="restaurant" dir={locale === 'ar' ? 'rtl' : 'ltr'} lang={locale} style={{ ['--color-primary' as string]: primary, ['--color-on-primary' as string]: onColor(primary), ['--color-accent' as string]: accent, ['--color-on-accent' as string]: onColor(accent) }}>
      <link rel="stylesheet" href={fontsHref('restaurant')} />
      <header className="top"><div className="container row between"><a className="row" href={home} style={{ textDecoration: 'none', color: 'inherit' }}>{s.brand.logoUrl ? <img className="logo-img" src={s.brand.logoUrl} alt={s.brand.name} /> : <span className="brand-mark" aria-hidden="true">{String(s.brand.name ?? '').slice(0, 1)}</span>}<b>{s.brand.name}</b></a>
        {table && <span className="badge" data-testid="table-badge">🍽️ {t('طاولة', 'Table')} {table.number}</span>}</div></header>
      <main id="main">
        {!table ? <div className="container block"><div className="alert warn" role="alert">{t('رمز الطاولة غير صالح. اطلب من النادل رمزًا جديدًا.', 'This table code is not valid. Ask a waiter for a new one.')}</div></div>
          : <RestaurantMenu cats={cats} items={items} groups={groups} locale={locale} currency={s.currency} site={slug === '_host' ? undefined : slug} table={{ token: token!, number: table.number }} />}
      </main>
    </div>
  );
}
