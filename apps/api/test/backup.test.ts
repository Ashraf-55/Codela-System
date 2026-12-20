import { describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import * as tar from 'tar';
import { generateX25519Identity, identityToRecipient } from 'age-encryption';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import request from 'supertest';
import { createDb, seedPlatform, tenants, DIALECT } from '@codela/db';
import { createApp } from '../src/app';
import { backupDatabase, createBackup, databaseCounts, liveCheck, restoreBackup, restoreDatabase } from '../src/backup';
import { s3Storage } from '../src/uploads';
import { startFakeS3 } from './fake-s3';

describe('backup', () => {
  it.skipIf(DIALECT === 'pg')('writes a consistent, integrity-checked copy and keeps only the newest N', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'codela-bk-')); const file = path.join(dir, 'live.db'); const db = createDb(file); seedPlatform(db);
    await db.insert(tenants).values({ slug: 'bk', name: 'Backup Co', productSlug: 'medical', status: 'active' });
    const out = path.join(dir, 'backups');
    for (let i = 0; i < 4; i++) await backupDatabase(file, out, 2, new Date(Date.UTC(2030, 0, 1, 0, 0, i)));
    expect(readdirSync(out).sort()).toEqual(['codela-20300101-000002.db', 'codela-20300101-000003.db']);
    const copy = new Database(path.join(out, 'codela-20300101-000003.db'), { readonly: true });
    expect((copy.prepare("select name from tenants where slug = 'bk'").get() as { name: string }).name).toBe('Backup Co'); copy.close();
  });
  // P1-7 (S7): a backup is only worth something if it restores. Real data through the API, a backup, a restore to a new file,
  // then every table has the same rows and the restored database serves the same business.
  it.skipIf(DIALECT === 'pg')('backup then restore to a new file gives back every table with the same row counts, and the app works on it', async () => {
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

  it.skipIf(DIALECT === 'pg')('restore refuses to overwrite a database that exists and refuses a damaged backup', async () => {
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

/* ---------------- Plan M-2: one encrypted archive (database + uploaded files + manifest), off-server copy, verified restore ---------------- */
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 3)]);
const PDF = Buffer.from('%PDF-1.7\n%backup drill\n');
async function liveSystem() {
  const dir = mkdtempSync(path.join(tmpdir(), 'codela-m2-')); const file = path.join(dir, 'live.db'); const uploads = path.join(dir, 'uploads');
  const db = createDb(file); seedPlatform(db);
  const app = createApp({ db, secureCookies: false, authRateLimitMax: 1000, uploadDir: uploads }); const agent = request.agent(app);
  const reg = await agent.post('/api/v1/auth/register-business').send({ businessName: 'Drill Co', slug: 'drillco', productSlug: 'medical', name: 'Owner', email: 'o@drillco.test', password: 'Str0ng-Pass!1' });
  const csrf = reg.body.data.csrfToken as string;
  for (let i = 0; i < 12; i++) expect((await agent.post('/api/v1/tenant/p/patient').set('x-csrf-token', csrf).send({ name: `Patient ${i}`, phone: `0100000${String(i).padStart(4, '0')}` })).status).toBe(201);
  const ids: string[] = [];
  for (const [purpose, body, name] of [['document', PDF, 'report.pdf'], ['logo', PNG, 'logo.png'], ['document', Buffer.concat([PDF, Buffer.from('second')]), 'b.pdf']] as const) {
    const r = await agent.post(`/api/v1/tenant/files?purpose=${purpose}`).set('x-csrf-token', csrf).set('x-file-name', name).set('content-type', 'application/octet-stream').send(body); expect(r.status).toBe(201); ids.push(r.body.data.id);
  }
  return { dir, file, uploads, db, ids };
}
const key = async () => { const id = await generateX25519Identity(); return { id, rcpt: await identityToRecipient(id) }; };
const restoredFiles = (d: string) => readdirSync(d, { recursive: true }).filter((f) => statSync(path.join(d, String(f))).isFile()).map(String).sort();

describe.skipIf(DIALECT === 'pg')('full backup (M-2)', () => {
  it('one encrypted archive restores to new locations with every row (per table and per tenant) and every file, and the app serves it', async () => {
    const s = await liveSystem(); const k = await key();
    const b = await createBackup({ dbFile: s.file, uploadDir: s.uploads, outDir: path.join(s.dir, 'backups'), recipient: k.rcpt, now: new Date(Date.UTC(2030, 0, 2)) });
    expect(path.basename(b.file)).toBe('codela-20300102-000000.tar.age'); expect(b.encrypted).toBe(true);
    const raw = readFileSync(b.file); expect(raw.subarray(0, 21).toString()).toBe('age-encryption.org/v1'); expect(raw.includes(Buffer.from('SQLite format 3'))).toBe(false); expect(raw.includes(PDF)).toBe(false);
    expect(b.manifest.tables.records).toBeGreaterThanOrEqual(12); expect(Object.keys(b.manifest.uploads)).toHaveLength(3); expect(b.manifest.missingUploads).toEqual([]);
    expect(b.manifest.lastMigration).toMatch(/^\d{4}_/); expect(b.manifest.tenants[Object.keys(b.manifest.tenants)[0]].records).toBeGreaterThanOrEqual(12);
    const before = databaseCounts(s.file);
    const target = path.join(s.dir, 'restored', 'codela.db'); const upTarget = path.join(s.dir, 'restored', 'uploads');
    const r = await restoreBackup(b.file, { dbTarget: target, uploadsTarget: upTarget, identity: k.id });
    expect(r.uploads).toBe(3); expect(databaseCounts(target)).toEqual(before);
    expect(restoredFiles(upTarget)).toEqual(restoredFiles(s.uploads));
    for (const f of restoredFiles(s.uploads)) expect(readFileSync(path.join(upTarget, f)).equals(readFileSync(path.join(s.uploads, f)))).toBe(true);
    const app2 = createApp({ db: createDb(target), secureCookies: false, authRateLimitMax: 1000, uploadDir: upTarget }); const a2 = request.agent(app2);
    expect((await a2.post('/api/v1/auth/login').send({ email: 'o@drillco.test', password: 'Str0ng-Pass!1' })).status).toBe(200);
    const got = await a2.get(`/api/v1/tenant/files/${s.ids[0]}`).buffer(true).parse((res, cb) => { const c: Buffer[] = []; res.on('data', (d: Buffer) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); });
    expect(got.status).toBe(200); expect((got.body as Buffer).equals(PDF)).toBe(true);
  });

  it('a wrong key, a missing key or a damaged archive fails BEFORE anything is written', async () => {
    const s = await liveSystem(); const k = await key(); const other = await key();
    const b = await createBackup({ dbFile: s.file, uploadDir: s.uploads, outDir: path.join(s.dir, 'backups'), recipient: k.rcpt });
    const target = path.join(s.dir, 'r', 'x.db'); const upTarget = path.join(s.dir, 'r', 'up');
    await expect(restoreBackup(b.file, { dbTarget: target, uploadsTarget: upTarget, identity: other.id })).rejects.toThrow(/Cannot decrypt/);
    await expect(restoreBackup(b.file, { dbTarget: target, uploadsTarget: upTarget })).rejects.toThrow(/encrypted/);
    for (const at of [0.3, 0.6, 0.95]) { // flip one byte in the body: age authenticates every chunk
      const bad = path.join(s.dir, `bad-${at}.tar.age`); const buf = Buffer.from(readFileSync(b.file)); const i = Math.floor(buf.length * at); buf[i] ^= 0x01; writeFileSync(bad, buf);
      await expect(restoreBackup(bad, { dbTarget: target, uploadsTarget: upTarget, identity: k.id })).rejects.toThrow();
    }
    const cut = path.join(s.dir, 'cut.tar.age'); writeFileSync(cut, readFileSync(b.file).subarray(0, Math.floor(statSync(b.file).size / 2)));
    await expect(restoreBackup(cut, { dbTarget: target, uploadsTarget: upTarget, identity: k.id })).rejects.toThrow();
    expect(existsSync(target)).toBe(false); expect(existsSync(upTarget)).toBe(false);
    expect(readdirSync(path.join(s.dir, 'r'))).toEqual([]); // no work files left behind either
  });

  it('verification catches a changed database, changed files and changed counts even when the archive itself opens', async () => {
    const s = await liveSystem(); const b = await createBackup({ dbFile: s.file, uploadDir: s.uploads, outDir: path.join(s.dir, 'backups') }); // plain .tar (local only)
    expect(b.encrypted).toBe(false); expect(b.uploadedKey).toBeNull();
    const repack = async (change: (dir: string) => void) => {
      const w = mkdtempSync(path.join(s.dir, 'w-')); await tar.x({ file: b.file, cwd: w }); change(w);
      const out = path.join(s.dir, `${path.basename(w)}.tar`); await tar.c({ cwd: w, file: out }, ['manifest.json', 'db.sqlite', 'uploads.tar']); return out;
    };
    const t = () => ({ dbTarget: path.join(s.dir, 'never', 'x.db'), uploadsTarget: path.join(s.dir, 'never', 'up') });
    const editManifest = (w: string, f: (m: Record<string, any>) => void) => { const p = path.join(w, 'manifest.json'); const m = JSON.parse(readFileSync(p, 'utf8')); f(m); writeFileSync(p, JSON.stringify(m)); };
    await expect(restoreBackup(await repack((w) => { const d = new Database(path.join(w, 'db.sqlite')); d.prepare("update tenants set name = 'changed'").run(); d.close(); }), t())).rejects.toThrow(/database .* does not match/);
    await expect(restoreBackup(await repack((w) => editManifest(w, (m) => { m.tables.records += 1; })), t())).rejects.toThrow(/Row counts/);
    await expect(restoreBackup(await repack((w) => editManifest(w, (m) => { const k = Object.keys(m.uploads)[0]; m.uploads[k].sha256 = '0'.repeat(64); })), t())).rejects.toThrow(/Uploaded files/);
    await expect(restoreBackup(await repack((w) => writeFileSync(path.join(w, 'uploads.tar'), Buffer.alloc(2048))), t())).rejects.toThrow(/uploads archive/);
    await expect(restoreBackup(await repack((w) => editManifest(w, (m) => { m.format = 'other/9'; })), t())).rejects.toThrow(/format/);
    expect(readdirSync(path.join(s.dir, 'never'))).toEqual([]); // only the empty parent folder: no database, no files, no work files
    // and it never writes over a database or a non-empty folder that exists
    await expect(restoreBackup(b.file, { dbTarget: s.file })).rejects.toThrow(/exists/);
    await expect(restoreBackup(b.file, { dbTarget: path.join(s.dir, 'n2.db'), uploadsTarget: s.uploads })).rejects.toThrow(/not empty/);
  });

  it('goes off the server only encrypted, with a write-only use of the bucket (PUT only, never DELETE), and keeps the newest N locally', async () => {
    const s3 = await startFakeS3(); try {
      const s = await liveSystem(); const k = await key(); const out = path.join(s.dir, 'backups');
      await expect(createBackup({ dbFile: s.file, uploadDir: s.uploads, outDir: out, s3: s3.config('backups/') })).rejects.toThrow(/unencrypted/);
      await expect(createBackup({ dbFile: s.file, uploadDir: s.uploads, outDir: out, recipient: k.id, s3: s3.config() })).rejects.toThrow(/public key/);
      for (let i = 0; i < 3; i++) {
        const b = await createBackup({ dbFile: s.file, uploadDir: s.uploads, outDir: out, keep: 2, recipient: k.rcpt, s3: s3.config('backups/'), now: new Date(Date.UTC(2030, 0, 1, 0, 0, i)) });
        expect(b.uploadedKey).toBe(`backups/${path.basename(b.file)}`); expect(s3.objects.get(b.uploadedKey!)!.body.equals(readFileSync(b.file))).toBe(true);
      }
      expect(readdirSync(out).sort()).toEqual(['codela-20300101-000001.tar.age', 'codela-20300101-000002.tar.age']);
      expect(s3.objects.size).toBe(3); expect(new Set(s3.ops.map((o) => o.method))).toEqual(new Set(['PUT']));
      // the copy in the bucket restores the same as the local one
      const remote = path.join(s.dir, 'remote.tar.age'); writeFileSync(remote, s3.objects.get('backups/codela-20300101-000000.tar.age')!.body);
      const r = await restoreBackup(remote, { dbTarget: path.join(s.dir, 'rr', 'x.db'), uploadsTarget: path.join(s.dir, 'rr', 'up'), identity: k.id }); expect(r.uploads).toBe(3);
    } finally { await s3.close(); }
  });

  it('files kept in S3 upload storage are backed up too, and a restore can put them into a new bucket', async () => {
    const s3 = await startFakeS3(); try {
      const dir = mkdtempSync(path.join(tmpdir(), 'codela-m2s3-')); const file = path.join(dir, 'live.db'); const uploads = path.join(dir, 'uploads-key');
      const db = createDb(file); seedPlatform(db); const app = createApp({ db, secureCookies: false, authRateLimitMax: 1000, uploadDir: uploads, uploadStorage: s3Storage(s3.config('files/')) }); const agent = request.agent(app);
      const csrf = (await agent.post('/api/v1/auth/register-business').send({ businessName: 'S3 Co', slug: 's3backup', productSlug: 'medical', name: 'Owner', email: 'o@s3backup.test', password: 'Str0ng-Pass!1' })).body.data.csrfToken;
      expect((await agent.post('/api/v1/tenant/files?purpose=document').set('x-csrf-token', csrf).set('content-type', 'application/octet-stream').send(PDF)).status).toBe(201);
      const k = await key(); const b = await createBackup({ dbFile: file, uploadDir: uploads, outDir: path.join(dir, 'b'), recipient: k.rcpt });
      expect(Object.values(b.manifest.uploads).map((u) => u.size)).toEqual([PDF.length]);
      const fresh = s3Storage(s3.config('restored/'));
      await restoreBackup(b.file, { dbTarget: path.join(dir, 'r.db'), uploadsStorage: fresh, identity: k.id });
      const restored = [...s3.objects.keys()].filter((x) => x.startsWith('restored/')); expect(restored).toHaveLength(1); expect(s3.objects.get(restored[0])!.body.equals(PDF)).toBe(true);
    } finally { await s3.close(); }
  });

  it('a file listed in the database but missing from storage is reported in the manifest, not silently skipped', async () => {
    const s = await liveSystem(); const victim = restoredFiles(s.uploads)[0]; rmSync(path.join(s.uploads, victim));
    const b = await createBackup({ dbFile: s.file, uploadDir: s.uploads, outDir: path.join(s.dir, 'b') });
    expect(b.manifest.missingUploads).toEqual([victim.split(path.sep).join('/')]); expect(Object.keys(b.manifest.uploads)).toHaveLength(2);
  });

  it.skipIf(spawnSync('age', ['--version']).status !== 0)('works with the age command-line tool in both directions (keys made by age-keygen)', async () => {
    const s = await liveSystem(); const w = mkdtempSync(path.join(tmpdir(), 'codela-agecli-')); const keyFile = path.join(w, 'key.txt');
    expect(spawnSync('age-keygen', ['-o', keyFile]).status).toBe(0);
    const id = readFileSync(keyFile, 'utf8').split('\n').find((l) => l.startsWith('AGE-SECRET-KEY-'))!; const rcpt = spawnSync('age-keygen', ['-y', keyFile], { encoding: 'utf8' }).stdout.trim();
    // ours -> the CLI decrypts it and tar lists the three parts
    const b = await createBackup({ dbFile: s.file, uploadDir: s.uploads, outDir: path.join(w, 'b'), recipient: rcpt });
    const plain = path.join(w, 'plain.tar'); expect(spawnSync('age', ['-d', '-i', keyFile, '-o', plain, b.file]).status).toBe(0);
    expect(spawnSync('tar', ['-tf', plain], { encoding: 'utf8' }).stdout.trim().split('\n').sort()).toEqual(['db.sqlite', 'manifest.json', 'uploads.tar']);
    // the CLI's encryption -> our restore
    const plainBackup = await createBackup({ dbFile: s.file, uploadDir: s.uploads, outDir: path.join(w, 'p') });
    const cliEnc = path.join(w, 'cli.tar.age'); expect(spawnSync('age', ['-r', rcpt, '-o', cliEnc, plainBackup.file]).status).toBe(0);
    const r = await restoreBackup(cliEnc, { dbTarget: path.join(w, 'r', 'x.db'), uploadsTarget: path.join(w, 'r', 'up'), identity: id }); expect(r.uploads).toBe(3);
  });

  it('backup:live-check exits clearly when not configured, and writes one encrypted object when it is', async () => {
    expect(await liveCheck({})).toMatchObject({ ok: false, code: 2, message: expect.stringMatching(/Not configured, nothing was sent.*BACKUP_S3_ENDPOINT.*BACKUP_AGE_RECIPIENT/) });
    const s3 = await startFakeS3(); try {
      const k = await key(); const env = { BACKUP_S3_ENDPOINT: s3.endpoint, BACKUP_S3_BUCKET: s3.bucket, BACKUP_S3_REGION: 'auto', BACKUP_S3_ACCESS_KEY_ID: 'AKIDTEST', BACKUP_S3_SECRET_ACCESS_KEY: 'test-secret-key', BACKUP_AGE_RECIPIENT: k.rcpt };
      const r = await liveCheck(env); expect(r).toMatchObject({ ok: true, code: 0 });
      const [obj] = [...s3.objects.values()]; expect(obj.body.subarray(0, 21).toString()).toBe('age-encryption.org/v1');
      expect(await liveCheck({ ...env, BACKUP_S3_SECRET_ACCESS_KEY: 'wrong' })).toMatchObject({ ok: false, code: 1, message: expect.stringMatching(/^FAILED: .*403/) });
    } finally { await s3.close(); }
  });
});
