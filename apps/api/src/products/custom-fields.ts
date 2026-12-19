import { Router } from 'express';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { auditLogs, customFields, type CustomFieldOption, type Db, withTransaction, getOne } from '@codela/db';
import { requirePermission } from '../auth';
import { HttpError, notFound } from '../errors';
import type { EntityDef, FieldDef, FieldType, ProductDef } from './framework';

/* Custom fields (CODELA 2.0 phase 4): a business adds its own fields to a record type. The definitions live in custom_fields; the values in
 * the record's existing JSON. The business's product is the shared definition plus its fields, built here and used by productOf(), so forms,
 * lists, filters, sorting, exports, rules and reports all see them through the paths they already use. Nothing else knows they are custom. */

export type CustomFieldRow = typeof customFields.$inferSelect;
export const CUSTOM_TYPES = ['string', 'text', 'int', 'money', 'date', 'bool', 'enum'] as const;
export const MAX_FIELDS_PER_ENTITY = 30;

// ---------- data functions (async: the routes do not change when the data layer moves) ----------
const rowsNow = async (db: Db, tenantId: string) => await db.select().from(customFields).where(eq(customFields.tenantId, tenantId)).orderBy(customFields.createdAt, customFields.key);
export async function listCustomFields(db: Db, tenantId: string): Promise<CustomFieldRow[]> { return await rowsNow(db, tenantId); }
export async function addCustomField(db: Db, tenantId: string, actorId: string, f: { entity: string; labelAr: string; labelEn: string; type: string; options: CustomFieldOption[]; inList: boolean }): Promise<CustomFieldRow> {
  return await withTransaction(db, async (tx) => {
    const mine = await tx.select({ key: customFields.key }).from(customFields).where(and(eq(customFields.tenantId, tenantId), eq(customFields.entity, f.entity)));
    if (mine.length >= MAX_FIELDS_PER_ENTITY) throw new HttpError(409, 'CONFLICT', 'This record type has reached the maximum number of extra fields');
    const n = mine.reduce((m, x) => Math.max(m, Number(x.key.slice(3)) || 0), 0) + 1; // keys are never reused: old values of a hidden field stay its own
    const row = await getOne(tx.insert(customFields).values({ tenantId, ...f, key: `cf_${n}` }).returning());
    await tx.insert(auditLogs).values({ action: 'custom_field.created', tenantId, actorId, entity: f.entity, entityId: row.id, meta: { key: row.key, type: row.type } });
    bump(tenantId); return row;
  });
}
/** Labels, list values (added, renamed - never taken away, records may hold them), "show in list" and hidden. The type never changes. */
export async function updateCustomField(db: Db, tenantId: string, actorId: string, id: string, patch: { labelAr?: string; labelEn?: string; options?: CustomFieldOption[]; inList?: boolean; hidden?: boolean }): Promise<CustomFieldRow | undefined> {
  return await withTransaction(db, async (tx) => {
    const cur = await getOne(tx.select().from(customFields).where(and(eq(customFields.id, id), eq(customFields.tenantId, tenantId)))); if (!cur) return undefined;
    if (patch.options && cur.options.some((o) => !patch.options!.some((x) => x.value === o.value))) throw new HttpError(409, 'CONFLICT', 'A list value in use cannot be removed; rename it instead');
    const row = await getOne(tx.update(customFields).set({ ...patch, updatedAt: new Date().toISOString() }).where(eq(customFields.id, id)).returning());
    await tx.insert(auditLogs).values({ action: patch.hidden === true ? 'custom_field.hidden' : 'custom_field.updated', tenantId, actorId, entity: cur.entity, entityId: id, meta: { key: cur.key } });
    bump(tenantId); return row;
  });
}

