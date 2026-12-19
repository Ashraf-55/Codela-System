import { t } from './i18n';

/**
 * U-3: the money pages of the products are different on purpose (a restaurant's till, Business's books, Estate's collections
 * and targets, Fleet's driver cash, the payments a business's customers send), but they are named one way everywhere:
 * «💰 المالية · …» / «💰 Finance · …», and the menu shows them together in its money section. This is the one place their
 * names live: the menu and each page's title read them from here. URLs are unchanged.
 */
const PREFIX = { ar: '💰 المالية · ', en: '💰 Finance · ' };
const name = (ar: string, en: string): readonly [string, string] => [PREFIX.ar + ar, PREFIX.en + en];
export const MONEY_PAGES: Record<string, readonly [ar: string, en: string]> = {
  '/app/finance': name('الدفاتر والتقارير', 'Books & reports'),
  '/app/treasury': name('الخزينة', 'Treasury'),
  '/app/estate-money': name('الملخص والمستهدفات', 'Summary & targets'),
  '/app/collections': name('التحصيل والأقساط', 'Collections & instalments'),
  '/app/cash': name('تحصيلات المناديب', 'Driver cash'),
  '/app/payments': name(t('customerPayments', 'ar'), t('customerPayments', 'en')),
};
/** The name of a money page in the given language. */
export const moneyTitle = (href: keyof typeof MONEY_PAGES & string, locale: 'ar' | 'en') => MONEY_PAGES[href][locale === 'ar' ? 0 : 1];
