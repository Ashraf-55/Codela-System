import { pgOf } from '@codela/db';
import { isUniqueViolation } from '@codela/db';
import { and, count, eq, sql, type SQL } from 'drizzle-orm';
import { auditLogs, records, type Db, getOne, rawGet, withTransaction, rawRun, rawAll } from '@codela/db';
import { HttpError } from '../errors';
import { ERROR_MESSAGES } from './labels';
import { assertNotDuplicate, syncParty, unlinkParty } from '../parties';
import { bumpTenant, tenantVersion } from '../cache';
import { heavyQuery } from '../heavy';
import { assertWithinLimit } from '../entitlements';
import { ftsQuery, indexEntity, normalize, removeFromIndex } from '../search';
import { emitRecordEvent } from '../connect/events';
import { runAutomations, resumeRun, type Decision, type Writes } from '../automation/engine';
import { validateData, type EntityDef, type FieldDef, type HookCtx, type ProductDef, type RecordRow } from './framework';

// Field and entity names come from the product definitions (never from the request) and are checked once more here, then written into the SQL
// as literals: SQLite can only use an expression index (plan 4.4) when the JSON path is a constant, not a bound parameter.
const SAFE_NAME = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const jf = (field: string) => { if (!SAFE_NAME.test(field)) throw new HttpError(400, 'BAD_REQUEST', `Cannot sort by ${field}`); return sql.raw(`json_extract(data, '$.${field}')`); };
const entityIs = (key: string) => { if (!SAFE_NAME.test(key)) throw new Error(`bad entity key ${key}`); return sql`${records.entityType} = ${sql.raw(`'${key}'`)}`; };
const esc = (t: string) => t.replace(/[\\%_]/g, (c) => `\\${c}`);
const toRow = (r: typeof records.$inferSelect): RecordRow => ({ id: r.id, tenantId: r.tenantId, entityType: r.entityType, code: r.code, data: r.data, createdAt: r.createdAt, updatedAt: r.updatedAt });
export const publicRow = (r: RecordRow) => ({ id: r.id, entityType: r.entityType, code: r.code, data: r.data, createdAt: r.createdAt, updatedAt: r.updatedAt });

export interface Ctx { db: Db; tenantId: string; userId: string | null; product: ProductDef }
const defOf = (product: ProductDef, key: string) => product.entities.find((e) => e.key === key);

export async function getRecord(db: Db, tenantId: string, id: string): Promise<RecordRow | undefined> {
  const r = await getOne(db.select().from(records).where(and(eq(records.id, id), eq(records.tenantId, tenantId))));
  return r && toRow(r);
}
export async function countRecords(db: Db, tenantId: string): Promise<number> {
  return (await getOne(db.select({ c: count() }).from(records).where(eq(records.tenantId, tenantId))))!.c;
}
async function nextCode(db: Db, tenantId: string, entity: string, prefix: string): Promise<string> {
  const row = await rawGet(db, sql`insert into counters (tenant_id, key, value) values (${tenantId}, ${entity}, 1)
    on conflict (tenant_id, key) do update set value = counters.value + 1 returning value`) as { value: number };
  return `${prefix}${String(row.value).padStart(4, '0')}`;
}
const eqValue = (f: FieldDef | undefined, v: unknown) => (f?.type === 'bool' ? (v === true || v === 'true' ? 1 : 0) : f?.type === 'int' || f?.type === 'money' ? Number(v) : v);

/** ctx.find() has no LIMIT by design (hooks need every match), so it fails loudly instead of silently loading a huge set into memory (plan 4.4). */
export const FIND_MAX_ROWS = 20_000;
async function findWhere(db: Db, tenantId: string, entity: string, where: Record<string, unknown> = {}): Promise<RecordRow[]> {
  const conds: SQL[] = [eq(records.tenantId, tenantId), entityIs(entity)];
  for (const [k, v] of Object.entries(where)) conds.push(sql`${jf(k)} = ${typeof v === 'boolean' ? (v ? 1 : 0) : v}`);
  const found = db.select().from(records).where(and(...conds));
  // SQLite returns these in insertion order in practice; PostgreSQL promises no order unless asked
  const rows = await (pgOf(db) ? found.orderBy(sql`rowid`) : found).limit(FIND_MAX_ROWS + 1);
  if (rows.length > FIND_MAX_ROWS) throw new HttpError(500, 'RESULT_TOO_LARGE', `find(${entity}) matched more than ${FIND_MAX_ROWS} records; this operation needs a bounded query`);
  return rows.map(toRow);
}

export function makeHookCtx(c: Ctx, db: Db): HookCtx { return hookCtx(c, db); }
/** The one record-event point: every create, update and delete, inside the change's own transaction. Webhooks (Codela Connect) and the
 *  business's automation rules both hear it here; neither has an event source of its own. */
