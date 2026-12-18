import { fontsHref } from '@/lib/fonts';

/** A product's web fonts. The two font origins are preconnected (React hoists these links to <head>), so the font files arrive sooner and the hero text paints sooner. */
export function FontLinks({ slug }: { slug: string }) {
  if (slug) return null; // exp/h DIAGNOSTIC ONLY: no web fonts, to measure their share of LCP on CI. Never merge.
  return (
    <>
      <link rel="preconnect" href="https://fonts.googleapis.com" />
      <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
      <link rel="stylesheet" href={fontsHref(slug)} />
    </>
  );
}
