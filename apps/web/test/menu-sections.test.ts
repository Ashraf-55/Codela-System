import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { KNOWN_PAGES, SECTIONS, TOP_PAGES, fullMenu, sectionOfGroup } from '../src/lib/menu-sections';

/**
 * U-1 / L-4: the full menu is grouped into the same fixed sections in every product. Proven here on the pure function:
 * every page given goes out exactly once (none lost, none doubled), the sections keep their fixed order, and every page
 * the menu can list has a home. The browser side (same page count per product, no duplicate names) is essential-menu.spec
 * and navigation.spec.
 */
const SHELL = readFileSync(join(__dirname, '..', 'src', 'components', 'app', 'AppShell.tsx'), 'utf8');
const PRODUCT_GROUPS = { generic: ['customers', 'operations', 'catalog', 'inventory', 'finance', 'people', 'setup'], business: ['sales', 'projects', 'production', 'finance', 'stock', 'people', 'admin'], construction: ['sales', 'projects', 'costs', 'stock', 'people', 'admin'], realestate: ['sales', 'stock', 'money', 'team', 'admin'] };

describe('full menu in fixed sections (U-1)', () => {
  it('every page the menu can list (work pages and settings) has a section, or stays on top', () => {
    const hrefs = [...SHELL.matchAll(/'(\/app\/[a-z-]+(?:\?b=[a-z]+)?)'/g)].map((m) => m[1]).filter((h) => !h.startsWith('/app/e/'));
    const settings = ['/app/billing', '/app/roles', '/app/settings', '/app/site', '/app/domains', '/app/outbox', '/app/team', '/app/audit'];
    for (const h of new Set(hrefs)) if (!settings.includes(h)) expect(TOP_PAGES.includes(h) || KNOWN_PAGES.includes(h), h).toBe(true);
  });
  it('each product section maps onto one fixed section', () => {
    for (const [p, gs] of Object.entries(PRODUCT_GROUPS)) for (const g of gs) expect(SECTIONS.map((s) => s.key), `${p}/${g}`).toContain(sectionOfGroup(p, g));
    expect(sectionOfGroup('realestate', 'stock')).toBe('catalog'); expect(sectionOfGroup('business', 'stock')).toBe('inventory');
  });
  it('no page is lost or doubled, the order of sections is fixed, and a section alone keeps its product name', () => {
    const pages = ['/app', '/app/board', '/app/today', '/app/finance', '/app/contacts', '/app/crew', '/app/table-qr', '/app/zzz-new'].map((href) => ({ href, text: href }));
    const groups = [{ gk: 'sales', g: { ar: 'ع', en: 'Clients & sales' }, items: [{ href: '/app/e/lead', text: 'lead' }] }, { gk: 'stock', g: { ar: 'ع', en: 'Properties & projects' }, items: [{ href: '/app/e/property', text: 'property' }] }, { gk: 'money', g: { ar: 'م', en: 'Collections & finance' }, items: [{ href: '/app/e/installment', text: 'inst' }] }];
    const settings = [{ href: '/app/settings', text: 'settings', settings: true }, { href: '/app/team', text: 'team', settings: true }];
    const m = fullMenu('realestate', pages, groups, settings);
    const out = [...m.top, ...m.sections.flatMap((s) => s.items)].map((i) => i.href);
    expect(out.sort()).toEqual([...pages, ...groups.flatMap((g) => g.items), ...settings].map((i) => i.href).sort());
    expect(m.top.map((i) => i.href)).toEqual(['/app', '/app/board']);
    const order = SECTIONS.map((s) => s.key); expect(m.sections.map((s) => order.indexOf(s.key))).toEqual([...m.sections.map((s) => order.indexOf(s.key))].sort((a, b) => a - b));
    expect(m.sections.find((s) => s.key === 'catalog')?.en).toBe('Properties & projects'); // Estate's own name kept
    expect(m.sections.find((s) => s.key === 'money')?.en).toBe('Collections & finance'); // one product section there: its name, with the money pages added
    expect(m.sections.find((s) => s.key === 'settings')?.items.map((i) => i.href)).toEqual(['/app/table-qr', '/app/settings', '/app/team']);
    expect(m.sections.find((s) => s.key === 'operations')?.items.map((i) => i.href)).toEqual(['/app/today', '/app/zzz-new']); // an unknown page still shows
  });
});