// ---------- the business's product ----------
const versions = new Map<string, number>(); const bump = (tenantId: string) => versions.set(tenantId, (versions.get(tenantId) ?? 0) + 1);
const cache = new Map<string, { ver: number; at: number; base: ProductDef; product: ProductDef }>();
const TTL_MS = 10_000; // another server's change is seen within this time
export function fieldDefOf(r: Pick<CustomFieldRow, 'type' | 'labelAr' | 'labelEn' | 'options' | 'inList' | 'hidden'>): FieldDef {
  return { type: r.type as FieldType, labelAr: r.labelAr, labelEn: r.labelEn, custom: true, inList: r.inList, hidden: r.hidden, max: r.type === 'string' ? 200 : undefined,
    ...(r.type === 'enum' ? { values: r.options.map((o) => o.value), valueLabels: Object.fromEntries(r.options.map((o) => [o.value, [o.ar, o.en] as const])) } : {}) };
}
/** The shared product with this business's extra fields added to its record types (same object when it has none). */
const BASE = Symbol('customFieldsBase');
export async function withCustomFields(db: Db, tenantId: string, given: ProductDef): Promise<ProductDef> {
  const p = (given as unknown as Record<symbol, ProductDef | undefined>)[BASE] ?? given; // a product that already has them is extended from its base, not twice
  const ver = versions.get(tenantId) ?? 0; const hit = cache.get(tenantId); const now = Date.now();
  if (hit && hit.ver === ver && hit.base === p && now - hit.at < TTL_MS) return hit.product;
  const rows = await rowsNow(db, tenantId); let product = p;
  if (rows.length) {
    const by = new Map<string, CustomFieldRow[]>(); for (const r of rows) by.set(r.entity, [...(by.get(r.entity) ?? []), r]);
    product = { ...p, entities: p.entities.map((e): EntityDef => {
      const mine = by.get(e.key); if (!mine) return e;
      const extra = Object.fromEntries(mine.map((r) => [r.key, fieldDefOf(r)]));
      const visible = mine.filter((r) => !r.hidden).map((r) => r.key);
      return { ...e, fields: { ...e.fields, ...extra }, filterable: [...(e.filterable ?? []), ...visible], sortable: e.sortable ? [...e.sortable, ...visible] : e.sortable };
    }) };
    (product as unknown as Record<symbol, ProductDef>)[BASE] = p;
  }
  if (cache.size > 5_000) cache.clear();
  cache.set(tenantId, { ver, at: now, base: p, product }); return product;
}

// ---------- routes (Settings -> extra fields) ----------
const label = z.string().trim().min(1).max(80);
const option = z.object({ value: z.string().regex(/^[a-z0-9_]{1,40}$/), ar: label, en: label });
export function customFieldsRouter(db: Db, productOf: (db: Db, tenantId: string) => Promise<ProductDef>) {
  const r = Router(); const guard = requirePermission('tenant.settings');
  r.get('/custom-fields', guard, async (req, res, next) => { try { res.json({ data: await listCustomFields(db, req.auth!.tenantId) }); } catch (e) { next(e); } });
  r.post('/custom-fields', guard, async (req, res, next) => {
    try {
      const b = z.object({ entity: z.string().max(60), labelAr: label, labelEn: label, type: z.enum(CUSTOM_TYPES), options: z.array(option).max(50).default([]), inList: z.boolean().default(false) }).parse(req.body);
      const def = (await productOf(db, req.auth!.tenantId)).entities.find((e) => e.key === b.entity); if (!def) throw new HttpError(400, 'VALIDATION_ERROR', 'Unknown entity');
      if (b.type === 'enum' ? b.options.length < 2 : b.options.length) throw new HttpError(400, 'VALIDATION_ERROR', 'A list field needs at least two values');
      if (new Set(b.options.map((o) => o.value)).size !== b.options.length) throw new HttpError(400, 'VALIDATION_ERROR', 'Each list value must be different');
      res.status(201).json({ data: await addCustomField(db, req.auth!.tenantId, req.auth!.userId, b) });
    } catch (e) { next(e); }
  });
  r.patch('/custom-fields/:id', guard, async (req, res, next) => {
    try {
      const b = z.object({ labelAr: label.optional(), labelEn: label.optional(), options: z.array(option).max(50).optional(), inList: z.boolean().optional(), hidden: z.boolean().optional() }).parse(req.body);
      if (b.options && new Set(b.options.map((o) => o.value)).size !== b.options.length) throw new HttpError(400, 'VALIDATION_ERROR', 'Each list value must be different');
      const row = await updateCustomField(db, req.auth!.tenantId, req.auth!.userId, String(req.params.id), b); if (!row) throw notFound('Field not found');
      res.json({ data: row });
    } catch (e) { next(e); }
  });
  return r;
}
