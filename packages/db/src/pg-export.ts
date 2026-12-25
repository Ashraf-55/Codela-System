/**
 * H-5: the way back. PostgreSQL → a SQLite file with the schema it was copied from, verified identical. That one file is the
 * backup (the existing encrypted backup tools work on it), the rollback to SQLite, and the middle step of a schema upgrade.
 */
import Database from 'better-sqlite3';
import { existsSync, rmSync } from 'node:fs';
import { migrateToPg, tablesOf, verifyCopy, type PgTarget, type Report } from './pg-migrate';

export async function pgToSqlite(pg: PgTarget, file: string): Promise<Report> {
  if (existsSync(file)) throw new Error(`${file} already exists; nothing was written`);
  const meta = await pg.query('select value from codela_meta where key = $1', ['sqlite_schema']);
  const ddl = JSON.parse(String(meta.rows[0]!.value)) as { type: string; name: string; sql: string }[];
  const out = new Database(file);
  await pg.query('begin transaction isolation level repeatable read'); // one snapshot
  try {
    out.pragma('foreign_keys = OFF'); // checked as a whole after the load
    // the search triggers must exist while rows go in (they fill FTS5); other triggers and the indexes come after
    const early = (x: { type: string; name: string }) => x.type === 'table' || x.name.startsWith('search_fts');
    for (const x of ddl.filter(early).sort((a, b) => Number(a.type !== 'table') - Number(b.type !== 'table'))) out.exec(x.sql);
    const migrations = await pg.query('select value from codela_meta where key = $1', ['migrations']);
    const applied = JSON.parse(String(migrations.rows[0]!.value)) as { hash: string; created_at: number }[];
    const mark = out.prepare('insert into __drizzle_migrations (hash, created_at) values (?, ?)'); for (const m of applied) mark.run(m.hash, m.created_at);
    for (const t of tablesOf(out)) {
      const cols = t.cols.map((c) => c.name);
      const select = t.cols.map((c) => (c.kind === 'jsonb' ? `"${c.name}"::text as "${c.name}"` : `"${c.name}"`)).join(', ');
      const rows = (await pg.query(`select rowid, ${select} from "${t.name}" order by rowid`)).rows;
      const put = out.prepare(`insert into "${t.name}" (rowid, ${cols.map((c) => `"${c}"`).join(', ')}) values (?, ${cols.map(() => '?').join(', ')})`);
      out.transaction(() => { for (const r of rows) put.run(Number(r.rowid), ...t.cols.map((c) => { const v = r[c.name]; return v === null ? null : c.kind === 'boolean' ? Number(v) : c.kind === 'bigint' ? Number(v) : v; })); })();
    }
    for (const x of ddl.filter((d) => !early(d))) out.exec(x.sql);
    const broken = out.pragma('foreign_key_check') as unknown[]; if (broken.length) throw new Error(`${broken.length} rows point at a missing row`);
    const report = await verifyCopy(out, pg);
    await pg.query('commit');
    if (!report.ok) throw new Error(`The copy does not match: ${report.tables.filter((t) => !t.match).map((t) => t.name).join(', ')}`);
    out.close(); return report;
  } catch (e) { await pg.query('rollback'); out.close(); rmSync(file, { force: true }); throw e; }
}

/**
 * Upgrade with the API STOPPED: export, let `upgrade` run the ordinary SQLite migrations and seed on the file, copy the result into a
 * new schema, then swap names in one transaction. The previous schema is kept (returned) until you drop it.
 */
export async function upgradePg(pg: PgTarget, workFile: string, upgrade: (file: string) => Database.Database): Promise<{ report: Report; previous: string }> {
  await pgToSqlite(pg, workFile);
  const current = String((await pg.query('select current_schema() as s')).rows[0]!.s);
  const stamp = Date.now(); const next = `codela_new_${stamp}`; const previous = `codela_old_${stamp}`;
  const src = upgrade(workFile);
  try {
    await pg.query(`create schema ${next}`); await pg.query(`set search_path to ${next}`);
    const report = await migrateToPg(src, pg);
    if (!report.ok) throw new Error('The upgraded copy does not match; PostgreSQL is unchanged');
    await pg.query('begin');
    await pg.query(`alter schema "${current}" rename to ${previous}`); await pg.query(`alter schema ${next} rename to "${current}"`);
    await pg.query('commit');
    return { report, previous };
  } finally { await pg.query(`set search_path to "${current}"`); await pg.query(`drop schema if exists ${next} cascade`); src.close(); }
}
