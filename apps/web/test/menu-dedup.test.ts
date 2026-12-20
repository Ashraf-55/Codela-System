import { describe, expect, it } from 'vitest';
import { menuKeeper } from '../src/lib/menu-sections';

/**
 * The side menu drops a page only when it is the same destination (route) as one already listed. Two different
 * destinations that happen to share a name (business, English: the «Attendance» day sheet and the attendance
 * records; the quotations page and the quotations board) both stay, the later one named by what it is.
 */
const run = (locale: 'ar' | 'en', items: { href: string; text: string }[]) => { const keep = menuKeeper(locale); return items.map((i) => keep({ ...i })).filter(Boolean); };

describe('menu de-duplication by route, not by name', () => {
  it('the same route twice is listed once', () => {
    expect(run('en', [{ href: '/app/board?b=quotations', text: 'Quotations' }, { href: '/app/board?b=quotations', text: 'Quotations' }])).toHaveLength(1);
  });
  it('a page and a record list with one name both stay, with different names (EN attendance)', () => {
    const out = run('en', [{ href: '/app/attendance', text: 'Attendance' }, { href: '/app/e/attendance', text: 'Attendance' }]);
    expect(out.map((i) => i!.href)).toEqual(['/app/attendance', '/app/e/attendance']);
    expect(out.map((i) => i!.text)).toEqual(['Attendance', 'Attendance (records)']);
  });
  it('a page and a board with one name both stay (AR quotations)', () => {
    const out = run('ar', [{ href: '/app/quotations', text: 'عروض الأسعار' }, { href: '/app/board?b=quotations', text: 'عروض الأسعار' }]);
    expect(out.map((i) => i!.text)).toEqual(['عروض الأسعار', 'عروض الأسعار (لوحة)']);
  });
  it('names stay unique even when the suffixed name is taken too', () => {
    const out = run('en', [{ href: '/app/x', text: 'X' }, { href: '/app/e/x', text: 'X (records)' }, { href: '/app/e/y', text: 'X' }]);
    expect(new Set(out.map((i) => i!.text)).size).toBe(3); expect(out).toHaveLength(3);
  });
  it('the menu shell uses it (no name-based dropping left)', async () => {
    const { readFileSync } = await import('node:fs'); const { join } = await import('node:path');
    const shell = readFileSync(join(__dirname, '..', 'src', 'components', 'app', 'AppShell.tsx'), 'utf8');
    expect(shell).toContain('menuKeeper('); expect(shell).not.toContain('seenText');
  });
});
