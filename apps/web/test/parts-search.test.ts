import { describe, expect, it } from 'vitest';
import { namedLike, searchParts, type CatalogPart } from '../src/lib/offline-counter';

const part = (sku: string, name: string, o: Partial<CatalogPart> = {}): CatalogPart => ({ id: sku, sku, name, oemNumber: null, price: 100, wholesalePrice: null, stock: 1, codes: [], ...o });
const parts = [part('OF-100', 'فلتر زيت', { oemNumber: '90915-YZZD1' }), part('BP-200', 'تيل فرامل أمامي', { codes: ['6221234567890'] }), part('BP-300', 'تيل فرامل خلفي'), part('BT-1', 'بطارية Bosch')];
const skus = (q: string) => searchParts(parts, q).map((p) => p.sku).sort();

describe('finding a part at the point of sale', () => {
  it('lists every part when nothing is typed', () => expect(skus('  ')).toHaveLength(4));
  it('finds by part of the name, words in any order', () => { expect(skus('تيل')).toEqual(['BP-200', 'BP-300']); expect(skus('امامي تيل')).toEqual(['BP-200']); expect(skus('bosch')).toEqual(['BT-1']); });
  it('ignores how hamza, ya and ta marbuta are typed', () => { expect(skus('أمامى')).toEqual(['BP-200']); expect(skus('بطاريه')).toEqual(['BT-1']); });
  it('finds by SKU, OEM number and barcode', () => { expect(skus('of-1')).toEqual(['OF-100']); expect(skus('yzzd1')).toEqual(['OF-100']); expect(skus('622123')).toEqual(['BP-200']); });
  it('tells a name from half a code', () => { expect(namedLike(parts[1], 'امامي')).toBe(true); expect(namedLike(parts[1], '622123')).toBe(false); expect(namedLike(parts[1], 'BP-2')).toBe(false); });
  it('finds nothing for an unknown name', () => expect(skus('مرايا')).toEqual([]));
});
