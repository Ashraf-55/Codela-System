import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ICONS, PRODUCT_THEMES } from '@codela/design';
import { config } from '../src/proxy';
import { identityHref } from '../src/lib/fonts';
import { iconFor } from '../src/lib/menu-icons';

const PUB = join(__dirname, '..', 'public'); const SRC = join(__dirname, '..', 'src');
const slugs = Object.keys(PRODUCT_THEMES);

describe('product identity', () => {
  it('every product has its own look and its own drawing, and no two looks are the same file', () => {
    const scenes = readFileSync(join(SRC, 'components/site2/Scene.tsx'), 'utf8'); const css = slugs.map((s) => readFileSync(join(PUB, identityHref(s)), 'utf8'));
    slugs.forEach((s, i) => { expect(scenes, s).toContain(`function ${s}()`); for (const other of slugs) if (other !== s) expect(css[i], `${s} styles ${other}`).not.toContain(`data-product="${other}"`); });
    expect(new Set(css).size).toBe(slugs.length); expect(identityHref('nope')).toBe('/identity/business.css');
  });
  it('the drawing colours and the reduced-motion switch are there for every product', () => {
    const css = readFileSync(join(SRC, 'components/site2/scene.css'), 'utf8');
    for (const s of slugs) { const own = readFileSync(join(PUB, 'scene', `${s}.css`), 'utf8'); expect(own, s).toContain(`.scene-box.scene-box)[data-product="${s}"]`); for (const [, name] of own.matchAll(/animation: (s-\w+)/g)) expect(own + css, `${s}: ${name}`).toContain(`@keyframes ${name} `); }
    expect(css).toMatch(/prefers-reduced-motion: reduce\) \{ \.scene-art \* \{ animation: none/);
  });
  it('public files are served as they are on a business’s own domain (its web fonts used to answer 404 there)', () => {
    const re = new RegExp(`^${config.matcher[0]}$`);
    for (const f of ['/sw.js', ...['fonts', 'identity', 'scene'].flatMap((d) => readdirSync(join(PUB, d)).filter((x) => existsSync(join(PUB, d, x))).slice(0, 3).map((x) => `/${d}/${x}`))]) expect(re.test(f), f).toBe(false);
    for (const page of ['/', '/table', '/order']) expect(re.test(page), page).toBe(true);
  });
  it('menu pages and numbers get an existing icon that fits them', () => {
    for (const [k, icon] of [['/app', 'grid'], ['/app/e/patient', 'users'], ['/app/e/invoice', 'receipt'], ['propertiesAvailable', 'house'], ['unitsAvailable', 'building'], ['/app/kitchen', 'flame'], ['/app/calendar', 'calendar-check'], ['/app/cash', 'wallet'], ['lowStock', 'alert'], ['shipmentsToday', 'calendar-check'], ['/app/pos', 'cart']]) { expect(iconFor(k), k).toBe(icon); expect(ICONS[icon], icon).toBeDefined(); }
    const used = [...readFileSync(join(SRC, 'lib/menu-icons.ts'), 'utf8').matchAll(/, '([a-z-]+)'\]/g)].map((m) => m[1]); for (const u of used) expect(ICONS[u], u).toBeDefined();
  });
});

describe('one palette for the menu and the screen', () => {
  const css = readFileSync(join(SRC, 'app/platform.css'), 'utf8');
  it('the dashboard menu has no fixed colour, so light / dark changes it with the rest of the screen', () => {
    const rules = css.split('\n').filter((l) => /\.sidebar|--sb-/.test(l)); expect(rules.length).toBeGreaterThan(8);
    for (const r of rules) for (const [rule] of r.matchAll(/[^{}]*(?:\.sidebar|--sb-)[^{}]*\{?[^{}]*\}/g)) expect(rule).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
  });
});
