import { and, eq, inArray } from 'drizzle-orm';
import { records, type Db } from '@codela/db';
import { minorToNumber } from '@codela/shared';
import { tenantCurrency, type EntityDef, type ProductDef, type RecordRow } from './framework';
import type { Cell, Sheet } from '../xlsx';

/* Excel export of a list (phase 7 step 6, plan 7.7 "تصدير Excel"): the same rows as the CSV export, made readable for a person —
   column names and list values in the chosen language, money in the currency's main unit (pounds, not piasters), and linked records by name instead of by id. */

/** "Name (CODE)" of linked records, fetched in a few bounded queries. */
export async function titles(db: Db, tenantId: string, p: ProductDef, ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>(); const uniq = [...new Set(ids.filter(Boolean))];
  for (let i = 0; i < uniq.length; i += 500) for (const r of await db.select().from(records).where(and(eq(records.tenantId, tenantId), inArray(records.id, uniq.slice(i, i + 500))))) {
    const def = p.entities.find((e) => e.key === r.entityType); const tf = def?.titleField;
    const name = tf && tf !== '$code' ? String((r.data as Record<string, unknown>)[tf] ?? '') : '';
    out.set(r.id, [name, r.code].filter(Boolean).join(name && r.code ? ' · ' : ''));
  }
  return out;
}

export async function exportSheet(db: Db, tenantId: string, p: ProductDef, def: EntityDef, rows: RecordRow[], ar: boolean): Promise<Sheet> {
  const cur = await tenantCurrency({ db, tenantId });
  const fields = Object.entries(def.fields).filter(([, f]) => f.type !== 'lines'); // the same columns as the CSV export
  const refIds = fields.filter(([, f]) => f.type === 'ref').flatMap(([k]) => rows.map((r) => String(r.data[k] ?? '')));
  const names = await titles(db, tenantId, p, refIds);
  const head: Cell[] = [ar ? 'الكود' : 'Code', ...fields.map(([k, f]) => (ar ? f.labelAr : f.labelEn) ?? k)];
  const cell = (f: EntityDef['fields'][string], v: unknown): Cell => {
    if (v === null || v === undefined || v === '') return null;
    if (f.type === 'money') return minorToNumber(Number(v), cur); // in the business's currency: pounds, riyals, or dinars with three decimals
    if (f.type === 'int') return Number(v);
    if (f.type === 'bool') return v ? (ar ? 'نعم' : 'Yes') : (ar ? 'لا' : 'No');
    if (f.type === 'enum') { const l = f.valueLabels?.[String(v)]; return l ? l[ar ? 0 : 1] : String(v); }
    if (f.type === 'ref') return names.get(String(v)) ?? String(v);
    return typeof v === 'object' ? JSON.stringify(v) : String(v);
  };
  return { name: ar ? def.labelAr : def.labelEn, rtl: ar, rows: [head, ...rows.map((r) => [r.code ?? '', ...fields.map(([k, f]) => cell(f, r.data[k]))])] };
}
