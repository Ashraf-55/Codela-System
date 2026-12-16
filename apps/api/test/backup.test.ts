import { describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import request from 'supertest';
import { createDb, seedPlatform, tenants } from '@codela/db';
import { createApp } from '../src/app';
import { backupDatabase, restoreDatabase } from '../src/backup';

describe('backup', () => {
  it('writes a consistent, integrity-checked copy and keeps only the newest N', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'codela-bk-')); const file = path.join(dir, 'live.db'); const db = createDb(file); seedPlatform(db);
    db.insert(tenants).values({ slug: 'bk', name: 'Backup Co', productSlug: 'medical', status: 'active' }).run();
    const out = path.join(dir, 'backups');
    for (let i = 0; i < 4; i++) await backupDatabase(file, out, 2, new Date(Date.UTC(2030, 0, 1, 0, 0, i)));
    expect(readdirSync(out).sort()).toEqual(['codela-20300101-000002.db', 'codela-20300101-000003.db']);
    const copy = new Database(path.join(out, 'codela-20300101-000003.db'), { readonly: true });
    expect((copy.prepare("select name from tenants where slug = 'bk'").get() as { name: string }).name).toBe('Backup Co'); copy.close();
  });
  // P1-7 (S7): a backup is only worth something if it restores. Real data through the API, a backup, a restore to a new file,
  // then every table has the same rows and the restored database serves the same business.
  it('backup then restore to a new file gives back every table with the same row counts, and the app works on it', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'codela-rs-')); const file = path.join(dir, 'live.db'); const db = createDb(file); seedPlatform(db);
    const app = createApp({ db, secureCookies: false, authRateLimitMax: 1000 }); const agent = request.agent(app);
    const reg = await agent.post('/api/v1/auth/register-business').send({ businessName: 'Restore Co', slug: 'restoreco', productSlug: 'business', name: 'Owner', email: 'o@restoreco.test', password: 'Str0ng-Pass!1' });
    expect(reg.status).toBe(201); const csrf = reg.body.data.csrfToken as string;
    for (let i = 0; i < 25; i++) expect((await agent.post('/api/v1/tenant/p/customer').set('x-csrf-token', csrf).send({ name: `Customer ${i}`, phone: `0100000${String(i).padStart(4, '0')}` })).status).toBe(201);
    const tables = (d: Database.Database) => (d.prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '%_fts%' order by name").all() as { name: string }[]).map((x) => x.name);
    const counts = (f: string) => { const d = new Database(f, { readonly: true }); try { return Object.fromEntries(tables(d).map((t) => [t, (d.prepare(`select count(*) as c from "${t}"`).get() as { c: number }).c])); } finally { d.close(); } };
    const before = counts(file); expect(before.records).toBeGreaterThanOrEqual(25);

    const backup = await backupDatabase(file, path.join(dir, 'backups'), 14, new Date(Date.UTC(2030, 0, 1)));
    const restored = path.join(dir, 'restored', 'codela.db');
    await restoreDatabase(backup, restored);
    expect(counts(restored)).toEqual(before);

    // the restored file opens as the app's database and the owner signs in to the same data
    const app2 = createApp({ db: createDb(restored), secureCookies: false, authRateLimitMax: 1000 }); const a2 = request.agent(app2);
    expect((await a2.post('/api/v1/auth/login').send({ email: 'o@restoreco.test', password: 'Str0ng-Pass!1' })).status).toBe(200);
    expect((await a2.get('/api/v1/tenant/p/customer?pageSize=100')).body.data).toHaveLength(25);
  });

  it('restore refuses to overwrite a database that exists and refuses a damaged backup', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'codela-rs2-')); const file = path.join(dir, 'live.db'); const db = createDb(file); seedPlatform(db);
    const backup = await backupDatabase(file, path.join(dir, 'b'));
    await expect(restoreDatabase(backup, file)).rejects.toThrow(/exists/);
    const bad = path.join(dir, 'bad.db'); writeFileSync(bad, 'not a database'); const target = path.join(dir, 'never.db');
    await expect(restoreDatabase(bad, target)).rejects.toThrow(); expect(existsSync(target)).toBe(false);
  });
  it('readiness endpoint answers when the database works', async () => {
    const db = createDb(':memory:'); seedPlatform(db); const app = createApp({ db, secureCookies: false });
    const r = await request(app).get('/api/v1/ready'); expect(r.status).toBe(200); expect(r.body.data.status).toBe('ready');
  });
});
