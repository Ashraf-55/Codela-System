import { isPg, rawGet, rawRun, type Db } from '@codela/db';
import { sql } from 'drizzle-orm';
import { PRODUCTS } from './products/registry';

// Phase 0C (plan 4.4): indexes for the JSON fields that lists, filters, sorting, KPIs and reports actually use.
// All business data lives in one `records` table with a JSON column, so a normal column index is not possible; SQLite's
// "expression index" gives the same result (an index over json_extract(data, '$.field')) without hundreds of generated columns.
// Each index is PARTIAL (WHERE entity_type = '<entity>') so a record is only written into the few indexes of its own entity.
const SAFE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const sqlName = (s: string) => s.replace(/\$/g, '_');

/** (entity, field) pairs that need an index, derived from the product definitions. */
export function wantedIndexes(): { entity: string; field: string }[] {
  const out = new Map<string, { entity: string; field: string }>();
  const add = (entity: string, field: string | undefined, fields: Record<string, { type: string }>) => { if (field && SAFE.test(entity) && SAFE.test(field) && fields[field] && fields[field].type !== 'lines') out.set(`${entity}.${field}`, { entity, field }); };
  for (const p of Object.values(PRODUCTS)) {
    for (const e of p.entities) {
      for (const f of e.filterable ?? []) add(e.key, f, e.fields);
      add(e.key, e.defaultSort?.field, e.fields);
      for (const f of Object.keys(e.public?.filter ?? {})) add(e.key, f, e.fields);
      for (const f of e.public?.filterable ?? []) add(e.key, f, e.fields);
    }
    const fieldsOf = (k: string) => p.entities.find((x) => x.key === k)?.fields ?? {};
    for (const k of p.kpis) { for (const f of Object.keys(k.where ?? {})) add(k.entity, f, fieldsOf(k.entity)); if (k.period) add(k.entity, k.dateField ?? 'date', fieldsOf(k.entity)); }
    for (const r of p.reports) { add(r.entity, r.groupBy, fieldsOf(r.entity)); for (const f of Object.keys(r.where ?? {})) add(r.entity, f, fieldsOf(r.entity)); }
  }
  return [...out.values()];
}

/** Idempotent (CREATE INDEX IF NOT EXISTS). Returns how many indexes exist for the product definitions. */
export async function ensurePerfIndexes(db: Db): Promise<number> {
  const wanted = wantedIndexes();
  if (isPg(db)) { await ensurePgIndexes(db, wanted); return wanted.length + 1; }
  const raw = db.$client;
  raw.exec('create index if not exists pf_records_created on records (tenant_id, entity_type, created_at, id)');
  for (const { entity, field } of wanted) {
    raw.exec(`create index if not exists pf_${sqlName(entity)}_${sqlName(field)} on records (tenant_id, json_extract(data, '$.${field}'), created_at) where entity_type = '${entity}'`);
  }
  return wanted.length + 1;
}

/** PostgreSQL: the same indexes, on the JSONB keys (`data ->> 'field'`). */
async function ensurePgIndexes(db: Db, wanted: { entity: string; field: string }[]) {
  await rawRun(db, sql.raw('create index if not exists pf_records_created on records (tenant_id, entity_type, created_at, id)'));
  for (const { entity, field } of wanted) {
    await rawRun(db, sql.raw(`create index if not exists pf_${sqlName(entity)}_${sqlName(field)} on records (tenant_id, (data ->> '${field}'), created_at) where entity_type = '${entity}'`));
  }
}

/** Cheap health numbers for /health/db (no data, safe to expose to monitoring). */
async function dbHealthPg(db: Db) {
  const n = async (q: string) => Number((await rawGet<{ c: number }>(db, sql.raw(q))).c);
  return { engine: 'postgresql', sizeMiB: Math.round((await n('select pg_database_size(current_database()) as c')) / 1048576),
    indexes: await n("select count(*) as c from pg_indexes where indexname like 'pf\\_%'"), ftsRows: await n('select count(*) as c from search_index') };
}
export async function dbHealth(db: Db) {
  if (isPg(db)) return dbHealthPg(db);
  const raw = db.$client; const pragma = (n: string) => raw.pragma(n, { simple: true });
  const page = Number(pragma('page_size')); const pages = Number(pragma('page_count')); const free = Number(pragma('freelist_count'));
  return { journalMode: String(pragma('journal_mode')), synchronous: Number(pragma('synchronous')), foreignKeys: Number(pragma('foreign_keys')) === 1, cacheSizeKiB: Math.abs(Number(pragma('cache_size'))), mmapMiB: Math.round(Number(pragma('mmap_size')) / 1048576),
    sizeMiB: Math.round((page * pages) / 1048576), freePages: free, indexes: (raw.prepare("select count(*) c from sqlite_master where type='index' and name like 'pf_%'").get() as { c: number }).c,
    ftsRows: (raw.prepare('select count(*) c from search_index').get() as { c: number }).c };
}
