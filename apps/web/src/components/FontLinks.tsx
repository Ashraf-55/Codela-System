import { fontsHref, identityHref } from '@/lib/fonts';

/** The look of a product's website (public/identity): only this product's rules are downloaded. */
export function IdentityLink({ slug }: { slug: string }) {
  return <link rel="stylesheet" href={identityHref(slug)} />;
}

/** A product's web fonts, served by this app (public/fonts, the same files Google Fonts serves): no outside origin to connect to before the hero text can paint. */
export function FontLinks({ slug }: { slug: string }) {
  return <link rel="stylesheet" href={fontsHref(slug)} />;
}
