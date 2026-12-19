/**
 * The languages Codela speaks: the one list the API's checks, the web's direction and number/date formats, and the
 * settings page read. Arabic and English are complete today; every label in the products carries both (labelAr / labelEn).
 *
 * Adding a language (a business decision, then translation work reviewed by a native speaker):
 *   1. add it to LOCALE_INFO below (direction and the Intl tags for numbers and dates);
 *   2. add its pack to LANGUAGE_PACKS: every English source text (product labels, list values, server messages and the web
 *      dictionary) with its translation. apps/api/test/i18n-completeness.test.ts fails until the pack covers all of them.
 * English stays the source text, so a pack never has to follow code keys.
 */
export interface LocaleInfo {
  /** The language's own name, shown in the language menus. */
  nativeName: string;
  dir: 'rtl' | 'ltr';
  /** Intl tag for numbers and amounts. */
  number: string;
  /** Intl tag for dates (English dates read day/month, so en-GB, while numbers stay en-US). */
  date: string;
}

export const LOCALE_INFO = {
  ar: { nativeName: 'العربية', dir: 'rtl', number: 'ar-EG', date: 'ar-EG' },
  en: { nativeName: 'English', dir: 'ltr', number: 'en-US', date: 'en-GB' },
} as const satisfies Record<string, LocaleInfo>;

export type SupportedLocale = keyof typeof LOCALE_INFO;
export const SUPPORTED_LOCALES = Object.keys(LOCALE_INFO) as [SupportedLocale, ...SupportedLocale[]];
export const DEFAULT_LOCALE: SupportedLocale = 'ar';

export const isSupportedLocale = (l: unknown): l is SupportedLocale => typeof l === 'string' && Object.prototype.hasOwnProperty.call(LOCALE_INFO, l);
/** A value from a cookie, header or setting as a supported language; anything else is the default (Arabic). */
export const asLocale = (l: unknown): SupportedLocale => (isSupportedLocale(l) ? l : DEFAULT_LOCALE);
export const localeDir = (l: SupportedLocale): 'rtl' | 'ltr' => LOCALE_INFO[l].dir;
/** The Intl tag for numbers (default) or dates in this language. */
export const intlTag = (l: string, kind: 'number' | 'date' = 'number'): string => LOCALE_INFO[asLocale(l)][kind];

/**
 * Translations for a language beyond Arabic and English, keyed by the English source text.
 * One flat map: product field/entity/report names, list values, server messages and the web dictionary all look up here.
 */
export type LanguagePack = Readonly<Record<string, string>>;

/** One pack per added language. Arabic and English need none: their text lives next to the code (labelAr / labelEn). */
export const LANGUAGE_PACKS: Partial<Record<SupportedLocale, LanguagePack>> = {};

/** The source texts a pack does not cover yet (the completeness test lists them so nothing ships half translated). */
export function missingFromPack(pack: LanguagePack | undefined, sources: Iterable<string>): string[] {
  const out: string[] = [];
  for (const s of new Set(sources)) if (!pack?.[s]?.trim()) out.push(s);
  return out.sort();
}