const WRITES: Writes = { create: async (c, def, input) => await createRecord(c, def, input), update: async (c, def, id, input) => await updateRecord(c, def, id, input) };
export async function resumeAutomation(c: Ctx, db: Db, runId: string, decision: Decision): Promise<void> {
  await withTransaction(db, async (tx) => await resumeRun(hookCtx(c, tx as unknown as Db), WRITES, c.product, runId, decision));
}
/** Returns whether a rule acted (the record may have changed since). */
async function recordEvent(c: Ctx, db: Db, def: EntityDef, action: 'created' | 'updated' | 'deleted', rec: RecordRow, previous?: RecordRow): Promise<boolean> {
  await emitRecordEvent(db, c.tenantId, def, action, rec, previous);
  return action !== 'deleted' && await runAutomations(hookCtx(c, db), WRITES, c.product, def, action === 'created' ? { action: 'create', record: rec } : { action: 'update', record: rec, previous });
}
function hookCtx(c: Ctx, db: Db): HookCtx {
  const self: HookCtx = {
    db, tenantId: c.tenantId, userId: c.userId ?? '', now: new Date(),
    get: async (id) => await getRecord(db, c.tenantId, id),
    find: async (entity, where) => await findWhere(db, c.tenantId, entity, where),
    create: async (entity, data) => { const def = defOf(c.product, entity)!; const r = await insertRow(c, db, def, data); return await recordEvent(c, db, def, 'created', r) ? await getRecord(db, c.tenantId, r.id) ?? r : r; },
    createFull: async (entity, input) => await createRecord({ ...c, db }, defOf(c.product, entity)!, input, { system: true }),
    byCode: async (entity, code) => { const r = await getOne(db.select().from(records).where(and(eq(records.tenantId, c.tenantId), eq(records.entityType, entity), eq(records.code, code)))); return r && toRow(r); },
    patch: async (id, data) => {
      const cur = (await getRecord(db, c.tenantId, id))!; const def = defOf(c.product, cur.entityType)!;
      const merged = { ...cur.data, ...data };
      await db.update(records).set({ data: merged, updatedAt: new Date().toISOString() }).where(and(eq(records.id, id), eq(records.tenantId, c.tenantId))); bumpTenant(c.tenantId);
      const next = (await getRecord(db, c.tenantId, id))!; await reindex(db, c.tenantId, def, next); return await recordEvent(c, db, def, 'updated', next, cur) ? await getRecord(db, c.tenantId, id) ?? next : next; // a status a hook moves (an invoice paid by its payment) is an event too
    },
    remove: async (id) => { await db.delete(records).where(and(eq(records.id, id), eq(records.tenantId, c.tenantId))); },
    fail: (status, code, message, field) => { const fs = field === undefined ? [] : typeof field === 'string' ? [field] : [...field]; const e = new HttpError(status, code, message, fs.length ? Object.fromEntries(fs.map((f) => [f, [message]])) : undefined); if (fs.length) { e.fieldCodes = Object.fromEntries(fs.map((f) => [f, code])); e.fieldMessages = Object.fromEntries(fs.map((f) => [f, { ar: '', en: message }])); /* the Arabic is filled in where errors are sent (app.ts), as for the error's own message */ } throw e; },
  };
  return self;
}

async function reindex(db: Db, tenantId: string, def: EntityDef, r: RecordRow) {
  const val = (f: string) => (f === '$code' ? r.code : r.data[f]);
  const str = (v: unknown) => (v === null || v === undefined ? null : String(v));
  await indexEntity(db, tenantId, { entityType: def.key, entityId: r.id, title: str(val(def.titleField)) ?? r.code ?? r.id,
    subtitle: def.subtitleField ? str(val(def.subtitleField)) : r.code,
    terms: [r.code, r.id, ...(def.searchFields ?? []).map((f) => str(r.data[f]))], permissionKey: `${def.module}.read` });
}

async function checkRefs(db: Db, tenantId: string, def: EntityDef, data: Record<string, unknown>) {
  for (const [name, f] of Object.entries(def.fields)) {
    if (f.type === 'lines' && Array.isArray(data[name])) {
      for (const row of data[name] as Record<string, unknown>[]) for (const [sk, sf] of Object.entries(f.fields ?? {})) {
        if (sf.type !== 'ref' || typeof row[sk] !== 'string') continue;
        const t = await getRecord(db, tenantId, row[sk] as string);
        if (!t || t.entityType !== sf.entity) throw new HttpError(400, 'REFERENCE_NOT_FOUND', `${name}.${sk} does not reference an existing ${sf.entity}`);
      }
      continue;
    }
    if (f.type !== 'ref' || typeof data[name] !== 'string') continue;
    const target = await getRecord(db, tenantId, data[name] as string);
    if (!target || target.entityType !== f.entity) throw new HttpError(400, 'REFERENCE_NOT_FOUND', `${name} does not reference an existing ${f.entity}`);
  }
}
const uniqueKeyOf = (def: EntityDef, data: Record<string, unknown>) => {
  const parts = Object.entries(def.fields).filter(([, f]) => f.unique).map(([k]) => String(data[k] ?? '').toLowerCase().trim());
  return parts.length && parts.some((x) => x !== '') ? parts.join('|') : null; // an optional unique field left empty (e.g. a sale with no idempotency key) must not collide with every other empty one
};
const validationError = (errors: Record<string, string>, codes: Record<string, string> = {}) => {
  const e = new HttpError(400, 'VALIDATION_ERROR', 'Invalid input', Object.fromEntries(Object.entries(errors).map(([k, v]) => [k, [v]])));
  // stable codes + Arabic/English text per field so the UI shows the current language (plan 4.1)
  e.fieldCodes = codes; e.fieldMessages = Object.fromEntries(Object.entries(codes).map(([k, c]) => [k, { ar: ERROR_MESSAGES[c]?.[0] ?? 'قيمة غير صالحة', en: ERROR_MESSAGES[c]?.[1] ?? errors[k] }]));
  return e;
};
const clean = (d: Record<string, unknown>) => Object.fromEntries(Object.entries(d).filter(([, v]) => v !== null && v !== undefined));

async function insertRow(c: Ctx, db: Db, def: EntityDef, data: Record<string, unknown>): Promise<RecordRow> {
  const row = await getOne(db.insert(records).values({ tenantId: c.tenantId, entityType: def.key, data, createdBy: c.userId,
    code: def.autoCode ? await nextCode(db, c.tenantId, def.key, def.autoCode) : null, uniqueKey: uniqueKeyOf(def, data) }).returning());
  const r = toRow(row); await reindex(db, c.tenantId, def, r); bumpTenant(c.tenantId); return r;
}

