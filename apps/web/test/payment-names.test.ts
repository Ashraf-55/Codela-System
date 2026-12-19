import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { t } from '../src/lib/i18n';

/**
 * A-5 / U-2: «الدفع اليدوي» used to name two different flows. Now each has its own name in Arabic and English, kept once in
 * the dictionary: what a business's customers pay it (/app/payments) and what the business pays Codela (billing, and the
 * Codela admin's review page). Labels only: routes and data are unchanged.
 */
const SRC = join(__dirname, '..', 'src');
const read = (p: string) => readFileSync(join(SRC, p), 'utf8');

describe('two money flows, two names (A-5 / U-2)', () => {
  it('the names differ in both languages and neither is the old shared «manual payment»', () => {
    for (const l of ['ar', 'en'] as const) {
      const names = [t('customerPayments', l), t('subscriptionPayment', l), t('subscriptionPayments', l)];
      expect(new Set(names).size).toBe(3);
      expect(t('customerPayments', l)).not.toBe(t('subscriptionPayments', l));
      for (const n of names) expect(n).not.toMatch(/يدوي|manual/i);
    }
    expect(t('subscriptionPayment', 'ar')).toContain('اشتراك'); expect(t('subscriptionPayment', 'en')).toMatch(/subscription/i);
    expect(t('customerPayments', 'ar')).toContain('عملائك'); expect(t('customerPayments', 'en')).toMatch(/customers/i);
  });

  it('every screen of each flow takes its name from the dictionary (one source)', () => {
    expect(read('lib/money-pages.ts')).toContain("name(t('customerPayments', 'ar'), t('customerPayments', 'en'))"); // the money pages' names (U-3) build on it
    expect(read('components/app/AppShell.tsx')).toContain("'/app/payments', L(...MONEY_PAGES['/app/payments'])");
    expect(read('app/app/payments/page.tsx')).toContain("moneyTitle('/app/payments', locale)");
    expect(read('components/ManualPayment.tsx')).toContain("tr('subscriptionPayment', locale)");
    expect(read('components/admin/AdminShell.tsx')).toContain("item('/admin/payments', t('subscriptionPayments'))");
    expect(read('app/admin/payments/page.tsx')).toContain("tr('subscriptionPayments', locale)");
    for (const f of ['components/app/AppShell.tsx', 'app/app/payments/page.tsx', 'components/ManualPayment.tsx', 'components/admin/AdminShell.tsx', 'app/admin/payments/page.tsx'])
      expect(read(f), f).not.toMatch(/دفع يدوية|مدفوعات العملاء اليدوية|manual payment method|'Customer payments'/);
  });
});
