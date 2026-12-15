// Egypt's 27 governorates: the first level of the shared address (plan 4.2). City and area are free text with suggestions
// taken from what the business has already entered, so every business builds its own list without a hand-maintained gazetteer.
export const GOVERNORATES: readonly (readonly [ar: string, en: string])[] = [
  ['القاهرة', 'Cairo'], ['الجيزة', 'Giza'], ['الإسكندرية', 'Alexandria'], ['القليوبية', 'Qalyubia'], ['الشرقية', 'Sharqia'], ['الدقهلية', 'Dakahlia'], ['البحيرة', 'Beheira'], ['المنوفية', 'Monufia'],
  ['الغربية', 'Gharbia'], ['كفر الشيخ', 'Kafr El Sheikh'], ['دمياط', 'Damietta'], ['بورسعيد', 'Port Said'], ['الإسماعيلية', 'Ismailia'], ['السويس', 'Suez'], ['شمال سيناء', 'North Sinai'], ['جنوب سيناء', 'South Sinai'],
  ['الفيوم', 'Faiyum'], ['بني سويف', 'Beni Suef'], ['المنيا', 'Minya'], ['أسيوط', 'Asyut'], ['سوهاج', 'Sohag'], ['قنا', 'Qena'], ['الأقصر', 'Luxor'], ['أسوان', 'Aswan'], ['البحر الأحمر', 'Red Sea'],
  ['الوادي الجديد', 'New Valley'], ['مطروح', 'Matrouh'],
];
/** One line for lists, exports and the old free-text field: street, landmark, area, city, governorate (Arabic order, comma separated). */
export function formatAddress(a: { governorate?: string | null; city?: string | null; area?: string | null; street?: string | null; landmark?: string | null }): string {
  return [a.street, a.landmark && `بالقرب من ${a.landmark}`, a.area, a.city, a.governorate].filter((x) => !!x && String(x).trim()).join('، ');
}

/** The governorates as list values (a stable key each, e.g. "kafr_el_sheikh") with their Arabic and English names, for fields that choose one. */
export const GOV_KEY = (en: string) => en.toLowerCase().replace(/[^a-z]+/g, '_');
export const GOV_VALUES: string[] = GOVERNORATES.map(([, en]) => GOV_KEY(en));
export const GOV_LABELS: Record<string, readonly [string, string]> = Object.fromEntries(GOVERNORATES.map(([ar, en]) => [GOV_KEY(en), [ar, en] as const]));