export async function createRecord(c: Ctx, def: EntityDef, input: unknown, opts: { system?: boolean; dupCheck?: boolean } = {}): Promise<RecordRow> {
  if (def.noCreate && !opts.system) throw new HttpError(405, 'METHOD_NOT_ALLOWED', `${def.labelEn} records are created automatically`);
  if (def.key === 'branch') await assertWithinLimit(c.db, c.tenantId, 'maxBranches'); // the plan's branch limit holds for new branches; existing ones are kept (audit H-2)
  const { data, errors, codes } = validateData(def, input, { partial: false });
  if (Object.keys(errors).length) throw validationError(errors, codes);
  try {
    return await withTransaction(c.db, async (tx) => {
      const db = tx as unknown as Db;
      await checkRefs(db, c.tenantId, def, data);
      const ctx = hookCtx(c, db);
      const finalData = clean(await def.beforeSave?.(ctx, { action: 'create', data }) ?? data);
      if (opts.dupCheck) await assertNotDuplicate(db, c.tenantId, def.key, finalData);
      const rec = await insertRow(c, db, def, finalData);
      await def.afterSave?.(ctx, { action: 'create', record: rec });
      await syncParty(db, c.tenantId, def.key, rec);
      await db.insert(auditLogs).values({ action: 'record.created', tenantId: c.tenantId, actorId: c.userId, entity: def.key, entityId: rec.id });
      const created = def.afterSave ? (await getRecord(db, c.tenantId, rec.id))! : rec; // webhooks and automation rules, same transaction; a hook or a rule may have changed the record
      return await recordEvent(c, db, def, 'created', created) ? (await getRecord(db, c.tenantId, rec.id))! : created;
    });
  } catch (e) { throw isUniqueViolation(e) ? new HttpError(409, 'CONFLICT', `${def.labelEn} already exists`) : e; }
}

export async function updateRecord(c: Ctx, def: EntityDef, id: string, input: unknown): Promise<RecordRow> {
  if (def.noUpdate) throw new HttpError(405, 'METHOD_NOT_ALLOWED', `${def.labelEn} records cannot be edited`);
  const { data, errors, codes } = validateData(def, input, { partial: true });
  if (Object.keys(errors).length) throw validationError(errors, codes);
  if (!Object.keys(data).length) throw new HttpError(400, 'VALIDATION_ERROR', 'No editable fields provided');
  try {
    return await withTransaction(c.db, async (tx) => {
      const db = tx as unknown as Db;
      const existing = await getRecord(db, c.tenantId, id);
      if (!existing || existing.entityType !== def.key) throw new HttpError(404, 'NOT_FOUND', `${def.labelEn} not found`);
      if (def.immutableWhen && def.immutableWhen.values.includes(String(existing.data[def.immutableWhen.field])))
        throw new HttpError(409, 'IMMUTABLE', `This ${def.labelEn.toLowerCase()} is ${existing.data[def.immutableWhen.field]} and can no longer be changed`);
      await checkRefs(db, c.tenantId, def, data);
      const merged = clean({ ...existing.data, ...data, ...Object.fromEntries(Object.entries(data).filter(([, v]) => v === null)) });
      const ctx = hookCtx(c, db);
      const finalData = clean(await def.beforeSave?.(ctx, { action: 'update', data: merged, existing }) ?? merged);
      // a status may only move along the entity's flow (the same map its detail page offers as buttons). The entity's own hook speaks first (its message is more
      // precise); this catches any move it did not check. Hooks moving a status themselves (ctx.patch) are not limited.
      if (def.flow && finalData.status !== existing.data.status && !def.flow[String(existing.data.status)]?.includes(String(finalData.status)))
        throw new HttpError(409, 'INVALID_TRANSITION', `Cannot change ${def.labelEn.toLowerCase()} from ${existing.data.status} to ${finalData.status}`);
      await db.update(records).set({ data: finalData, uniqueKey: uniqueKeyOf(def, finalData), updatedAt: new Date().toISOString() })
        .where(and(eq(records.id, id), eq(records.tenantId, c.tenantId))); bumpTenant(c.tenantId);
      const rec = (await getRecord(db, c.tenantId, id))!; await reindex(db, c.tenantId, def, rec);
      await def.afterSave?.(ctx, { action: 'update', record: rec, previous: existing });
      await syncParty(db, c.tenantId, def.key, rec);
      await db.insert(auditLogs).values({ action: 'record.updated', tenantId: c.tenantId, actorId: c.userId, entity: def.key, entityId: id });
      const updated = def.afterSave ? (await getRecord(db, c.tenantId, id))! : rec;
      return await recordEvent(c, db, def, 'updated', updated, existing) ? (await getRecord(db, c.tenantId, id))! : updated;
    });
  } catch (e) { throw isUniqueViolation(e) ? new HttpError(409, 'CONFLICT', `${def.labelEn} already exists`) : e; }
}

export async function deleteRecord(c: Ctx, def: EntityDef, id: string): Promise<void> {
  if (def.noDelete) throw new HttpError(405, 'METHOD_NOT_ALLOWED', `${def.labelEn} records cannot be deleted`);
  await withTransaction(c.db, async (tx) => {
    const db = tx as unknown as Db;
    const existing = await getRecord(db, c.tenantId, id);
    if (!existing || existing.entityType !== def.key) throw new HttpError(404, 'NOT_FOUND', `${def.labelEn} not found`);
    if (def.immutableWhen && def.immutableWhen.values.includes(String(existing.data[def.immutableWhen.field]))) throw new HttpError(409, 'IMMUTABLE', `This ${def.labelEn.toLowerCase()} can no longer be deleted`);
    for (const other of c.product.entities) for (const [name, f] of Object.entries(other.fields)) {
      if (f.type === 'lines') {
        for (const [sk, sf] of Object.entries(f.fields ?? {})) {
          if (sf.type !== 'ref' || sf.entity !== def.key) continue;
          const n = (await rawGet(db, sql`select count(*) as c from ${records} where ${records.tenantId} = ${c.tenantId} and ${records.entityType} = ${other.key}
            and exists (select 1 from json_each(json_extract(${records.data}, ${'$.' + name})) where json_extract(value, ${'$.' + sk}) = ${id})`) as { c: number }).c;
          if (n > 0) throw new HttpError(409, 'IN_USE', `Cannot delete: referenced by ${n} ${other.labelEn} record(s)`);
        }
        continue;
      }
      if (f.type !== 'ref' || f.entity !== def.key) continue;
      const n = (await getOne(db.select({ c: count() }).from(records).where(and(eq(records.tenantId, c.tenantId), eq(records.entityType, other.key), sql`${jf(name)} = ${id}`))))!.c;
      if (n > 0) throw new HttpError(409, 'IN_USE', `Cannot delete: referenced by ${n} ${other.labelEn} record(s)`);
    }
    await def.beforeDelete?.(hookCtx(c, db), existing);
    await db.delete(records).where(and(eq(records.id, id), eq(records.tenantId, c.tenantId))); bumpTenant(c.tenantId);
    await unlinkParty(db, c.tenantId, def.key, id);
    await removeFromIndex(db, c.tenantId, def.key, id);
    await db.insert(auditLogs).values({ action: 'record.deleted', tenantId: c.tenantId, actorId: c.userId, entity: def.key, entityId: id });
    await recordEvent(c, db, def, 'deleted', existing);
  });
}

