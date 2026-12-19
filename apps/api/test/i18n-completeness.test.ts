import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PRODUCTS } from '../src/products/registry';
import { ERROR_MESSAGES } from '../src/products/labels';
import { validateData, type FieldDef } from '../src/products/framework';

const AR = /[\u0600-\u06FF]/;
type Hit = string;
function walk(entity: string, fields: Record<string, FieldDef>, out: { fields: Hit[]; enums: Hit[] }, where: string) {
  for (const [k, f] of Object.entries(fields)) {
    const at = `${where}.${entity}.${k}`;
    if (!f.labelAr || !AR.test(f.labelAr)) out.fields.push(`${at} (no Arabic label)`);
    if (!f.labelEn || AR.test(f.labelEn)) out.fields.push(`${at} (no English label)`);
    if (f.type === 'enum') for (const v of f.values ?? []) {
      const l = f.valueLabels?.[v];
      if (!l || !AR.test(l[0]) || !l[1]) out.enums.push(`${at}=${v}`);
    }
    if (f.type === 'lines' && f.fields) walk(entity, f.fields, out, `${where}.${k}`);
  }
}

describe('i18n completeness (plan 4.1: the check fails if any translation is missing)', () => {
  it('every field of every entity in all 10 products has an Arabic and an English label', () => {
    const out = { fields: [] as Hit[], enums: [] as Hit[] };
    for (const [slug, p] of Object.entries(PRODUCTS)) for (const e of p.entities) walk(e.key, e.fields, out, slug);
    expect(out.fields).toEqual([]);
  });
  it('every list value (enum) has an Arabic and an English name', () => {
    const out = { fields: [] as Hit[], enums: [] as Hit[] };
    for (const [slug, p] of Object.entries(PRODUCTS)) for (const e of p.entities) walk(e.key, e.fields, out, slug);
    expect(out.enums).toEqual([]);
  });
  it('every entity, KPI and report has Arabic and English names', () => {
    const miss: string[] = [];
    for (const [slug, p] of Object.entries(PRODUCTS)) {
      for (const e of p.entities) if (!AR.test(e.labelAr) || !e.labelEn) miss.push(`${slug}.${e.key}`);
      for (const k of p.kpis) if (!k.hidden && (!AR.test(k.labelAr) || !k.labelEn)) miss.push(`${slug}.kpi.${k.key}`); // hidden KPIs are internal building blocks, never shown
      for (const r of p.reports) if (!AR.test(r.labelAr) || !r.labelEn) miss.push(`${slug}.report.${r.key}`);
    }
    expect(miss).toEqual([]);
  });
  it('title and address are no longer the same Arabic word inside the property form', () => {
    const f = PRODUCTS.realestate.entities.find((e) => e.key === 'property')!.fields;
    expect(f.title.labelAr).not.toBe(f.address.labelAr);
    expect(f.address.labelAr).toBe('العنوان التفصيلي');
    expect(f.title.labelAr).toBe('عنوان الإعلان');
  });
});

describe('validation errors carry stable codes with Arabic and English text', () => {
  const def = { fields: { name: { type: 'string', required: true }, mail: { type: 'email' }, n: { type: 'int', min: 3 }, st: { type: 'enum', values: ['a', 'b'] } } as Record<string, FieldDef> };
  it('returns a code per failing field and every code has both languages', () => {
    const r = validateData(def, { mail: 'x', n: 1, st: 'z' }, { partial: false });
    expect(r.codes).toMatchObject({ name: 'REQUIRED', mail: 'INVALID_EMAIL', n: 'TOO_SMALL', st: 'INVALID_CHOICE' });
    for (const c of Object.values(r.codes)) { expect(ERROR_MESSAGES[c]).toBeTruthy(); expect(AR.test(ERROR_MESSAGES[c][0])).toBe(true); expect(ERROR_MESSAGES[c][1]).toBeTruthy(); }
    expect(r.errors.name).toBe('is required'); // English server text unchanged, so existing clients keep working
  });
  it('every code the framework can emit is in the catalog', () => {
    const src = readFileSync(join(__dirname, '../src/products/framework.ts'), 'utf8');
    const used = new Set([...src.matchAll(/bad\([^)]*?, '([A-Z_]{4,})'\)/g)].map((m) => m[1]).filter((c) => c !== 'INVALID'));
    expect(used.size).toBeGreaterThan(10);
    for (const c of used) expect(ERROR_MESSAGES[c], c).toBeTruthy();
  });
});

