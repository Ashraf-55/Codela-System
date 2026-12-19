import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { LOCALE_INFO, SUPPORTED_CURRENCIES, SUPPORTED_LOCALES, minorDigits } from '@codela/shared';
import { setup, tenantClient, type TC } from './_helpers';

// Per-business currency and the one language registry (T6, days 3–5): every amount follows the business's currency and its
// decimal places, the currency and language lists come from one place, and Arabic/English behaviour stays as it was.

const settings = (g: TC, b: object) => g.agent.patch('/api/v1/tenant/settings').set('x-csrf-token', g.csrf).send(b);
const bin = (g: TC, url: string) => g.agent.get(url).buffer(true).parse((res, cb) => { const c: Buffer[] = []; res.on('data', (d: Buffer) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); });
function sheetXml(buf: Buffer): string {
  let i = 0;
  while (buf.readUInt32LE(i) === 0x04034b50) {
    const method = buf.readUInt16LE(i + 8), size = buf.readUInt32LE(i + 18), nameLen = buf.readUInt16LE(i + 26), extra = buf.readUInt16LE(i + 28);
    const name = buf.subarray(i + 30, i + 30 + nameLen).toString(); const body = buf.subarray(i + 30 + nameLen + extra, i + 30 + nameLen + extra + size);
    if (name === 'xl/worksheets/sheet1.xml') return (method === 8 ? inflateRawSync(body) : body).toString('utf8');
    i += 30 + nameLen + extra + size;
  }
  throw new Error('no sheet');
}

describe('currency per business', () => {
  it('the settings accept exactly the shared list of currencies and languages, and nothing else', async () => {
    const g = await tenantClient(setup().app, 'curlist', 'business');
    for (const c of SUPPORTED_CURRENCIES) expect((await settings(g, { currency: c })).status, c).toBe(200);
    expect((await settings(g, { currency: 'XYZ' })).status).toBe(400);
    expect((await settings(g, { currency: 'EGP' })).status).toBe(200);
    for (const l of SUPPORTED_LOCALES) expect((await settings(g, { locale: l })).status, l).toBe(200);
    expect((await settings(g, { locale: 'fr' })).status).toBe(400); // no language is added without its full translation
    expect((await g.agent.get('/api/v1/tenant/settings')).body.data).toMatchObject({ currency: 'EGP', locale: 'en' });
  });

  it('a new business still starts in Egyptian pounds and Arabic (unchanged default)', async () => {
    const g = await tenantClient(setup().app, 'curdef', 'business');
    expect((await g.agent.get('/api/v1/tenant/settings')).body.data).toMatchObject({ currency: 'EGP', locale: 'ar' });
  });

  it('EGP: the Excel export and the printed invoice show the same numbers as before', async () => {
    const g = await tenantClient(setup().app, 'curegp', 'business');
    const cu = (await g.create('customer', { name: 'Acme' })).body.data;
    await g.create('deal', { customerId: cu.id, title: 'Deal', value: 123456, stage: 'qualified' });
    expect(sheetXml((await bin(g, '/api/v1/tenant/p/deal/export.xlsx?lang=en')).body as Buffer)).toContain('1234.56');
    const inv = (await g.create('invoice', { customerId: cu.id, lines: [{ description: 'Work', qty: 1, unitPrice: 150050 }] })).body.data;
    const page = await g.agent.get(`/api/v1/tenant/business/invoice/${inv.id}?lang=en`);
    expect(page.status).toBe(200); expect(page.text).toContain('1500.50 EGP');
  });

  it('KWD (three decimals): amounts in the export and the printed invoice use fils, not piasters', async () => {
    const g = await tenantClient(setup().app, 'curkwd', 'business');
    expect((await settings(g, { currency: 'KWD' })).status).toBe(200); // allowed: no financial data yet
    const cu = (await g.create('customer', { name: 'Acme' })).body.data;
    await g.create('deal', { customerId: cu.id, title: 'Deal', value: 1125, stage: 'qualified' }); // 1.125 KWD
    const xml = sheetXml((await bin(g, '/api/v1/tenant/p/deal/export.xlsx?lang=en')).body as Buffer);
    expect(xml).toContain('1.125'); expect(xml).not.toContain('11.25');
    const inv = (await g.create('invoice', { customerId: cu.id, lines: [{ description: 'Work', qty: 2, unitPrice: 1125 }] })).body.data;
    const page = await g.agent.get(`/api/v1/tenant/business/invoice/${inv.id}?lang=en`);
    expect(page.text).toContain('2.250 KWD'); expect(page.text).not.toContain('22.50');
    expect((await settings(g, { currency: 'EGP' })).status).toBe(409); // and the lock on changing it once money exists still holds
  });
});

