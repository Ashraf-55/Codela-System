import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PRODUCT_THEMES } from '@codela/design';
import { fontsHref, googleFontsHref, productFamilies } from '../src/lib/fonts';

const PUB = join(__dirname, '..', 'public');
const css = (slug: string) => readFileSync(join(PUB, fontsHref(slug)), 'utf8');

// CI Lighthouse: with display=swap the web font replaced the fallback after the first paint and moved the page (business site
// CLS 0.102-0.114). display=optional never swaps after the paint: the font is used when it is ready in time (and from the cache on
// later pages), so the layout never shifts because of a font (CLS 0 on every site in the CI check).
describe('product web fonts', () => {
  it('never swap after the first paint (display=optional), for every product', () => {
    for (const slug of Object.keys(PRODUCT_THEMES)) {
      expect(googleFontsHref(slug), slug).toMatch(/[?&]display=optional$/);
      const faces = css(slug).match(/@font-face\s*{[^}]*}/g) ?? [];
      expect(faces.length, slug).toBeGreaterThan(0);
      for (const f of faces) expect(f, slug).toContain('font-display: optional');
      expect(css(slug), slug).not.toContain('display: swap');
    }
  });

  it("asks for the product's own Arabic and Latin faces at 400 and 700", () => {
    const t = PRODUCT_THEMES.medical; const href = googleFontsHref('medical');
    expect(href).toContain(`family=${t.fonts.ar[0].replace(/ /g, '+')}:wght@400;700`);
    expect(href).toContain(`family=${t.fonts.en[0].replace(/ /g, '+')}:wght@400;700`);
    for (const fam of productFamilies('medical')) for (const w of ['400', '700']) expect(css('medical')).toMatch(new RegExp(`font-family: '${fam}';\\s*font-style: normal;\\s*font-weight: ${w};`));
  });

  // H-4: Google Fonts made the hero text wait for two outside origins (CI: the 7 sites that load fonts had LCP 2.7-3.4 s, the 3 that load none 2.4 s).
  it('are served by this app: every file a stylesheet names is in public/fonts, with its family licence, and no outside origin is left', () => {
    for (const slug of Object.keys(PRODUCT_THEMES)) {
      expect(fontsHref(slug), slug).toBe(`/fonts/${slug}.css`);
      const text = css(slug); expect(text, slug).not.toMatch(/fonts\.(gstatic|googleapis)\.com\/s\//);
      const urls = [...text.matchAll(/url\(([^)]+)\)/g)].map((m) => m[1]);
      expect(urls.length, slug).toBeGreaterThan(0);
      for (const u of urls) { expect(u, slug).toMatch(/^\/fonts\/files\/[a-z0-9]+\/v\d+\/[\w-]+\.woff2$/); expect(existsSync(join(PUB, u)), u).toBe(true); }
      for (const fam of productFamilies(slug)) expect(readFileSync(join(PUB, 'fonts', 'files', fam.replace(/ /g, '').toLowerCase(), 'OFL.txt'), 'utf8'), fam).toMatch(/SIL OPEN FONT LICENSE Version 1\.1/i);
    }
    expect(fontsHref('nope')).toBe('/fonts/business.css');
  });
});
