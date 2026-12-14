import { Icon } from './Icon';
import { DefaultCover } from './DefaultCover';
import { CountUp } from './Motion';

export interface Trust { icon: string; label: string; value: number }
interface Feature { icon: string; title: string }

/** Hero in three seconds (plan 5.1): cover image/video, one short line, 3-4 icon features, one main button + one secondary, and a trust strip made only of real counts. */
export function HeroV2({ title, tagline, features, brand, product, locale, cta, ctaLabel, secondaryLabel, trust }: {
  title: string; tagline: string; features: Feature[]; brand: { coverUrl?: string | null; coverVideoUrl?: string | null; name?: string }; product: string; locale: 'ar' | 'en';
  cta: string; ctaLabel: string; secondaryLabel: string; trust: Trust[];
}) {
  const vid = brand.coverVideoUrl; const img = brand.coverUrl;
  return (
    <section className="t-hero2" aria-labelledby="hero-title">
      <div className="hero-media" aria-hidden="true">
        {vid ? <video className="cover-media" muted loop playsInline autoPlay preload="metadata" poster={img ?? undefined}><source src={vid} /></video>
          : img ? <img className="cover-media" src={img} alt="" fetchPriority="high" decoding="async" />
          : <DefaultCover product={product} />}
        <span className="hero-shade" />
      </div>
      <div className="container hero-body">
        <h1 id="hero-title" className="reveal in">{title}</h1>
        {tagline && <p className="tagline reveal in">{tagline}</p>}
        <div className="actions reveal in"><a className="btn primary pulse" href={cta}>{ctaLabel}</a><a className="btn ghost" href="#contact">{secondaryLabel}</a></div>
        {features.length > 0 && <ul className="hero-features" aria-label={locale === 'ar' ? 'أهم المميزات' : 'Key features'}>{features.slice(0, 4).map((f, i) => <li key={i} className="reveal" style={{ transitionDelay: `${i * 70}ms` }}><span className="ico"><Icon name={f.icon} size={22} /></span><span>{f.title}</span></li>)}</ul>}
      </div>
      {trust.length > 0 && <div className="trust-strip"><ul className="container">{trust.map((t, i) => <li key={i}><Icon name={t.icon} size={20} /><b><CountUp value={t.value} locale={locale} /></b><span>{t.label}</span></li>)}</ul></div>}
    </section>
  );
}
