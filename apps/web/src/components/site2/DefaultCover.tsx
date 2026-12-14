import { ICONS, SITE_VISUALS_ICON } from './cover-icons';

/** The cover shown until the owner uploads their own (plan 5.5): an illustration drawn from the brand colours and the product's own icon. Pure SVG, a few hundred bytes, nothing to download. */
export function DefaultCover({ product }: { product: string }) {
  const icon = SITE_VISUALS_ICON[product] ?? 'star'; const body = (ICONS[icon] ?? ICONS.star).body;
  return (
    <svg className="cover-art" viewBox="0 0 800 500" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">
      <defs><linearGradient id="cg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="var(--color-primary)" /><stop offset="1" stopColor="var(--color-accent)" /></linearGradient></defs>
      <rect width="800" height="500" fill="url(#cg)" />
      <circle cx="660" cy="90" r="170" fill="#fff" opacity=".08" /><circle cx="90" cy="440" r="210" fill="#fff" opacity=".07" /><circle cx="420" cy="250" r="120" fill="#fff" opacity=".06" />
      <g fill="none" stroke="#fff" strokeWidth="1.1" strokeLinecap="round" strokeLinejoin="round" opacity=".9">
        <g transform="translate(470 110) scale(10)" dangerouslySetInnerHTML={{ __html: body }} />
        <g transform="translate(120 300) scale(4.5)" opacity=".35" dangerouslySetInnerHTML={{ __html: body }} />
        <g transform="translate(640 330) scale(3.2)" opacity=".3" dangerouslySetInnerHTML={{ __html: body }} />
      </g>
    </svg>
  );
}
