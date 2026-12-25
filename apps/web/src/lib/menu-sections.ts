import { MONEY_PAGES } from './money-pages';

/**
 * U-1 / L-4: the full menu («كل الأقسام») of every product is grouped into the same fixed sections, in the same order:
 * customers, operations, catalog, stock, money, team, settings. Only the dashboard and the product's main board and reports
 * stay on top. The record lists keep the sections the products already give them (each product's own section maps onto one
 * fixed section, and keeps its own name when it is the only one there), and every other page is placed here by its address.
 * Nothing is added or removed: the same pages, in sections. The essential menu is not affected.
 */
export interface Item { href: string; text: string; exact?: boolean; settings?: boolean }
export type SectionKey = 'customers' | 'operations' | 'catalog' | 'inventory' | 'money' | 'team' | 'settings';
export const SECTIONS: readonly { key: SectionKey; icon: string; ar: string; en: string }[] = [
  { key: 'customers', icon: 'users', ar: 'العملاء والمبيعات', en: 'Customers & sales' },
  { key: 'operations', icon: 'calendar-check', ar: 'العمليات اليومية', en: 'Daily operations' },
  { key: 'catalog', icon: 'tag', ar: 'الخدمات والمنتجات', en: 'Services & products' },
  { key: 'inventory', icon: 'box', ar: 'المخزون والمشتريات', en: 'Stock & purchasing' },
  { key: 'money', icon: 'wallet', ar: 'المالية', en: 'Finance' },
  { key: 'team', icon: 'user', ar: 'الفريق', en: 'Team' },
  { key: 'settings', icon: 'settings', ar: 'الإعدادات', en: 'Settings' },
];
/** Pages that stay on top of the full menu, above the sections. */
export const TOP_PAGES = ['/app', '/app/board', '/app/reports', '/app/clinic-reports'];

/** Where each product section of record lists goes (the API's groups: generic ones, and Business / Build / Estate's own). */
const GROUP_SECTION: Record<string, SectionKey> = {
  customers: 'customers', operations: 'operations', catalog: 'catalog', inventory: 'inventory', finance: 'money', people: 'team', setup: 'settings',
  sales: 'customers', projects: 'operations', production: 'operations', stock: 'inventory', costs: 'money', money: 'money', team: 'team', admin: 'settings',
};
const GROUP_SECTION_BY_PRODUCT: Record<string, Record<string, SectionKey>> = { realestate: { stock: 'catalog' } }; // Estate's «stock» is its properties and projects
export const sectionOfGroup = (product: string, group: string): SectionKey => GROUP_SECTION_BY_PRODUCT[product]?.[group] ?? GROUP_SECTION[group] ?? 'operations';

/** The section of each page that is not a record list. */
const PAGE_SECTION: Record<string, SectionKey> = {
  '/app/inbox': 'customers', '/app/lead-performance': 'customers', '/app/quotations': 'customers', '/app/board?b=quotations': 'customers', '/app/contracts': 'customers', '/app/estimates': 'customers',
  '/app/board?b=leads': 'customers', '/app/board?b=viewings': 'customers', '/app/board?b=reviews': 'customers', '/app/board?b=requests': 'customers', '/app/contacts': 'customers',
  '/app/today': 'operations', '/app/dental': 'operations', '/app/book': 'operations', '/app/timetable': 'operations', '/app/counter': 'operations', '/app/kitchen': 'operations', '/app/workorders': 'operations',
  '/app/warranties': 'operations', '/app/projects': 'operations', '/app/routes': 'operations', '/app/proofs': 'operations', '/app/pos': 'operations', '/app/floor': 'operations', '/app/calendar': 'operations',
  '/app/pharmacy': 'operations', '/app/lab': 'operations', '/app/radiology': 'operations', '/app/work': 'operations', '/app/studio': 'operations',
  '/app/property-new': 'catalog', '/app/course-builder': 'catalog', '/app/food-cost': 'catalog',
  '/app/salon-stock': 'inventory', '/app/stock': 'inventory', '/app/usage': 'inventory',
  ...Object.fromEntries(Object.keys(MONEY_PAGES).map((h) => [h, 'money' as const])), '/app/e-invoice': 'money', '/app/commissions': 'money',
  '/app/crew': 'team', '/app/attendance': 'team', '/app/board?b=applications': 'team', '/app/driver-accounts': 'team',
  '/app/table-qr': 'settings',
};
export const sectionOfPage = (href: string): SectionKey => PAGE_SECTION[href] ?? 'operations';
export const KNOWN_PAGES = Object.keys(PAGE_SECTION);

export interface Section { key: SectionKey; icon: string; ar: string; en: string; items: Item[] }
/**
 * Builds the full menu: the top pages, then the fixed sections in their fixed order (empty ones left out). `pages` are the
 * product's pages (top and others), `groups` its record lists by product section, `settings` the settings pages.
 */
export function fullMenu(product: string, pages: Item[], groups: { gk: string; g: { ar: string; en: string }; items: Item[] }[], settings: Item[]): { top: Item[]; sections: Section[] } {
  const top = pages.filter((i) => TOP_PAGES.includes(i.href));
  const by = new Map<SectionKey, Item[]>(SECTIONS.map((s) => [s.key, []]));
  for (const i of pages) if (!TOP_PAGES.includes(i.href)) by.get(sectionOfPage(i.href))!.push(i);
  const named = new Map<SectionKey, { ar: string; en: string }[]>();
  for (const { gk, g, items } of groups) { const k = sectionOfGroup(product, gk); by.get(k)!.push(...items); named.set(k, [...(named.get(k) ?? []), g]); }
  by.get('settings')!.push(...settings);
  const sections = SECTIONS.map((s) => { const own = named.get(s.key); const name = own?.length === 1 && s.key !== 'settings' ? own[0] : s; return { ...s, ar: name.ar, en: name.en, items: by.get(s.key)! }; }).filter((s) => s.items.length);
  return { top, sections };
}

/**
 * The side menu lists every destination once: an item is dropped only when its route is already listed. Two different
 * destinations that share a name both stay, and the later one is named by what it is (a record list, a board), so the
 * menu never shows two pages under one name and never hides a page because another one happens to share its name.
 */
export function menuKeeper(locale: 'ar' | 'en') {
  const hrefs = new Set<string>(); const texts = new Set<string>();
  const kind = (href: string) => (href.startsWith('/app/e/') ? (locale === 'ar' ? 'السجلات' : 'records') : href.startsWith('/app/board') ? (locale === 'ar' ? 'لوحة' : 'board') : (locale === 'ar' ? 'صفحة' : 'page'));
  return <T extends { href: string; text: string }>(item: T): T | null => {
    if (hrefs.has(item.href)) return null; hrefs.add(item.href);
    if (texts.has(item.text)) { const base = `${item.text} (${kind(item.href)})`; let text = base; for (let n = 2; texts.has(text); n++) text = `${base} ${n}`; item.text = text; }
    texts.add(item.text); return item;
  };
}
