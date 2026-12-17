import { PRODUCT_THEMES, type ProductSlug } from '@codela/design';
import manifest from '@/lib/fonts-manifest.json';

/** Preloads a product's main Arabic face (bold for headings, regular for text) from this site, so it is ready for the first paint
 *  and the text never swaps under the reader. The @font-face rules for every product live in app/fonts.css (scripts/sync-fonts.mts). */
export function FontLinks({ slug }: { slug: string }) {
  const t = PRODUCT_THEMES[slug as ProductSlug] ?? PRODUCT_THEMES.business; const files = (manifest as Record<string, Record<string, string>>)[t.fonts.ar[0]] ?? {};
  return <>{['700-arabic', '400-arabic'].filter((k) => files[k]).map((k) => <link key={k} rel="preload" as="font" type="font/woff2" href={files[k]} crossOrigin="anonymous" />)}</>;
}
