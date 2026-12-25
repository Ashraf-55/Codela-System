import { PRODUCT_THEMES, type ProductSlug } from '@codela/design';

const theme = (slug: string) => PRODUCT_THEMES[slug as ProductSlug] ?? PRODUCT_THEMES.business;
/** The product's Arabic and Latin faces (each at most once). */
export const productFamilies = (slug: string): string[] => { const t = theme(slug); return [...new Set([t.fonts.ar[0], t.fonts.en[0]])]; };

/** The Google Fonts stylesheet the self-hosted copy is taken from (scripts/fetch-fonts.mts): the product's Arabic + Latin faces at 400 and 700
 *  (both exist for every face we use). display=optional: a face is used when it is ready for the first paint (and from the cache on later
 *  pages), and never swapped in afterwards, so a font never moves the page. */
export function googleFontsHref(slug: string): string {
  return `https://fonts.googleapis.com/css2?${productFamilies(slug).map((f) => `family=${f.replace(/ /g, '+')}:wght@400;700`).join('&')}&display=optional`;
}

/** The product's font stylesheet, served by this app (public/fonts): the same files, subsets, weights and display=optional as Google serves,
 *  so the hero text no longer waits for two outside origins before it can paint (H-4). Falls back to system fonts if a file is missing. */
export function fontsHref(slug: string): string {
  return `/fonts/${slug in PRODUCT_THEMES ? slug : 'business'}.css`;
}
/** The product's website look, one small stylesheet each (public/identity). */
export const identityHref = (slug: string): string => `/identity/${slug in PRODUCT_THEMES ? slug : 'business'}.css`;
