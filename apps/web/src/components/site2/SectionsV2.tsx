import { Icon } from './Icon';
import { Reveal } from './Motion';
import { GenericSection, sectionContent, type Hours, type SiteContent } from '../SiteSections';
import type { SiteLocale } from '@codela/shared';
import { fieldLabel, fmtMoney, enumLabel, type Locale } from '@/lib/i18n';

const CARD_TYPES = ['about', 'services', 'testimonials', 'pricing', 'products', 'booking'];
const TITLE: Record<string, [string, string]> = { about: ['لماذا نحن', 'Why us'], services: ['خدماتنا', 'Our services'], testimonials: ['آراء العملاء', 'What clients say'], pricing: ['الأسعار', 'Pricing'], products: ['منتجاتنا', 'Our products'], booking: ['الحجز', 'Booking'] };

/** Icon cards instead of a paragraph + tick list (plan 5.3): icon + short title + one line. The long text stays one click away. */
export function SectionV2({ type, content, hours, address, locale, productSlug, name }: { type: string; content?: SiteContent; hours?: Hours | null; address?: string | null; locale: SiteLocale; productSlug: string; name: string }) {
  if (!CARD_TYPES.includes(type)) return <GenericSection type={type} content={content} hours={hours} address={address} locale={locale} productSlug={productSlug} name={name} />;
  const c = sectionContent(productSlug, type, locale, name, content); const items = (c.items ?? []) as { title?: string; text?: string; icon?: string }[]; const ar = locale === 'ar';
  const title = c.title || (TITLE[type] ? TITLE[type][ar ? 0 : 1] : type);
  return (
    <section id={`sec-${type}`} className="block"><div className="container stack">
      <Reveal><h2>{title}</h2></Reveal>
      {items.length > 0 && <div className="icon-cards">{items.map((x, i) => (
        <Reveal key={i} delay={i * 60}><article className="icon-card"><span className="ico"><Icon name={x.icon ?? (type === 'about' ? 'check' : 'sparkles')} size={26} /></span><h3>{x.title}</h3>{x.text && <p>{x.text}</p>}</article></Reveal>))}</div>}
      {c.text && <details className="more-text"><summary>{ar ? 'اعرف أكثر' : 'Learn more'}</summary><p>{c.text}</p></details>}
    </div></section>
  );
}

export interface CatalogMeta { entity: string; labelAr: string; labelEn: string; titleField: string; fields: { key: string; type: string; labelAr?: string; labelEn?: string; valueLabels?: Record<string, [string, string]> }[] }
const IMG_KEYS = ['imageUrl', 'image', 'photoUrl', 'photo', 'coverUrl', 'cover', 'thumbnail', 'logoUrl'];
const imgOf = (r: Record<string, unknown>): string | undefined => {
  for (const k of IMG_KEYS) { const v = r[k]; if (typeof v === 'string' && /^(https:\/\/|\/api\/v1\/public\/files\/)/.test(v)) return v; }
  const a = r.images; if (Array.isArray(a)) { const f = a.find((x) => x && typeof x === 'object' && typeof (x as { url?: unknown }).url === 'string') as { url: string } | undefined; if (f) return f.url; }
  return undefined;
};
/** image + name + price/status + one button (plan 5.4). A product-less row still gets a clean card with an icon instead of an empty box. */
export function CatalogCardV2({ row, c, locale, currency, href, cta, icon }: { row: Record<string, unknown>; c: CatalogMeta; locale: Locale; currency: string; href: string; cta: string; icon: string }) {
  const title = String(row[c.titleField] ?? row.name ?? row.title ?? ''); const img = imgOf(row);
  const money = c.fields.find((f) => f.type === 'money' && typeof row[f.key] === 'number'); const status = c.fields.find((f) => ['status', 'purpose', 'kind', 'type', 'level'].includes(f.key) && typeof row[f.key] === 'string');
  const facts = c.fields.filter((f) => f !== money && f !== status && f.key !== c.titleField && ['int', 'string', 'enum'].includes(f.type) && row[f.key] !== undefined && row[f.key] !== null && row[f.key] !== '' && !IMG_KEYS.includes(f.key) && String(row[f.key]).length < 40).slice(0, 2);
  return (
    <Reveal><article className="catalog-card">
      <div className="thumb">{img ? <img src={img} alt={title} loading="lazy" decoding="async" width={400} height={300} /> : <span className="ph" aria-hidden="true"><Icon name={icon} size={44} /></span>}</div>
      <div className="body"><h3>{title}</h3>
        <p className="meta">{status && <span className="chip">{enumLabel(String(row[status.key]), locale, status as never)}</span>}{facts.map((f) => <span key={f.key} className="fact">{fieldLabel(f.key, locale, f)}: {f.type === 'enum' ? enumLabel(String(row[f.key]), locale, f as never) : String(row[f.key])}</span>)}</p>
        <div className="foot">{money ? <b className="price">{fmtMoney(Number(row[money.key]), currency, locale)}</b> : <span />}<a className="btn sm primary" href={href}>{cta}</a></div></div>
    </article></Reveal>
  );
}
