import { describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import * as tar from 'tar';
import { generateX25519Identity, identityToRecipient } from 'age-encryption';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import request from 'supertest';
import { closeDb, createDb, createPgDb, DIALECT, pgCounts, pgDatabaseUrl, seedPlatform } from '@codela/db';
import { createApp } from '../src/app';
import { createBackup, restoreBackup } from '../src/backup';

/* The ONE backup path (backup.ts) on PostgreSQL: db.pgdump (pg_dump from one snapshot) + uploads + manifest in the same encrypted
   archive; restore writes a NEW database, checks every count and drops it again when they differ. Runs in the PostgreSQL test run. */
const PDF = Buffer.from('%PDF-1.7\n%backup drill pg\n');
const urlOf = (db: ReturnType<typeof createDb>) => (db.$client as unknown as { options: { connectionString: string } }).options.connectionString;
const newTarget = (db: ReturnType<typeof createDb>) => pgDatabaseUrl(urlOf(db), `c20t_r_${randomBytes(5).toString('hex')}`);
const exists = async (url: string) => { const c = new pg.Client({ connectionString: pgDatabaseUrl(url, 'postgres') }); await c.connect();
  try { return !!(await c.query('select 1 from pg_database where datname = $1', [new URL(url).pathname.slice(1)])).rowCount; } finally { await c.end(); } };
const countsOf = async (url: string) => { const c = new pg.Client({ connectionString: url }); await c.connect(); try { return await pgCounts(c); } finally { await c.end(); } };

async function liveSystem() {
  const dir = mkdtempSync(path.join(tmpdir(), 'codela-pgb-')); const uploads = path.join(dir, 'uploads');
  const db = createDb(':memory:'); seedPlatform(db);
  const app = createApp({ db, secureCookies: false, authRateLimitMax: 1000, uploadDir: uploads }); const agent = request.agent(app);
  const reg = await agent.post('/api/v1/auth/register-business').send({ businessName: 'Drill Co', slug: 'drillco', productSlug: 'medical', name: 'Owner', email: 'o@drillco.test', password: 'Str0ng-Pass!1' });
  const csrf = reg.body.data.csrfToken as string;
  for (let i = 0; i < 12; i++) expect((await agent.post('/api/v1/tenant/p/patient').set('x-csrf-token', csrf).send({ name: `Patient ${i}`, phone: `0100000${String(i).padStart(4, '0')}` })).status).toBe(201);
  const f = await agent.post('/api/v1/tenant/files?purpose=document').set('x-csrf-token', csrf).set('x-file-name', 'r.pdf').set('content-type', 'application/octet-stream').send(PDF);
  expect(f.status).toBe(201);
  return { dir, uploads, db, url: urlOf(db), fileId: f.body.data.id as string };
}

describe.skipIf(DIALECT !== 'pg')('full backup on PostgreSQL (pg_dump)', () => {
  it('one encrypted archive restores into a NEW database with every row (per table and per tenant) and every file, and the app serves it', async () => {
    const s = await liveSystem(); const id = await generateX25519Identity();
    const b = await createBackup({ dbFile: '', dbUrl: s.url, uploadDir: s.uploads, outDir: path.join(s.dir, 'backups'), recipient: await identityToRecipient(id) });
    expect(b.manifest.engine).toBe('postgresql'); expect(b.manifest.lastMigration).toMatch(/^\d{4}_/); expect(b.manifest.tables.records).toBeGreaterThanOrEqual(12);
    expect(Object.keys(b.manifest.uploads)).toHaveLength(1); expect(readFileSync(b.file).includes(Buffer.from('PGDMP'))).toBe(false); // encrypted
    const target = newTarget(s.db); const up = path.join(s.dir, 'restored-uploads');
    const r = await restoreBackup(b.file, { dbTarget: target, uploadsTarget: up, identity: id });
    expect(r.uploads).toBe(1);
    const before = await countsOf(s.url); before.tables.job_runs = b.manifest.tables.job_runs; // nothing else was written since the backup
    expect(await countsOf(target)).toEqual(before);
    const restored = await createPgDb(target, { migrate: false });
    try {
      const a2 = request.agent(createApp({ db: restored, secureCookies: false, authRateLimitMax: 1000, uploadDir: up }));
      expect((await a2.post('/api/v1/auth/login').send({ email: 'o@drillco.test', password: 'Str0ng-Pass!1' })).status).toBe(200);
      expect((await a2.get('/api/v1/tenant/p/patient?pageSize=100')).body.data).toHaveLength(12);
      const got = await a2.get(`/api/v1/tenant/files/${s.fileId}`).buffer(true).parse((res, cb) => { const c: Buffer[] = []; res.on('data', (d: Buffer) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); });
      expect(got.status).toBe(200); expect((got.body as Buffer).equals(PDF)).toBe(true);
      // never over an existing database
      await expect(restoreBackup(b.file, { dbTarget: target, uploadsTarget: path.join(s.dir, 'again'), identity: id })).rejects.toThrow(/exists/);
    } finally { await closeDb(restored); await closeDb(s.db); }
  }, 60_000);

  it('a dump that does not match its manifest, or counts that differ after the restore, leave no database behind', async () => {
    const s = await liveSystem(); const b = await createBackup({ dbFile: '', dbUrl: s.url, uploadDir: s.uploads, outDir: path.join(s.dir, 'backups') }); // plain .tar
    const repack = async (change: (dir: string) => void) => {
      const w = mkdtempSync(path.join(s.dir, 'x-')); await tar.x({ file: b.file, cwd: w }); change(w);
      const out = path.join(s.dir, `changed-${readdirSync(s.dir).length}.tar`); await tar.c({ cwd: w, file: out }, ['manifest.json', 'db.pgdump', 'uploads.tar']); return out;
    };
    const byte = await repack((w) => { const f = path.join(w, 'db.pgdump'); const x = readFileSync(f); x[Math.floor(x.length / 2)] ^= 1; writeFileSync(f, x); });
    const t1 = newTarget(s.db); await expect(restoreBackup(byte, { dbTarget: t1 })).rejects.toThrow(/hash/); expect(await exists(t1)).toBe(false);
    const counts = await repack((w) => { const f = path.join(w, 'manifest.json'); const m = JSON.parse(readFileSync(f, 'utf8')); m.tables.records += 1; writeFileSync(f, JSON.stringify(m)); });
    const t2 = newTarget(s.db); await expect(restoreBackup(counts, { dbTarget: t2 })).rejects.toThrow(/Row counts/); expect(await exists(t2)).toBe(false);
    const sqliteTarget = path.join(s.dir, 'x.db'); await expect(restoreBackup(b.file, { dbTarget: sqliteTarget })).rejects.toThrow(/PostgreSQL backup/); expect(existsSync(sqliteTarget)).toBe(false);
    expect(statSync(b.file).size).toBeGreaterThan(0); await closeDb(s.db);
  }, 60_000);
});
