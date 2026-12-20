import { createHash } from 'node:crypto';
import Database from 'better-sqlite3';
import { asc, getTableColumns, getTableName, is, sql, Table } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { getTableConfig, type SQLiteTable } from 'drizzle-orm/sqlite-core';
import * as lite from './schema';
import * as pgs from './schema.pg';
import { createPgDb } from './client.pg';
import type { Db } from './client';
import { withTransaction } from './query';

/*
 * SQLite -> PostgreSQL transfer (CODELA 2.0 stage 3): every row of every table of a SQLite database is copied into an EMPTY,
 * migrated PostgreSQL database, then both sides are read back through the same drizzle tables and compared per table AND per
 * business (tenant): row count and a SHA-256 over every row's values in primary-key order. Nothing is reported as copied unless the
 * two digests are equal. The source is opened read-only and is never changed.
 */

type AnyTable = SQLiteTable;
/** Every table of the schema, parents before children (foreign keys), summaries (rollups) last: a write to records clears them. */
export function transferOrder(): string[] {
  const all = Object.entries(lite).filter(([, t]) => is(t, Table)) as [string, AnyTable][];
  const byName = new Map(all.map(([k, t]) => [getTableName(t), k]));
  const deps = new Map(all.map(([k, t]) => [k, new Set(getTableConfig(t).foreignKeys.map((f) => byName.get(getTableName(f.reference().foreignTable))!).filter((d) => d && d !== k))]));
  const out: string[] = []; const seen = new Set<string>();
  const visit = (k: string, path: string[] = []) => {
    if (seen.has(k)) return; if (path.includes(k)) throw new Error(`foreign-key cycle: ${[...path, k].join(' -> ')}`);
    for (const d of deps.get(k) ?? []) visit(d, [...path, k]);
    seen.add(k); out.push(k);
  };
  for (const [k] of all) visit(k);
  return [...out.filter((k) => k !== 'rollups'), ...(out.includes('rollups') ? ['rollups'] : [])];
}

const tableOf = (set: Record<string, unknown>, key: string) => set[key] as AnyTable;
/** Primary-key order (the whole row when a table has none), as property names: the same names on the SQLite and the PostgreSQL table. */
const pkProps = (key: string) => {
  const t = tableOf(lite, key); const c = getTableConfig(t); const own = c.columns.filter((x) => x.primary);
  const pk = own.length ? own : c.primaryKeys[0]?.columns ?? c.columns;
  return Object.entries(getTableColumns(t)).filter(([, col]) => pk.includes(col)).map(([p]) => p);
};
const orderOf = (t: AnyTable, key: string) => pkProps(key).map((p) => asc((t as unknown as Record<string, never>)[p]));

export interface Digest { tables: Record<string, { rows: number; sha256: string }>; tenants: Record<string, Record<string, { rows: number; sha256: string }>> }
const CHUNK = 5000;
/** Rows of every table read through drizzle (the same JS values on both databases), hashed per table and per tenant in primary-key order. */
export async function databaseDigest(db: Db, set: Record<string, unknown> = lite): Promise<Digest> {
  const out: Digest = { tables: {}, tenants: {} };
  for (const key of transferOrder()) {
    const t = tableOf(set, key); const name = getTableName(t); const props = Object.keys(getTableColumns(tableOf(lite, key))); // one column order for both
    const order = orderOf(t, key);
    const all = createHash('sha256'); let rows = 0; const per = new Map<string, { h: ReturnType<typeof createHash>; n: number }>();
    for (let off = 0; ; off += CHUNK) {
      const page = await (db as unknown as { select: () => { from: (x: unknown) => { orderBy: (...o: unknown[]) => { limit: (n: number) => { offset: (n: number) => Promise<Record<string, unknown>[]> } } } } })
        .select().from(t).orderBy(...order).limit(CHUNK).offset(off);
      for (const r of page) {
        const line = `${JSON.stringify(props.map((p) => r[p] ?? null))}\n`; all.update(line); rows++;
        if ('tenantId' in r && r.tenantId) { const g = per.get(String(r.tenantId)) ?? { h: createHash('sha256'), n: 0 }; g.h.update(line); g.n++; per.set(String(r.tenantId), g); }
      }
      if (page.length < CHUNK) break;
    }
    out.tables[name] = { rows, sha256: all.digest('hex') };
    for (const [tid, g] of per) (out.tenants[tid] ??= {})[name] = { rows: g.n, sha256: g.h.digest('hex') };
  }
  return out;
}

