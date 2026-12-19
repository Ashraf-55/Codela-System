export type Currency = string;
export interface Money { amount: number; currency: Currency }

/** The currencies a business can choose in its settings. The one list for the API's check and the settings page.
 *  Adding one is a business decision (and its decimal places go in DIGITS below); amounts are never converted between currencies. */
export const SUPPORTED_CURRENCIES = ['EGP', 'SAR', 'AED', 'KWD', 'QAR', 'BHD', 'OMR', 'USD', 'EUR'] as const;
export type SupportedCurrency = (typeof SUPPORTED_CURRENCIES)[number];
export const isSupportedCurrency = (c: string): c is SupportedCurrency => (SUPPORTED_CURRENCIES as readonly string[]).includes(c);

const DIGITS: Record<string, number> = { EGP: 2, SAR: 2, AED: 2, USD: 2, EUR: 2, QAR: 2, KWD: 3, BHD: 3, OMR: 3, JPY: 0 };

export function minorDigits(currency: Currency): number {
  return DIGITS[currency.toUpperCase()] ?? 2;
}

/** Parse a decimal string into integer minor units without floating point. */
export function toMinor(value: string, currency: Currency): number {
  const d = minorDigits(currency);
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value.trim());
  if (!m) throw new Error(`Invalid money value: ${value}`);
  const frac = m[3] ?? '';
  if (frac.length > d) throw new Error(`Too many decimals for ${currency}: ${value}`);
  const n = Number(m[2] + frac.padEnd(d, '0'));
  if (!Number.isSafeInteger(n)) throw new Error('Amount too large');
  return m[1] ? -n : n;
}

export function fromMinor(amount: number, currency: Currency): string {
  assertInt(amount);
  const d = minorDigits(currency);
  const neg = amount < 0;
  const s = String(Math.abs(amount)).padStart(d + 1, '0');
  const out = d === 0 ? s : `${s.slice(0, -d)}.${s.slice(-d)}`;
  return neg ? `-${out}` : out;
}

/** An amount a person typed ("12", "12.5", 12.5) in integer minor units of the business's currency, rounded half away from zero.
 *  Same leniency as Number(): '' is 0 and anything that is not a number is NaN, so callers keep their own checks. */
export function parseAmount(value: string | number | null | undefined, currency: Currency): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return NaN;
  const scaled = Number((Math.abs(n) * 10 ** minorDigits(currency)).toPrecision(15)); // 1.005 * 100 is 100.49999…: read it as 100.5
  return Math.sign(n) * Math.round(scaled);
}

/** Minor units as a plain number in the currency's main unit (12.5 for 1250 piasters, 1.25 for 1250 fils): spreadsheet cells, input defaults. */
export function minorToNumber(minor: number, currency: Currency): number {
  return Number(minor) / 10 ** minorDigits(currency);
}

/** The smallest step of an amount input for the currency ("0.01", "0.001", "1"). */
export function amountStep(currency: Currency): string {
  const d = minorDigits(currency);
  return d === 0 ? '1' : `0.${'0'.repeat(d - 1)}1`;
}

export function addMoney(a: Money, b: Money): Money {
  if (a.currency !== b.currency) throw new Error('Currency mismatch');
  assertInt(a.amount); assertInt(b.amount);
  return { amount: a.amount + b.amount, currency: a.currency };
}

/** Percentage in basis points (1400 = 14%), rounded half up, integer math only. */
export function applyBasisPoints(amount: number, bp: number): number {
  assertInt(amount); assertInt(bp);
  const sign = amount < 0 ? -1 : 1;
  return sign * Math.floor((Math.abs(amount) * bp + 5000) / 10000);
}

export function formatMoney(m: Money, locale: string): string {
  const d = minorDigits(m.currency);
  const [whole, frac] = fromMinor(m.amount, m.currency).split('.');
  const grouped = new Intl.NumberFormat(locale).format(BigInt(whole));
  return `${grouped}${frac ? '.' + frac : ''} ${m.currency}`.replace(/\s+/, d >= 0 ? ' ' : ' ');
}

function assertInt(n: number) {
  if (!Number.isInteger(n)) throw new Error(`Money amount must be an integer minor unit: ${n}`);
}
