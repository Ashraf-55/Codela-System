import { fontsHref } from '@/lib/fonts';

/** A product's web fonts, served by this app (public/fonts, the same files Google Fonts serves): no outside origin to connect to before the hero text can paint. */
export function FontLinks({ slug }: { slug: string }) {
  return <link rel="stylesheet" href={fontsHref(slug)} />;
}
