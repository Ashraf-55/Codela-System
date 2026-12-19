import { describe, it, expect } from 'vitest';
import { toMinor, fromMinor, addMoney, applyBasisPoints, formatMoney, minorDigits, parseAmount, minorToNumber, amountStep, SUPPORTED_CURRENCIES, isSupportedCurrency } from '../src/money';
import { asLocale, intlTag, isSupportedLocale, localeDir, missingFromPack } from '../src/locales';

describe('money (integer minor units)', () => {
  it('digits per currency', () => {
    expect(minorDigits('EGP')).toBe(2); expect(minorDigits('KWD')).toBe(3); expect(minorDigits('JPY')).toBe(0);
  });
  it('toMinor avoids float error', () => {
    expect(toMinor('0.1', 'EGP') + toMinor('0.2', 'EGP')).toBe(30);
    expect(toMinor('19.99', 'SAR')).toBe(1999);
    expect(toMinor('1.234', 'KWD')).toBe(1234);
  });
  it('toMinor rejects too many decimals and junk', () => {
    expect(() => toMinor('1.234', 'EGP')).toThrow();
    expect(() => toMinor('abc', 'EGP')).toThrow();
  });
  it('fromMinor', () => { expect(fromMinor(1999, 'SAR')).toBe('19.99'); expect(fromMinor(5, 'KWD')).toBe('0.005'); });
  it('addMoney requires same currency', () => {
    expect(addMoney({ amount: 100, currency: 'EGP' }, { amount: 50, currency: 'EGP' })).toEqual({ amount: 150, currency: 'EGP' });
    expect(() => addMoney({ amount: 1, currency: 'EGP' }, { amount: 1, currency: 'SAR' })).toThrow();
  });
  it('tax in basis points rounds half up, integer only', () => {
    expect(applyBasisPoints(10000, 1400)).toBe(1400); // 14% of 100.00
    expect(applyBasisPoints(1999, 1500)).toBe(300);   // 299.85 -> 300
    expect(Number.isInteger(applyBasisPoints(333, 1400))).toBe(true);
  });
  it('rejects non-integer amounts', () => { expect(() => applyBasisPoints(1.5, 100)).toThrow(); });
  it('formatMoney', () => { expect(formatMoney({ amount: 123456, currency: 'EGP' }, 'en')).toContain('1,234.56'); });
});

describe('amounts typed by a person (per-business currency)', () => {
  it('reads an amount in the currency\'s own minor units', () => {
    expect(parseAmount('12.5', 'EGP')).toBe(1250); expect(parseAmount(12.5, 'SAR')).toBe(1250);
    expect(parseAmount('1.125', 'KWD')).toBe(1125); expect(parseAmount('1.125', 'BHD')).toBe(1125); expect(parseAmount('2', 'OMR')).toBe(2000);
    expect(parseAmount('1.005', 'EGP')).toBe(101); // not 100: floating point does not lose the half piaster
    expect(parseAmount('-3.5', 'EGP')).toBe(-350); expect(parseAmount('-0.0005', 'KWD')).toBe(-1); // half away from zero both ways
  });
  it('keeps Number()\'s leniency so existing checks behave the same', () => {
    expect(parseAmount('', 'EGP')).toBe(0); expect(parseAmount(null, 'EGP')).toBe(0);
    expect(parseAmount('abc', 'EGP')).toBeNaN(); expect(parseAmount(undefined, 'EGP')).toBeNaN(); expect(parseAmount('Infinity', 'EGP')).toBeNaN();
  });
  it('shows minor units in the main unit, and the input step per currency', () => {
    expect(minorToNumber(1250, 'EGP')).toBe(12.5); expect(minorToNumber(1125, 'KWD')).toBe(1.125);
    expect(amountStep('EGP')).toBe('0.01'); expect(amountStep('KWD')).toBe('0.001'); expect(amountStep('JPY')).toBe('1');
  });
  it('the list a business chooses from is the nine supported currencies, each with known decimals', () => {
    expect([...SUPPORTED_CURRENCIES]).toEqual(['EGP', 'SAR', 'AED', 'KWD', 'QAR', 'BHD', 'OMR', 'USD', 'EUR']);
    expect(isSupportedCurrency('KWD')).toBe(true); expect(isSupportedCurrency('XYZ')).toBe(false);
    for (const c of SUPPORTED_CURRENCIES) expect(fromMinor(toMinor(fromMinor(123456, c), c), c)).toBe(fromMinor(123456, c));
  });
});

describe('language registry', () => {
  it('Arabic is the default and right-to-left; English is left-to-right; unknown values fall back to Arabic as before', () => {
    expect(asLocale('en')).toBe('en'); expect(asLocale('ar')).toBe('ar'); expect(asLocale('fr')).toBe('ar'); expect(asLocale(undefined)).toBe('ar');
    expect(isSupportedLocale('toString')).toBe(false); // not fooled by object properties
    expect(localeDir('ar')).toBe('rtl'); expect(localeDir('en')).toBe('ltr');
    expect(intlTag('ar')).toBe('ar-EG'); expect(intlTag('en')).toBe('en-US'); expect(intlTag('en', 'date')).toBe('en-GB'); expect(intlTag('xx')).toBe('ar-EG');
  });
  it('a pack is complete only when every source text has a non-blank translation', () => {
    expect(missingFromPack({ a: 'A', b: ' ' }, ['a', 'b', 'c'])).toEqual(['b', 'c']);
  });
});
