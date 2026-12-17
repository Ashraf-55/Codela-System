import { describe, expect, it } from 'vitest';
import { PRODUCT_THEMES } from '@codela/design';
import { fontsHref } from '../src/lib/fonts';

// CI Lighthouse: with display=swap the web font replaced the fallback after the first paint and moved the page (business site
// CLS 0.102-0.114). display=optional never swaps after the paint: the font is used when it is ready in time (and from the cache on
// later pages), so the layout never shifts because of a font (CLS 0 on every site in the CI check).
describe('product web fonts', () => {
  it('never swap after the first paint (display=optional), for every product', () => {
    for (const slug of Object.keys(PRODUCT_THEMES)) {
      const href = fontsHref(slug);
      expect(href, slug).toMatch(/[?&]display=optional$/);
      expect(href, slug).not.toContain('display=swap');
    }
  });

  it("asks for the product's own Arabic and Latin faces at 400 and 700", () => {
    const t = PRODUCT_THEMES.medical; const href = fontsHref('medical');
    expect(href).toContain(`family=${t.fonts.ar[0].replace(/ /g, '+')}:wght@400;700`);
    expect(href).toContain(`family=${t.fonts.en[0].replace(/ /g, '+')}:wght@400;700`);
  });
});