import { readdirSync, statSync } from 'node:fs';
import { translateMessage } from '../src/messages-ar';

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? sourceFiles(p) : p.endsWith('.ts') ? [p] : []; });
}
describe('every server message has an Arabic translation', () => {
  const PATS = [/fail\(\s*\d+,\s*'[A-Z_]+',\s*('(?:[^'\\]|\\.)*'|`[^`]*`)/g, /(?:badRequest|conflict|notFound|forbidden)\(\s*('(?:[^'\\]|\\.)*'|`[^`]*`)/g, /new HttpError\(\s*\d+,\s*'[A-Z_]+',\s*('(?:[^'\\]|\\.)*'|`[^`]*`)/g];
  const found = new Map<string, string>();
  for (const f of sourceFiles(join(__dirname, '../src'))) {
    if (f.endsWith('messages-ar.ts')) continue;
    const src = readFileSync(f, 'utf8');
    for (const re of PATS) for (const m of src.matchAll(re)) {
      // a template like `Only ${b} in stock` is tested with a sample value in place of each ${...}
      const en = m[1].slice(1, -1).replace(/\\'/g, "'").replace(/\$\{[^}]*\}/g, '7');
      found.set(en, f);
    }
  }
  it('finds the messages (guards against the regex silently matching nothing)', () => { expect(found.size).toBeGreaterThan(300); });
  it('translateMessage() returns Arabic for each one', () => {
    const missing = [...found.keys()].filter((en) => { const ar = translateMessage(en); return !ar || !AR.test(ar); });
    expect(missing).toEqual([]);
  });
});
describe('the completeness check really detects a gap', () => {
  it('an untranslated message returns undefined', () => { expect(translateMessage('A brand new message nobody translated')).toBeUndefined(); });
  it('a field without labels would be flagged', () => {
    const out = { fields: [] as string[], enums: [] as string[] };
    walk('x', { foo: { type: 'enum', values: ['zzz'] } }, out, 'test');
    expect(out.fields.length).toBe(2); expect(out.enums).toEqual(['test.x.foo=zzz']);
  });
});

import { GROUPS, groupOf } from '../src/products/groups';
describe('sidebar groups (plan 4.3: grouped by workflow)', () => {
  it('every entity of every product belongs to a workflow group', () => {
    const missing: string[] = [];
    for (const [slug, p] of Object.entries(PRODUCTS)) for (const e of p.entities) if (!groupOf(slug, e.key)) missing.push(`${slug}.${e.key}`);
    expect(missing).toEqual([]);
  });
  it('every group has Arabic and English names and an icon', () => {
    for (const g of Object.values(GROUPS)) { expect(AR.test(g.ar)).toBe(true); expect(g.en).toBeTruthy(); expect(g.icon).toBeTruthy(); }
  });
});

import { LANGUAGE_PACKS, SUPPORTED_LOCALES, missingFromPack } from '@codela/shared';
import { MESSAGE_AR } from '../src/messages-ar';
import { dictionaryEnglish } from '../../web/src/lib/i18n';

/** Every English text a person can see: product labels, list values, KPIs and reports, validation and server messages, the web dictionary. */
function englishSources(): string[] {
  const out: string[] = [];
  const fields = (fs: Record<string, FieldDef>) => { for (const f of Object.values(fs)) { if (f.labelEn) out.push(f.labelEn); for (const l of Object.values(f.valueLabels ?? {})) out.push(l[1]); if (f.type === 'lines' && f.fields) fields(f.fields); } };
  for (const p of Object.values(PRODUCTS)) {
    for (const e of p.entities) { out.push(e.labelEn); fields(e.fields); }
    for (const k of p.kpis) if (!k.hidden) out.push(k.labelEn);
    for (const r of p.reports) out.push(r.labelEn);
  }
  for (const [, en] of Object.values(ERROR_MESSAGES)) out.push(en);
  out.push(...Object.keys(MESSAGE_AR), ...dictionaryEnglish());
  return out.filter(Boolean);
}

describe('language packs: a language added beyond Arabic and English ships complete', () => {
  const sources = englishSources();
  it('collects the texts a pack must cover from every product and the web', () => {
    expect(new Set(sources).size).toBeGreaterThan(1000);
  });
  for (const l of SUPPORTED_LOCALES.filter((x) => x !== 'ar' && x !== 'en')) {
    it(`${l}: its pack translates every text`, () => { expect(missingFromPack(LANGUAGE_PACKS[l], sources)).toEqual([]); });
  }
  it('the check names exactly what a pack is missing (proved with a throw-away pack, no language is added)', () => {
    const all = [...new Set(sources)]; const pack = Object.fromEntries(all.slice(1).map((s) => [s, `«${s}»`]));
    expect(missingFromPack(pack, sources)).toEqual([all[0]]);
    expect(missingFromPack({ ...pack, [all[0]]: '  ' }, sources)).toEqual([all[0]]); // a blank translation does not count
    expect(missingFromPack(undefined, ['a', 'b', 'a'])).toEqual(['a', 'b']);
  });
});