export const LIST_COUNT_CAP = 10_000;
export interface ListQuery { forced?: Record<string, unknown>; allowedFilters?: string[]; q?: string; page: number; pageSize: number; sort?: string; dir?: 'asc' | 'desc'; params: Record<string, string>; cursor?: string }
const encCursor = (v: unknown, id: string) => Buffer.from(JSON.stringify([v ?? null, id])).toString('base64url');
const decCursor = (c: string): [unknown, string] => { try { const [v, id] = JSON.parse(Buffer.from(c, 'base64url').toString('utf8')); if (typeof id !== 'string') throw 0; return [v, id]; } catch { throw new HttpError(400, 'BAD_REQUEST', 'Invalid page cursor'); } };

const FEW_HITS = 2000;
export async function listRecords(db: Db, tenantId: string, def: EntityDef, q: ListQuery) {
  const conds: SQL[] = [eq(records.tenantId, tenantId), entityIs(def.key)];
  for (const [k, v] of Object.entries(q.forced ?? {})) conds.push(Array.isArray(v) ? (v.length ? sql`${jf(k)} in (${sql.join(v.map((x) => sql`${eqValue(def.fields[k], x)}`), sql`, `)})` : sql`0 = 1`) : sql`${jf(k)} = ${eqValue(def.fields[k], v)}`); // a list means "one of" (an empty list matches nothing)
  for (const f of (q.allowedFilters ?? def.filterable ?? [])) {
    const fd = def.fields[f];
    if (q.params[f] !== undefined) conds.push(sql`${jf(f)} = ${eqValue(fd, q.params[f])}`);
    if (q.params[`${f}_from`] !== undefined) conds.push(sql`${jf(f)} >= ${eqValue(fd, q.params[`${f}_from`])}`);
    if (q.params[`${f}_to`] !== undefined) conds.push(sql`${jf(f)} <= ${eqValue(fd, q.params[`${f}_to`])}`);
  }
  const tokens = normalize(q.q ?? '').split(' ').filter(Boolean);
  const long = tokens.filter((t) => [...t].length >= 3);
  // 3+ character words use the FTS5 trigram index over the search index (plan 4.4); 1-2 character words keep the old LIKE on the entity's search fields
  if (long.length) {
    const hits = sql`select s.entity_id from search_fts f join search_index s on s.rowid = f.rowid where search_fts match ${ftsQuery(long)} and s.tenant_id = ${tenantId} and s.entity_type = ${def.key}`;
    conds.push(sql`${records.id} in (${hits})`);
    // a specific search (a name, a phone number) has few hits: start from them by primary key instead of walking every record of the entity in sort order
    // and testing each one (measured on 100k records: 12 ms -> 1 ms per query). The unary + keeps SQLite off the (tenant, entity, …) indexes. Broad words keep the walk.
    if ((await rawGet(db, sql`select count(*) as c from (${hits} limit ${FEW_HITS + 1})`) as { c: number }).c <= FEW_HITS) { conds[0] = sql`+${records.tenantId} = ${tenantId}`; conds[1] = sql`+${entityIs(def.key)}`; }
  }
  for (const tok of tokens.filter((t) => [...t].length < 3)) {
    const pat = `%${esc(tok)}%`;
    const parts = [sql`lower(coalesce(${records.code}, '')) like ${pat} escape '\\'`, ...(def.searchFields ?? []).map((f) => sql`lower(coalesce(${jf(f)}, '')) like ${pat} escape '\\'`)];
    conds.push(sql`(${sql.join(parts, sql` or `)})`);
  }
  const sortField = q.sort ?? def.defaultSort?.field ?? 'createdAt'; const dir = q.dir ?? def.defaultSort?.dir ?? 'desc';
  const col = sortField === 'createdAt' ? records.createdAt : sortField === 'updatedAt' ? records.updatedAt : sortField === 'code' ? records.code : null;
  if (!col && !(sortField in def.fields && def.fields[sortField].type !== 'lines')) throw new HttpError(400, 'BAD_REQUEST', `Cannot sort by ${sortField}`);
  const sortExpr = col ? sql`${col}` : jf(sortField);
  const order = dir === 'asc' ? sql`${sortExpr} asc` : sql`${sortExpr} desc`;
  // bounded count: counting 100k rows on every page view is the slowest part of a list, so stop at LIST_COUNT_CAP (the UI shows "10,000+")
  const where = and(...conds);
  const counted = (await rawGet(db, sql`select count(*) as c from (select 1 from ${records} where ${where} limit ${LIST_COUNT_CAP + 1})`) as { c: number }).c;
  const capped = counted > LIST_COUNT_CAP; const total = capped ? LIST_COUNT_CAP : counted;
  // keyset ("seek") paging when the sort value can never be empty; otherwise page numbers with a bounded offset
  const seekable = !!col && sortField !== 'code' || (!col && def.fields[sortField]?.required === true);
  let pageWhere = where; let offset = (q.page - 1) * q.pageSize;
  if (q.cursor && seekable) {
    const [v, id] = decCursor(q.cursor); const cmp = dir === 'asc' ? sql`>` : sql`<`;
    pageWhere = and(where, sql`(${sortExpr}, ${records.id}) ${cmp} (${v}, ${id})`); offset = 0;
  } else if (offset > 5_000) throw new HttpError(400, 'BAD_REQUEST', 'Page is too deep; narrow the search or use the next-page link');
  const tie = dir === 'asc' ? sql`${records.id} asc` : sql`${records.id} desc`;
  const rows = await db.select().from(records).where(pageWhere).orderBy(order, tie).limit(q.pageSize + 1).offset(offset);
  const hasMore = rows.length > q.pageSize; const pageRows = rows.slice(0, q.pageSize).map(toRow);
  const last = rows[q.pageSize - 1];
  const nextCursor = hasMore && seekable && last ? encCursor(col ? (last as Record<string, unknown>)[sortField === 'updatedAt' ? 'updatedAt' : 'createdAt'] : (last.data as Record<string, unknown>)[sortField], last.id) : null;
  return { rows: pageRows, total, capped, hasMore, nextCursor };
}