/** The differences between two digests (empty = identical), per table and per tenant. */
export function compareDigests(a: Digest, b: Digest): string[] {
  const out: string[] = [];
  for (const t of new Set([...Object.keys(a.tables), ...Object.keys(b.tables)])) {
    const x = a.tables[t], y = b.tables[t];
    if (x?.rows !== y?.rows || x?.sha256 !== y?.sha256) out.push(`table ${t}: ${x?.rows ?? 0} rows ${x?.sha256.slice(0, 12) ?? '-'} vs ${y?.rows ?? 0} rows ${y?.sha256.slice(0, 12) ?? '-'}`);
  }
  for (const id of new Set([...Object.keys(a.tenants), ...Object.keys(b.tenants)])) {
    for (const t of new Set([...Object.keys(a.tenants[id] ?? {}), ...Object.keys(b.tenants[id] ?? {})])) {
      const x = a.tenants[id]?.[t], y = b.tenants[id]?.[t];
      if (x?.rows !== y?.rows || x?.sha256 !== y?.sha256) out.push(`tenant ${id} ${t}: ${x?.rows ?? 0} vs ${y?.rows ?? 0} rows`);
    }
  }
  return out;
}

export class TransferError extends Error {}
export interface TransferResult { tables: number; rows: number; tenants: number; ms: number; digest: Digest }

/** Copies a SQLite database file into the (empty) PostgreSQL database at `url`, then proves both hold the same rows. */
export async function transferSqliteToPg(sqliteFile: string, url: string, log: (m: string) => void = () => {}): Promise<TransferResult> {
  const t0 = Date.now();
  const src = new Database(sqliteFile, { readonly: true, fileMustExist: true });
  const from = drizzle(src, { schema: lite }) as unknown as Db;
  const to = await createPgDb(url); // migrated to the current schema
  try {
    const order = transferOrder();
    for (const key of order) {
      const [{ n }] = await (to as unknown as { select: (x: unknown) => { from: (t: unknown) => Promise<{ n: number }[]> } }).select({ n: countAll() }).from(tableOf(pgs, key));
      if (Number(n) > 0) throw new TransferError(`the PostgreSQL database is not empty (${getTableName(tableOf(pgs, key))} has ${n} rows): give a new, empty database`);
    }
    await withTransaction(to, async () => {
      for (const key of order) {
        const s = tableOf(lite, key), d = tableOf(pgs, key); const width = getTableConfig(s).columns.length; const per = Math.max(1, Math.floor(30_000 / width));
        let copied = 0;
        for (let off = 0; ; off += per) {
          const page = from.select().from(s as never).orderBy(...orderOf(s, key)).limit(per).offset(off).all() as Record<string, unknown>[];
          if (page.length) await (to as unknown as { insert: (t: unknown) => { values: (v: unknown[]) => Promise<unknown> } }).insert(d).values(page);
          copied += page.length; if (page.length < per) break;
        }
        if (copied) log(`${getTableName(s)}: ${copied} rows`);
      }
    });
    const a = await databaseDigest(from, lite); const b = await databaseDigest(to, pgs);
    const diff = compareDigests(a, b);
    if (diff.length) throw new TransferError(`the copy does not match the source:\n${diff.slice(0, 40).join('\n')}`);
    return { tables: Object.keys(a.tables).length, rows: Object.values(a.tables).reduce((x, y) => x + y.rows, 0), tenants: Object.keys(a.tenants).length, ms: Date.now() - t0, digest: a };
  } finally { src.close(); await (to.$client as unknown as { end: () => Promise<void> }).end(); }
}

const countAll = () => sql<number>`count(*)`;

// CLI:  DATABASE_URL=postgres://… npm run db:to-pg -- <codela.db>
//   copies the SQLite file into the empty PostgreSQL database DATABASE_URL names and prints the per-table / per-business check.
if (process.argv[1] && /transfer\.(ts|js)$/.test(process.argv[1])) {
  const file = process.argv[2]; const url = process.env.DATABASE_URL ?? '';
  if (!file || !/^postgres(ql)?:/.test(url)) { console.error('[db:to-pg] usage: DATABASE_URL=postgres://… npm run db:to-pg -- <sqlite-file>'); process.exit(1); }
  transferSqliteToPg(file, url, (m) => console.log(`[db:to-pg] ${m}`)).then((r) => {
    console.log(`[db:to-pg] OK: ${r.rows} rows in ${r.tables} tables, ${r.tenants} businesses, identical on both databases (row counts and SHA-256 per table and per business), ${r.ms} ms`);
  }, (e) => { console.error(`[db:to-pg] FAILED, nothing to switch to: ${(e as Error).message}`); process.exit(1); });
}
