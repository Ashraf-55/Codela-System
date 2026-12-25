import './platform.css'; // platform pages only: public sites do not load it (H-4 stage 3)
import Link from 'next/link';
import { SceneBox } from '@/components/site2/Scene';
import { Icon } from '@/components/site2/Icon';
import { Page, SiteFooter, SiteHeader } from '@/components/Site';
import { CONTENT, PRODUCT_NAMES } from '@/lib/content';
import { getLocale } from '@/lib/locale';
import { t } from '@/lib/i18n';

export default async function Home() {
  const locale = await getLocale(); const slugs = Object.keys(PRODUCT_NAMES);
  return (
    <>
      <SiteHeader locale={locale} />
      <Page>
        <section className="hero home-hero"><div className="container"><div className="stack">
          <h1>{t('heroTitle', locale)}</h1><p>{t('heroSub', locale)}</p>
          <div className="row"><Link className="btn signal" href="/register">{t('register', locale)}</Link><Link className="btn" href="/contact" style={{ background: 'transparent', color: '#fff' }}>{t('requestDemo', locale)}</Link></div></div>
          <div className="home-reel" aria-hidden="true">{['medical', 'automotive', 'learning', 'booking'].map((s) => <SceneBox key={s} product={s}>{null}</SceneBox>)}</div>
        </div></section>
        <section id="products" className="section"><div className="container stack"><h2>{t('products', locale)}</h2>
          <div className="home-products">{slugs.map((s) => (
            <Link key={s} href={`/products/${s}`}><SceneBox product={s}><h3>{PRODUCT_NAMES[s][locale]}</h3><p>{CONTENT[s].tagline[locale]}</p><p className="small">{CONTENT[s].audience[locale]}</p></SceneBox></Link>))}</div></div></section>
        <section className="section alt"><div className="container stack"><h2>{t('howTitle', locale)}</h2>
          <div className="grid g3">{(locale === 'ar' ? ['اختر المنتج المناسب لنشاطك', 'فعّل تجربتك المجانية في دقائق', 'أدر نشاطك وانشر موقعك باسمك ودومينك'] : ['Pick the product for your business', 'Start your free trial in minutes', 'Run your business and publish your branded website']).map((x, i) => (
            <div key={i} className="card"><Icon name={['grid', 'sparkles', 'globe'][i]} size={34} /><p><b>{x}</b></p></div>))}</div></div></section>
      </Page>
      <SiteFooter locale={locale} />
    </>
  );
}