/** Summaries are stored in `rollups` and deleted by database triggers whenever a record of that entity changes (migration 0021), so a hit is always current. */
async function rollup<T>(db: Db, tenantId: string, entity: string, key: string, compute: () => Promise<T>): Promise<T> {
  const hit = await rawGet(db, sql`select value from rollups where tenant_id = ${tenantId} and entity_type = ${entity} and key = ${key}`) as { value: string } | undefined;
  if (hit) return JSON.parse(hit.value) as T;
  const v = await compute();
  await rawRun(db, sql`insert into rollups (tenant_id, entity_type, key, value) values (${tenantId}, ${entity}, ${key}, ${JSON.stringify(v)}) on conflict (tenant_id, entity_type, key) do update set value = excluded.value, computed_at = excluded.computed_at`);
  return v;
}
function kpiSql(tenantId: string, k: import('./framework').KpiDef, prefix: string): SQL {
  const conds: SQL[] = [eq(records.tenantId, tenantId), entityIs(k.entity)];
  for (const [f, v] of Object.entries(k.where ?? {})) {
    if (Array.isArray(v)) conds.push(sql`${jf(f)} in (${sql.join(v.map((x) => sql`${x}`), sql`, `)})`);
    else conds.push(sql`${jf(f)} = ${typeof v === 'boolean' ? (v ? 1 : 0) : v}`);
  }
  if (k.period) conds.push(sql`${jf(k.dateField ?? 'date')} like ${prefix + '%'}`);
  const expr = k.agg === 'count' ? sql`count(*)` : k.agg === 'avg' ? sql`coalesce(round(avg(${jf(k.field!)})), 0)` : k.agg === 'distinct' ? sql`count(distinct ${jf(k.field!)})` : k.minusField ? sql`coalesce(sum(${jf(k.field!)} - coalesce(${jf(k.minusField)}, 0)), 0)` : sql`coalesce(sum(${jf(k.field!)}), 0)`;
  return sql`select ${expr} as v from ${records} where ${and(...conds)}`;
}
const kpiPrefix = (k: import('./framework').KpiDef, now: Date) => { const iso = now.toISOString(); return k.period ? (k.period === 'today' ? iso.slice(0, 10) : iso.slice(0, 7)) : ''; };
export async function kpiValue(db: Db, tenantId: string, k: import('./framework').KpiDef, now = new Date()): Promise<number> {
  const prefix = kpiPrefix(k, now);
  return await rollup(db, tenantId, k.entity, `kpi:${k.key}:${prefix}`, async () => (await rawGet(db, kpiSql(tenantId, k, prefix)) as { v: number }).v);
}
/** Same value, but a cache miss is computed in a worker thread so the server keeps answering other requests meanwhile. */
export function kpiValueAsync(db: Db, tenantId: string, k: import('./framework').KpiDef, now = new Date()): Promise<number> {
  const prefix = kpiPrefix(k, now);
  return rollupAsync(db, tenantId, k.entity, `kpi:${k.key}:${prefix}`, async () => (await heavyQuery<{ v: number }>(db, kpiSql(tenantId, k, prefix), 'get')).v);
}
function reportSql(tenantId: string, r: import('./framework').ReportDef): SQL {
  const expr = r.agg === 'count' ? sql`count(*)` : sql`coalesce(sum(${jf(r.field!)}), 0)`;
  const extra = Object.entries(r.where ?? {}).map(([f, v]) => (Array.isArray(v) ? sql` and ${jf(f)} in (${sql.join(v.map((x) => sql`${x}`), sql`, `)})` : sql` and ${jf(f)} = ${typeof v === 'boolean' ? (v ? 1 : 0) : v}`)); // a list matches any of its values
  return sql`select ${jf(r.groupBy)} as k, ${expr} as v from ${records} where ${records.tenantId} = ${tenantId} and ${entityIs(r.entity)}${sql.join(extra, sql``)} group by k order by v desc, k`;
}
const reportRows = (rows: { k: unknown; v: number }[]) => rows.map((x) => ({ key: x.k === null ? 'unspecified' : String(x.k), value: x.v }));
export async function reportGroups(db: Db, tenantId: string, r: import('./framework').ReportDef) {
  return await rollup(db, tenantId, r.entity, `report:${r.key}`, async () => reportRows(await rawAll(db, reportSql(tenantId, r)) as { k: unknown; v: number }[]));
}
export function reportGroupsAsync(db: Db, tenantId: string, r: import('./framework').ReportDef) {
  return rollupAsync(db, tenantId, r.entity, `report:${r.key}`, async () => reportRows(await heavyQuery<{ k: unknown; v: number }[]>(db, reportSql(tenantId, r), 'all')));
}
async function rollupAsync<T>(db: Db, tenantId: string, entity: string, key: string, compute: () => Promise<T>): Promise<T> {
  const hit = await rawGet(db, sql`select value from rollups where tenant_id = ${tenantId} and entity_type = ${entity} and key = ${key}`) as { value: string } | undefined;
  if (hit) return JSON.parse(hit.value) as T;
  const before = tenantVersion(tenantId); const v = await compute();
  // a write that landed while the worker was computing makes this answer stale: return it, but do not store it
  if (tenantVersion(tenantId) === before) await rawRun(db, sql`insert into rollups (tenant_id, entity_type, key, value) values (${tenantId}, ${entity}, ${key}, ${JSON.stringify(v)}) on conflict (tenant_id, entity_type, key) do update set value = excluded.value, computed_at = excluded.computed_at`);
  return v;
}

