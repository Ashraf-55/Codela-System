import { describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { createDb, seedPlatform } from '@codela/db';
import { migrateToPg, verifyCopy } from '../../../packages/db/src/pg-migrate';
import { createApp } from '../src/app';
import { tenantClient } from './_helpers';

describe('H-5: SQLite → PostgreSQL copy (real PostgreSQL engine, PGlite)', () => {
  it('copies two businesses, matches every table per business, detects tampering, refuses a used database', async () => {
    const db = createDb(':memory:'); seedPlatform(db);
    const app = createApp({ db, secureCookies: false, authRateLimitMax: 1000, publicFormRateLimitMax: 1000, globalRateLimitMax: 1_000_000, rootDomain: 'codela.test' });
    for (const [slug, name] of [['pga', 'عميل أول'], ['pgb', "O'Neil \"two\""]]) {
      const o = await tenantClient(app, slug!, 'business');
      expect((await o.agent.post('/api/v1/tenant/p/customer').set('x-csrf-token', o.csrf).send({ name, phone: '01000000000' })).status).toBe(201);
    }
    const src = (db as unknown as { $client: Parameters<typeof migrateToPg>[0] }).$client;
    const pg = new PGlite();
    const report = await migrateToPg(src, pg);
    expect(report.tables.filter((t) => !t.match)).toEqual([]); expect(report.ok).toBe(true);
    expect(report.tables.find((t) => t.name === 'records')).toMatchObject({ tenantsChecked: 2 });
    expect(report.notMigrated).toContain('table search_fts');
    await expect(migrateToPg(src, pg)).rejects.toThrow('not empty');
    await pg.query(`update records set data = jsonb_set(data, '{phone}', '"0"') where entity_type = 'customer'`);
    const bad = await verifyCopy(src, pg);
    expect(bad.ok).toBe(false); expect(bad.tables.filter((t) => !t.match).map((t) => t.name)).toEqual(['records']);
  }, 60_000);
});