function files(dir: string, ext: RegExp): string[] {
  return readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? files(p, ext) : ext.test(p) ? [p] : []; });
}
const ROOT = join(__dirname, '../../..');
const SRC = [...files(join(ROOT, 'apps/web/src'), /\.tsx?$/), ...files(join(ROOT, 'apps/api/src'), /\.ts$/)];
const hits = (re: RegExp) => SRC.flatMap((f) => readFileSync(f, 'utf8').split('\n').flatMap((l, i) => (re.test(l) ? [`${f.slice(ROOT.length + 1)}:${i + 1}`] : [])));

describe('one source for currencies, amounts and languages (no parallel copies)', () => {
  it('every currency on the list has its own decimal places', () => {
    for (const c of SUPPORTED_CURRENCIES) expect(minorDigits(c), c).toBe(['KWD', 'BHD', 'OMR'].includes(c) ? 3 : 2);
  });
  it('no page turns a typed amount into minor units with a fixed 100, or prints one with a fixed two decimals', () => {
    // a percentage typed by a person becomes basis points with * 100 (taxBp): that one is not money and stays allowed
    const fixed100 = /(\w+)(?:\s*:|\s*=)\s*Math\.round\(Number\([^)]*\)\s*\*\s*100\)/g;
    const money100 = SRC.flatMap((f) => [...readFileSync(f, 'utf8').matchAll(fixed100)].filter((m) => !/Bp$/i.test(m[1])).map((m) => `${f.slice(ROOT.length + 1)}: ${m[0]}`));
    expect(money100).toEqual([]);
    expect(hits(/[^:=\w\s]\s*Math\.round\(Number\([^)]*\)\s*\*\s*100\)/)).toEqual([]); // and none inside an expression either
    const notMoney = /x\.overall \/ 100/; // a review score stored as 100–500 and shown as 1.00–5.00
    expect(hits(/\/ 100\)\.toFixed\(2\)/).filter((h) => { const [f, n] = h.split(':'); return !notMoney.test(readFileSync(join(ROOT, f), 'utf8').split('\n')[Number(n) - 1]); })).toEqual([]);
  });
  it('the currency list and the Intl language tags are not copied outside packages/shared', () => {
    expect(hits(/\['EGP',\s*'SAR'/)).toEqual([]);
    expect(hits(/'ar-EG'|'en-GB'|'en-US'/)).toEqual([]);
    expect(hits(/z\.enum\(\['ar',\s*'en'\]\)/)).toEqual([]);
  });
  it('every language has a direction and its Intl tags; Arabic stays right-to-left and English left-to-right', () => {
    for (const l of SUPPORTED_LOCALES) { const i = LOCALE_INFO[l]; expect(i.nativeName).toBeTruthy(); expect(['rtl', 'ltr']).toContain(i.dir); expect(() => new Intl.NumberFormat(i.number)).not.toThrow(); }
    expect(LOCALE_INFO.ar).toMatchObject({ dir: 'rtl', number: 'ar-EG', date: 'ar-EG' });
    expect(LOCALE_INFO.en).toMatchObject({ dir: 'ltr', number: 'en-US', date: 'en-GB' });
  });
});