/** Every record of a list, read page by page with the keyset cursor (no deep OFFSET), up to `max` rows. For exports and other full walks. */
export async function eachRecord(db: Db, tenantId: string, def: EntityDef, base: { q?: string; params?: Record<string, string>; forced?: Record<string, unknown> }, max: number): Promise<RecordRow[]> {
  const out: RecordRow[] = []; let cursor: string | undefined;
  while (out.length < max) {
    const r = await listRecords(db, tenantId, def, { ...base, params: base.params ?? {}, page: 1, pageSize: Math.min(100, max - out.length), sort: 'createdAt', dir: 'asc', cursor });
    out.push(...r.rows); if (!r.nextCursor) break; cursor = r.nextCursor;
  }
  return out;
}
/** Stock per product and warehouse straight from the ledger, summed by the database instead of loading every movement into memory. */
export async function stockBalances(db: Db, tenantId: string, plus: string[]) {
  const inList = sql.join(plus.map((p) => sql`${p}`), sql`, `);
  return await rawAll(db, sql`select ${jf('productId')} as productId, ${jf('warehouseId')} as warehouseId,
    coalesce(sum(case when ${jf('type')} in (${inList}) then ${jf('qty')} else -${jf('qty')} end), 0) as qty
    from ${records} where ${records.tenantId} = ${tenantId} and ${entityIs('stockMovement')} group by 1, 2`) as { productId: string; warehouseId: string; qty: number }[];
}
export async function publicCatalog(db: Db, tenantId: string, def: EntityDef, params: Record<string, string>, page: number, pageSize: number) {
  const pub = def.public!; const sort = params.sort && pub.fields.includes(params.sort) ? params.sort : pub.fields.includes(def.titleField) ? def.titleField : 'createdAt';
  const { rows, total } = await listRecords(db, tenantId, def, { q: params.q, page, pageSize, sort, dir: params.dir === 'desc' ? 'desc' : 'asc',
    forced: pub.filter, allowedFilters: pub.filterable ?? [], params });
  return { rows: rows.map((r) => ({ id: r.id, ...Object.fromEntries(pub.fields.filter((f) => r.data[f] !== undefined).map((f) => [f, r.data[f]])) })), total };
}

/* ---- Clinic summaries (phase 1). Raw JSON SQL stays in this file: routes call these through RecordsRepo (plan 4.4). ---- */
type Raw = { id: string; data: string; createdAt: string };
const parse = (x: Raw) => ({ id: x.id, createdAt: x.createdAt, data: JSON.parse(x.data) as Record<string, unknown> });
export async function paymentsForInvoices(db: Db, tenantId: string, invoiceIds: string[]) {
  if (!invoiceIds.length) return [];
  return (await rawAll(db, sql`select id, code, data, created_at as createdAt from records where tenant_id = ${tenantId} and entity_type = 'payment' and json_extract(data, '$.invoiceId') in (${sql.join(invoiceIds.map((i) => sql`${i}`), sql`, `)}) order by created_at desc limit 200`) as (Raw & { code: string | null })[])
    .map((x) => ({ ...parse(x), code: x.code }));
}
export async function toothHistory(db: Db, tenantId: string, patientId: string) {
  return (await rawAll(db, sql`select id, data, created_at as createdAt from records where tenant_id = ${tenantId} and entity_type = 'toothRecord' and json_extract(data, '$.patientId') = ${patientId} order by created_at asc, id asc limit 1000`) as Raw[]).map(parse);
}
export async function appointmentCounts(db: Db, tenantId: string, from: string, to: string) {
  return await rawAll(db, sql`select json_extract(data, '$.doctorId') as doctorId, json_extract(data, '$.status') as status, count(*) as n from records where tenant_id = ${tenantId} and entity_type = 'appointment' and json_extract(data, '$.date') between ${from} and ${to} group by 1, 2`) as { doctorId: string; status: string; n: number }[];
}
export async function newRecordsBetween(db: Db, tenantId: string, entity: string, from: string, dayAfterTo: string): Promise<number> {
  if (!SAFE_NAME.test(entity)) throw new Error(`bad entity key ${entity}`);
  return (await rawGet(db, sql`select count(*) as n from records where tenant_id = ${tenantId} and entity_type = ${entity} and created_at >= ${from} and created_at < ${dayAfterTo}`) as { n: number }).n;
}
/** A day's appointments of one tenant (the reminder sweep): the date is read here, where the records table's JSON is read (P0-9). */
export async function appointmentsOn(db: Db, tenantId: string, date: string) {
  return await db.select().from(records).where(and(eq(records.tenantId, tenantId), eq(records.entityType, 'appointment'), sql`json_extract(${records.data}, '$.date') = ${date}`));
}
/** Cash taken by a restaurant since a moment (a cashier shift's opening): paid, cash orders with paidAt at or after `since`. One SQL sum, so the shift closes in the same time after years of orders (P0-1). */
export async function cashOrdersTotalSince(db: Db, tenantId: string, since: string): Promise<number> {
  return (await rawGet(db, sql`select coalesce(sum(json_extract(data, '$.total')), 0) as n from records where tenant_id = ${tenantId} and entity_type = 'order' and json_extract(data, '$.paymentStatus') = 'paid' and json_extract(data, '$.paymentMethod') = 'cash' and json_extract(data, '$.paidAt') >= ${since}`) as { n: number }).n;
}
export async function paymentsTotalBetween(db: Db, tenantId: string, from: string, dayAfterTo: string): Promise<number> {
  return (await rawGet(db, sql`select coalesce(sum(json_extract(data, '$.amount')), 0) as n from records where tenant_id = ${tenantId} and entity_type = 'payment' and json_extract(data, '$.paidAt') >= ${from} and json_extract(data, '$.paidAt') < ${dayAfterTo}`) as { n: number }).n;
}
/** Sum of a money field per value of another field, for one entity between two dates (a month's collections by method, expenses by category, deals by broker). Bounded by the date range and the (tenant, type) index. */
export async function sumByBetween(db: Db, tenantId: string, q: { entity: string; sum: string; by: string; dateField: string; from: string; dayAfterTo: string; where?: Record<string, string> }): Promise<{ key: string | null; total: number; count: number }[]> {
  const conds = Object.entries(q.where ?? {}).map(([k, v]) => sql` and json_extract(data, ${'$.' + k}) = ${v}`);
  return await rawAll(db, sql`select json_extract(data, ${'$.' + q.by}) as key, coalesce(sum(json_extract(data, ${'$.' + q.sum})), 0) as total, count(*) as count from records where tenant_id = ${tenantId} and entity_type = ${q.entity}
    and json_extract(data, ${'$.' + q.dateField}) >= ${q.from} and json_extract(data, ${'$.' + q.dateField}) < ${q.dayAfterTo}${sql.join(conds, sql``)} group by 1 limit 500`) as { key: string | null; total: number; count: number }[];
}
/** Estate: active unit holds whose time is up, across all agencies (the hold sweeper), at most 500 a run. */
export async function expiredHolds(db: Db, nowIso: string): Promise<{ t: string; p: string }[]> {
  return await rawAll(db, sql`select tenant_id as t, json_extract(data, '$.propertyId') as p from records where entity_type = 'unitHold' and json_extract(data, '$.status') = 'active' and json_extract(data, '$.expiresAt') <= ${nowIso} limit 500`) as { t: string; p: string }[];
}
/** Salon segment members in one query (P0-5): each customer with completed visits, spend and last visit, filtered in SQL, so a segment works whatever the size of the customer base.
 *  Bounds are dates already worked out by the caller; `membership` is matched against memberships active on `today`. */
