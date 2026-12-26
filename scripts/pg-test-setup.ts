// TEST_PG_URL=postgres://... : every createDb() in a test becomes a fresh PostgreSQL schema, filled by the real copy tool.
import pg from 'pg';
import { afterAll } from 'vitest';
import type { Db } from '../packages/db/src/client';
import { setDbFactory } from '../packages/db/src/client';
import { createPgDb, PG_POOL } from '../packages/db/src/pg-db';
import { migrateToPg } from '../packages/db/src/pg-migrate';

const url = process.env.TEST_PG_URL!;
// every schema is dropped when its test file ends, or the disk fills up
const used: string[] = [];
afterAll(async () => {
  const c = new pg.Client({ connectionString: url }); await c.connect();
  for (const s of used.splice(0)) await c.query(`drop schema if exists ${s} cascade`);
  await c.end();
}, 120_000);
const byFile = new Map<string, Db>(); // two handles on one file are two handles on one database
setDbFactory((open, file) => {
  const known = byFile.get(file); if (known) return known;
  const template = open(); const name = `t_${process.pid}_${Math.random().toString(36).slice(2, 10)}`;
  used.push(name);
  const pool = new pg.Pool({ ...PG_POOL, connectionString: url, options: `-c search_path=${name}`, max: 4, idleTimeoutMillis: 100, allowExitOnIdle: true });
  let ready: Promise<unknown> | undefined;
  const init = () => (ready ??= (async () => {
    const c = await pool.connect();
    try { await c.query(`create schema ${name}`); await migrateToPg(template.$client, c); } finally { c.release(); }
  })());
  // copy on first use, after the test has seeded the template
  const lazy = { then: (ok: (v: unknown) => void, no: (e: unknown) => void) => init().then(ok, no) } as Promise<unknown>;
  const db = Object.assign(createPgDb(pool, lazy), { $template: template, $client: { close() {} } });
  if (file !== ':memory:') byFile.set(file, db);
  return db;
});
