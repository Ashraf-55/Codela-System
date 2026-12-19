import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MONEY_PAGES, moneyTitle } from '../src/lib/money-pages';

/** U-3: every money page has one consistent name pattern in Arabic and English, read from one place by the menu and the page title; no URL changed and no page went away. */
const SRC = join(__dirname, '..', 'src');
const BEFORE = ['/app/treasury', '/app/finance', '/app/estate-money', '/app/collections', '/app/cash', '/app/payments']; // the money pages before U-3

describe('money pages: one naming, one source (U-3)', () => {
  it('the same pattern in both languages, names unique, every page still exists at its old URL', () => {
    expect(Object.keys(MONEY_PAGES).sort()).toEqual([...BEFORE].sort());
    for (const [href, [ar, en]] of Object.entries(MONEY_PAGES)) {
      expect(ar).toMatch(/^💰 المالية · \S/); expect(en).toMatch(/^💰 Finance · \S/);
      expect(existsSync(join(SRC, 'app', href, 'page.tsx')), href).toBe(true);
      expect(moneyTitle(href, 'ar')).toBe(ar); expect(moneyTitle(href, 'en')).toBe(en);
    }
    for (const i of [0, 1]) expect(new Set(Object.values(MONEY_PAGES).map((n) => n[i])).size).toBe(BEFORE.length);
  });
  it('the menu and each page title read the name from MONEY_PAGES', () => {
    const shell = readFileSync(join(SRC, 'components/app/AppShell.tsx'), 'utf8');
    for (const href of BEFORE) {
      expect(shell, `menu: ${href}`).toContain(`'${href}', L(...MONEY_PAGES['${href}'])`);
      const page = readFileSync(join(SRC, 'app', href, 'page.tsx'), 'utf8');
      expect(page, `title: ${href}`).toMatch(new RegExp(`(MONEY_PAGES\\['${href}'\\]|moneyTitle\\('${href}')`));
    }
  });
});
