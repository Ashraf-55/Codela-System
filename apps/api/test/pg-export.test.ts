import { describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { PGlite } from '@electric-sql/pglite';
import { createDb, seedPlatform } from '@codela/db';
import { migrateToPg, verifyCopy } from '../../../packages/db/src/pg-migrate';
import { pgToSqlite, upgradePg } from '../../../packages/db/src/pg-export';
import { createApp } from '../src/app';
import { ensurePerfIndexes } from '../src/perf';
import { tenantClient } from './_helpers';

type Raw = Database.Database;
const tmp = () => path.join(mkdtempSync(path.join(tmpdir(), 'codela-pg-')), 'x.db');
async function source() {
  const file = tmp(); const db = createDb(file); seedPlatform(db); ensurePerfIndexes(db);
  const app = createApp({ db, secureCookies: false, authRateLimitMax: 1000, publicFormRateLimitMax: 1000, globalRateLimitMax: 1_000_000, rootDomain: 'codela.test' });
  const o = await tenantClient(app, 'pgx', 'business');
  await o.agent.post('/api/v1/tenant/p/customer').set('x-csrf-token', o.csrf).send({ name: 'نسمة', phone: '01000000000' });
  return (db as unknown as { $client: Raw }).$client;
}

// these build their own SQLite source, so they run in the ordinary (SQLite) suite against PGlite
describe.skipIf(!!process.env.TEST_PG_URL)('H-5: PostgreSQL backup, rollback and upgrade', () => {
  it('exports a SQLite file that matches, keeps search working, and restores into an empty PostgreSQL', async () => {
    const src = await source(); const pg = new PGlite(); await migrateToPg(src, pg);
    const file = tmp(); expect((await pgToSqlite(pg, file)).ok).toBe(true);
    const back = createDb(file) as unknown as { $client: Raw };
    expect(back.$client.prepare('select count(*) c from search_fts').get()).toEqual(src.prepare('select count(*) c from search_fts').get());
    const again = new PGlite(); expect((await migrateToPg(back.$client, again)).ok).toBe(true);
    expect((await verifyCopy(src, again)).ok).toBe(true);
    await expect(pgToSqlite(pg, file)).rejects.toThrow('already exists');
  }, 120_000);

  it('upgrades a database one migration behind with the ordinary SQLite migration, keeping the old schema', async () => {
    const src = await source();
    // the state before 0041_ai_agents
    src.exec('alter table ai_settings drop column disabled_agents; delete from __drizzle_migrations where created_at = (select max(created_at) from __drizzle_migrations)');
    const pg = new PGlite(); await migrateToPg(src, pg);
    const column = async () => (await pg.query("select 1 from information_schema.columns where table_schema = current_schema() and table_name = 'ai_settings' and column_name = 'disabled_agents'")).rows.length;
    expect(await column()).toBe(0);
    const { previous } = await upgradePg(pg, tmp(), (f) => { const db = createDb(f); seedPlatform(db); ensurePerfIndexes(db); return (db as unknown as { $client: Raw }).$client; });
    expect(await column()).toBe(1);
    expect((await pg.query("select count(*)::int as n from records where entity_type = 'customer'")).rows[0]).toEqual({ n: 1 });
    expect((await pg.query(`select count(*)::int as n from ${previous}.records where entity_type = 'customer'`)).rows[0]).toEqual({ n: 1 });
  }, 120_000);
});