export async function segmentMembers(db: Db, tenantId: string, f: { today: string; lastVisitFrom?: string; lastVisitBefore?: string; minVisits?: number; minSpend?: number; membership?: 'members' | 'non_members' }) {
  const member = sql`exists (select 1 from records m where m.tenant_id = ${tenantId} and m.entity_type = 'membership' and json_extract(m.data, '$.status') = 'active' and json_extract(m.data, '$.endDate') >= ${f.today} and json_extract(m.data, '$.customerId') = c.id)`;
  const conds = [
    f.lastVisitFrom !== undefined ? sql` and v.lastDate >= ${f.lastVisitFrom}` : sql``,
    f.lastVisitBefore !== undefined ? sql` and (v.lastDate is null or v.lastDate < ${f.lastVisitBefore})` : sql``,
    f.minVisits ? sql` and coalesce(v.visits, 0) >= ${f.minVisits}` : sql``,
    f.minSpend ? sql` and coalesce(v.spend, 0) >= ${f.minSpend}` : sql``,
    f.membership === 'members' ? sql` and ${member}` : f.membership === 'non_members' ? sql` and not ${member}` : sql``,
  ];
  const rows = await rawAll(db, sql`with v as (select json_extract(data, '$.customerId') as customerId, count(*) as visits, coalesce(sum(json_extract(data, '$.price')), 0) as spend, max(json_extract(data, '$.date')) as lastDate
      from records where tenant_id = ${tenantId} and entity_type = 'appointment' and json_extract(data, '$.status') = 'completed' group by 1)
    select c.id, c.code, json_extract(c.data, '$.name') as name, json_extract(c.data, '$.phone') as phone, json_extract(c.data, '$.email') as email, json_extract(c.data, '$.acceptsMarketing') as am,
      coalesce(v.visits, 0) as visits, coalesce(v.spend, 0) as spend, v.lastDate as lastVisit
    from records c left join v on v.customerId = c.id where c.tenant_id = ${tenantId} and c.entity_type = 'customer'${sql.join(conds, sql``)}`) as { id: string; code: string | null; name: unknown; phone: string | null; email: string | null; am: number | null; visits: number; spend: number; lastVisit: string | null }[];
  // Number(): PostgreSQL reads a JSON value back as text
  return rows.map((r) => ({ id: r.id, code: r.code, name: String(r.name), phone: r.phone ?? undefined, email: r.email ?? undefined, acceptsMarketing: r.am === null ? undefined : Number(r.am) === 1, visits: r.visits, spend: r.spend, lastVisit: r.lastVisit }));
}
/** Stock per product and branch from the stock ledger (in/adjust_up add, everything else takes away); rows without a branch are the main store. */
export async function stockByBranch(db: Db, tenantId: string, productId?: string): Promise<{ productId: string; branchId: string | null; qty: number }[]> {
  return await rawAll(db, sql`select json_extract(data, '$.productId') as productId, json_extract(data, '$.branchId') as branchId,
    sum(case when json_extract(data, '$.type') in ('in', 'adjust_up') then json_extract(data, '$.qty') else -json_extract(data, '$.qty') end) as qty
    from records where tenant_id = ${tenantId} and entity_type = 'stockMovement'${productId ? sql` and json_extract(data, '$.productId') = ${productId}` : sql``} group by 1, 2 limit 5000`) as { productId: string; branchId: string | null; qty: number }[];
}
export async function unpaidInvoices(db: Db, tenantId: string): Promise<{ count: number; amount: number }> {
  return await rawGet(db, sql`select count(*) as count, coalesce(sum(json_extract(data, '$.total') - coalesce(json_extract(data, '$.paidAmount'), 0)), 0) as amount from records where tenant_id = ${tenantId} and entity_type = 'invoice' and json_extract(data, '$.status') in ('issued', 'partially_paid')`) as { count: number; amount: number };
}
/** Whether a tenant has at least one record of a type: one indexed probe, whatever the history (P0-5). */
export async function hasRecord(db: Db, tenantId: string, entity: string): Promise<boolean> {
  if (!SAFE_NAME.test(entity)) throw new Error(`bad entity key ${entity}`);
  return !!await rawGet(db, sql`select 1 from records where tenant_id = ${tenantId} and entity_type = ${entity} limit 1`);
}
/** Business: an issued or partly paid invoice other than `exceptId` exists (history that keeps the books from starting half-way). */
export async function openInvoiceExists(db: Db, tenantId: string, exceptId?: string): Promise<boolean> {
  return !!await rawGet(db, sql`select 1 from records where tenant_id = ${tenantId} and entity_type = 'invoice' and json_extract(data, '$.status') in ('issued', 'partially_paid')${exceptId ? sql` and id <> ${exceptId}` : sql``} limit 1`);
}
/** Business opening balances from the simple ledger, summed in SQL: cash = income - expenses, stock at cost (negative stock counts as none). */
export async function simpleLedgerTotals(db: Db, tenantId: string): Promise<{ cash: number; stock: number }> {
  const cash = (await rawGet(db, sql`select coalesce(sum(case when json_extract(data, '$.type') = 'income' then json_extract(data, '$.amount') else -json_extract(data, '$.amount') end), 0) as n from records where tenant_id = ${tenantId} and entity_type = 'ledgerEntry'`) as { n: number }).n;
  const stock = (await rawGet(db, sql`select coalesce(sum(max(0, coalesce(json_extract(data, '$.stock'), 0)) * coalesce(json_extract(data, '$.cost'), 0)), 0) as n from records where tenant_id = ${tenantId} and entity_type = 'product'`) as { n: number }).n;
  return { cash, stock };
}
/** Patients whose last completed visit is before `cutoff` and who have no upcoming active appointment (newest first, at most 50). */
export async function patientsWithoutFollowUp(db: Db, tenantId: string, cutoff: string, today: string) {
  return await rawAll(db, sql`select pid, lastDate from (select json_extract(data, '$.patientId') as pid, max(json_extract(data, '$.date')) as lastDate from records where tenant_id = ${tenantId} and entity_type = 'appointment' and json_extract(data, '$.status') = 'completed' group by 1)
    where lastDate < ${cutoff} and pid not in (select json_extract(data, '$.patientId') from records where tenant_id = ${tenantId} and entity_type = 'appointment' and json_extract(data, '$.date') >= ${today} and json_extract(data, '$.status') in ('scheduled', 'confirmed', 'arrived', 'in_progress'))
    order by lastDate desc limit 50`) as { pid: string; lastDate: string }[];
}

/** Open (pending / part-paid) instalments: overdue (due before a date) or due inside a window. Oldest first, at most 200. */
export async function installmentsOpen(db: Db, tenantId: string, q: { before?: string; from?: string; to?: string }) {
  const range = q.before ? sql`json_extract(data, '$.dueDate') < ${q.before}` : sql`json_extract(data, '$.dueDate') between ${q.from ?? ''} and ${q.to ?? ''}`;
  return (await rawAll(db, sql`select id, code, data, created_at as createdAt from records where tenant_id = ${tenantId} and entity_type = 'installment' and json_extract(data, '$.status') in ('pending', 'partial') and ${range} order by json_extract(data, '$.dueDate') asc limit 200`) as (Raw & { code: string | null })[])
    .map((x) => ({ ...parse(x), code: x.code }));
}
/** Business alerts (hourly job): open tasks past their due date, and live projects ending between `today` and `soon`. Bounded by `limit` each. */
/** Fleet incident job: shipments past their expected date with no delay incident yet, and open incidents past their deadline (bounded). */
export async function fleetIncidentRows(db: Db, tenantId: string, today: string, nowIso: string, limit: number) {
  const rows = async (type: string, cond: ReturnType<typeof sql>) => await db.select().from(records).where(and(eq(records.tenantId, tenantId), eq(records.entityType, type), cond)).limit(limit);
  return {
    late: await rows('shipment', sql`${jf('expectedDate')} < ${today} and ${jf('status')} not in ('delivered', 'returned', 'cancelled') and not exists (select 1 from records i where i.tenant_id = ${tenantId} and i.entity_type = 'incident' and json_extract(i.data, '$.shipmentId') = records.id and json_extract(i.data, '$.type') = 'delay')`),
    overdue: await rows('incident', sql`${jf('status')} in ('open', 'in_progress') and coalesce(${jf('escalated')}, 0) = 0 and ${jf('dueAt')} < ${nowIso}`),
  };
}
/** Unpaid store orders whose stock hold ran out, unless the customer already sent a payment that waits for review. */
export async function expiredHoldRows(db: Db, tenantId: string, nowIso: string, limit: number) {
  return await db.select().from(records).where(and(eq(records.tenantId, tenantId), eq(records.entityType, 'order'), sql`${jf('status')} = 'awaiting_payment' and ${jf('stockState')} = 'reserved' and ${jf('reservedUntil')} < ${nowIso}
    and not exists (select 1 from records r where r.tenant_id = ${tenantId} and r.entity_type = 'paymentRequest' and json_extract(r.data, '$.targetId') = records.id and json_extract(r.data, '$.status') = 'pending')`)).limit(limit);
}
export async function businessAlertRows(db: Db, tenantId: string, today: string, soon: string, limit: number) {
  const rows = async (type: string, cond: ReturnType<typeof sql>) => await db.select().from(records).where(and(eq(records.tenantId, tenantId), eq(records.entityType, type), cond)).limit(limit);
  return { late: await rows('task', sql`${jf('status')} != 'done' and ${jf('dueDate')} < ${today}`),
    ending: await rows('project', sql`${jf('status')} in ('planning', 'active') and ${jf('endDate')} between ${today} and ${soon}`) };
}
/** Restaurant: ingredient movements in [from, dayAfterTo) grouped by ingredient, source and type (theoretical vs actual usage). */
export async function ingredientUsage(db: Db, tenantId: string, from: string, dayAfterTo: string, branchId?: string): Promise<{ ingredientId: string; source: string; type: string; qty: number; cost: number }[]> {
  return await rawAll(db, sql`select json_extract(data, '$.ingredientId') as ingredientId, json_extract(data, '$.source') as source, json_extract(data, '$.type') as type, sum(json_extract(data, '$.qty')) as qty, coalesce(sum(json_extract(data, '$.cost')), 0) as cost
    from records where tenant_id = ${tenantId} and entity_type = 'ingredientMovement' and json_extract(data, '$.at') >= ${from} and json_extract(data, '$.at') < ${dayAfterTo}${branchId ? sql` and json_extract(data, '$.branchId') = ${branchId}` : sql``}
    group by 1, 2, 3 limit 20000`) as { ingredientId: string; source: string; type: string; qty: number; cost: number }[];
}
