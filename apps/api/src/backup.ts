import { createReadStream, createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { Decrypter, Encrypter } from 'age-encryption';
import * as tar from 'tar';
import { backupKeep, createPgDb, defaultBackupDir, dropRestoredPg, dumpPg, isPgUrl, migrationStatus, restorePg, snapshotSqlite, type Db } from '@codela/db';
import { databaseFile, loadEnv, REPO_ROOT } from './env';
import { putObject, s3ConfigFromEnv, type S3Config } from './s3';
import { storageFor, storageFromEnv, useStorage, type FileStorage } from './uploads';
import { runJob } from './jobs';

/**
 * Backups (plan M-2). ONE backup path for the whole system:
 *   npm run backup   -> data/backups/codela-YYYYMMDD-HHMMSS.tar.age : manifest.json + db.sqlite + uploads.tar, encrypted with age to
 *                       BACKUP_AGE_RECIPIENT (a PUBLIC key; the private key is never on the server), then sent to BACKUP_S3_* (write-only,
 *                       never deleted remotely). The newest BACKUP_KEEP archives stay locally. Without a recipient the archive is a plain .tar
 *                       that is kept on this machine only (it is never uploaded unencrypted).
 *   npm run restore -- <archive> <new-database.db> [--uploads <new-folder>] [--identity <age-key-file>]
 *                       decrypts with the private key given at restore time, verifies every hash and every row count BEFORE writing anything,
 *                       then writes a NEW database file and a NEW uploads folder (never over existing ones). Old *.db backups still restore.
 *   npm run backup:live-check -> one small encrypted test object to the real bucket (run once the owner has the credentials).
 * PostgreSQL (DATABASE_URL=postgres://…): the same archive and checks, with db.pgdump (pg_dump custom format, from one exported
 * snapshot together with the counts and the file list) in place of db.sqlite; restore writes a NEW database (a postgres:// target
 * whose database does not exist yet), checks every count, and drops it again if anything does not match.
 */
export const BACKUP_FORMAT = 'codela-backup/1';
const ARCHIVE = /^codela-\d{8}-\d{6}\.(db|tar|tar\.age)$/;
const stampOf = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, '').replace('T', '-');

export interface Manifest {
  format: string; /** absent in archives made before PostgreSQL: sqlite */ engine?: 'sqlite' | 'postgresql'; createdAt: string; appVersion: string; lastMigration: string | null; migrationsApplied: number;
  db: { size: number; sha256: string }; uploadsTar: { size: number; sha256: string };
  tables: Record<string, number>; tenants: Record<string, Record<string, number>>;
  uploads: Record<string, { size: number; sha256: string }>; missingUploads: string[];
}

async function sha256File(file: string): Promise<string> { const h = createHash('sha256'); for await (const c of createReadStream(file)) h.update(c as Buffer); return h.digest('hex'); }
const fileInfo = async (file: string) => ({ size: statSync(file).size, sha256: await sha256File(file) });

/** Row counts per table and per tenant (tables with a tenant_id column): what a restore must give back exactly. */
export function databaseCounts(file: string): { tables: Record<string, number>; tenants: Record<string, Record<string, number>> } {
  const d = new Database(file, { readonly: true, fileMustExist: true });
  try {
    const names = (d.prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '%_fts%' order by name").all() as { name: string }[]).map((x) => x.name);
    const tables: Record<string, number> = {}; const tenants: Record<string, Record<string, number>> = {};
    for (const t of names) {
      tables[t] = (d.prepare(`select count(*) as c from "${t}"`).get() as { c: number }).c;
      if ((d.prepare(`select count(*) as c from pragma_table_info('${t}') where name = 'tenant_id'`).get() as { c: number }).c) {
        for (const r of d.prepare(`select tenant_id as t, count(*) as c from "${t}" where tenant_id is not null group by tenant_id`).all() as { t: string; c: number }[]) (tenants[r.t] ??= {})[t] = r.c;
      }
    }
    return { tables, tenants };
  } finally { d.close(); }
}

/** Hash of every regular file inside a tar, by its path. */
async function tarContents(file: string): Promise<Record<string, { size: number; sha256: string }>> {
  const out: Record<string, { size: number; sha256: string }> = {}; const pending: Promise<void>[] = [];
  await tar.t({ file, onReadEntry: (e) => {
    if (e.type !== 'File') { e.resume(); return; }
    const h = createHash('sha256'); let size = 0; const p = e.path.replace(/^\.\//, '');
    pending.push(new Promise((ok) => { e.on('data', (c: Buffer) => { h.update(c); size += c.length; }); e.on('end', () => { out[p] = { size, sha256: h.digest('hex') }; ok(); }); }));
  } });
  await Promise.all(pending); return out;
}

/** Legacy single-file database copy (codela-*.db), kept for its callers and for old backups; same snapshot as every other copy. */
export function pruneBackups(dir: string, keep: number) {
  const files = readdirSync(dir).filter((f) => ARCHIVE.test(f)).sort().reverse();
  for (const f of files.slice(Math.max(1, keep))) for (const sfx of ['', '-wal', '-shm']) rmSync(path.join(dir, f + sfx), { force: true });
}
export async function backupDatabase(src: string, dir: string, keep = 14, now = new Date()): Promise<string> {
  const dest = path.join(dir, `codela-${stampOf(now)}.db`);
  const db = new Database(src, { readonly: true, fileMustExist: true });
  try { snapshotSqlite(db, dest); } finally { db.close(); }
  pruneBackups(dir, keep); return dest;
}

export interface BackupOptions {
  /** the SQLite file, or with dbUrl the PostgreSQL database */ dbFile: string; dbUrl?: string; uploadDir: string; outDir: string; keep?: number; now?: Date;
  /** age public key(s) (age1...), comma separated. Without one the archive stays a local plain .tar */
  recipient?: string | null;
  s3?: S3Config | null; appVersion?: string;
}

/** Writes one complete backup archive (and uploads it when off-server storage is configured). */
export async function createBackup(o: BackupOptions): Promise<{ file: string; manifest: Manifest; encrypted: boolean; uploadedKey: string | null; ms: number }> {
  const t0 = Date.now(); const recipients = (o.recipient ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  if (o.s3 && !recipients.length) throw new Error('BACKUP_S3_* is set but BACKUP_AGE_RECIPIENT is not: a backup never leaves the server unencrypted');
  for (const r of recipients) if (!/^age1[0-9a-z]+$/.test(r)) throw new Error('BACKUP_AGE_RECIPIENT must be an age public key (age1...), never a private key');
  mkdirSync(o.outDir, { recursive: true });
  const name = `codela-${stampOf(o.now ?? new Date())}.tar${recipients.length ? '.age' : ''}`; const dest = path.join(o.outDir, name);
  if (existsSync(dest)) throw new Error(`backup exists: ${dest}`);
  const stage = mkdtempSync(path.join(o.outDir, '.staging-'));
  try {
    // 1. the database: one consistent snapshot (with its row counts and its list of uploaded files)
    const pgDb = o.dbUrl && isPgUrl(o.dbUrl) ? o.dbUrl : null;
    const dbCopy = path.join(stage, pgDb ? 'db.pgdump' : 'db.sqlite'); let mig: { applied: number; lastApplied: string | null };
    let rows: { t: string; k: string }[]; let counts: ReturnType<typeof databaseCounts>;
    if (pgDb) { const d = await dumpPg(pgDb, dbCopy); mig = { applied: d.migrationsApplied, lastApplied: d.lastMigration }; rows = d.files; counts = { tables: d.tables, tenants: d.tenants }; }
    else {
      const live = new Database(o.dbFile, { readonly: true, fileMustExist: true });
      try { snapshotSqlite(live, dbCopy); mig = migrationStatus(live); } finally { live.close(); }
      const snap = new Database(dbCopy, { readonly: true });
      rows = snap.prepare('select tenant_id as t, storage_key as k from files order by tenant_id, storage_key').all() as { t: string; k: string }[]; snap.close();
      counts = databaseCounts(dbCopy);
    }
    // 2. the uploaded files that snapshot refers to, from whichever storage holds them (local disk or S3)
    const storage = storageFor(o.uploadDir); const up = path.join(stage, 'uploads'); mkdirSync(up);
    const missingUploads: string[] = [];
    for (const r of rows) {
      mkdirSync(path.join(up, r.t), { recursive: true });
      try { await storage.copyTo(r.t, r.k, path.join(up, r.t, r.k)); } catch { missingUploads.push(`${r.t}/${r.k}`); rmSync(path.join(up, r.t, r.k), { force: true }); }
    }
    const uploadsTar = path.join(stage, 'uploads.tar');
    const tenantDirs = readdirSync(up);
    if (tenantDirs.length) await tar.c({ cwd: up, file: uploadsTar, portable: true }, tenantDirs); else writeFileSync(uploadsTar, Buffer.alloc(1024));
    rmSync(up, { recursive: true, force: true });
    // 3. the manifest: what a restore must give back, checked before anything is written
    const manifest: Manifest = {
      format: BACKUP_FORMAT, ...(pgDb ? { engine: 'postgresql' as const } : {}), createdAt: new Date().toISOString(), appVersion: o.appVersion ?? appVersion(), lastMigration: mig.lastApplied, migrationsApplied: mig.applied,
      db: await fileInfo(dbCopy), uploadsTar: await fileInfo(uploadsTar), tables: counts.tables, tenants: counts.tenants,
      uploads: await tarContents(uploadsTar), missingUploads,
    };
    writeFileSync(path.join(stage, 'manifest.json'), JSON.stringify(manifest, null, 1));
    // 4. one archive, encrypted to the public key(s) while it is written
    const tmp = `${dest}.partial`; const packed = Readable.from(tar.c({ cwd: stage, portable: true }, ['manifest.json', path.basename(dbCopy), 'uploads.tar']));
    if (recipients.length) {
      const e = new Encrypter(); for (const r of recipients) e.addRecipient(r);
      const enc = await e.encrypt(Readable.toWeb(packed) as ReadableStream<Uint8Array>);
      await pipeline(Readable.fromWeb(enc as never), createWriteStream(tmp, { flags: 'wx', mode: 0o600 }));
    } else await pipeline(packed, createWriteStream(tmp, { flags: 'wx', mode: 0o600 }));
    renameSync(tmp, dest);
    pruneBackups(o.outDir, o.keep ?? backupKeep());
    // 5. off the server (write-only key; nothing is ever deleted remotely)
    let uploadedKey: string | null = null;
    if (o.s3) { await putObject(o.s3, name, { file: dest }, { contentType: 'application/octet-stream', meta: { sha256: await sha256File(dest), format: BACKUP_FORMAT } }); uploadedKey = `${o.s3.prefix}${name}`; }
    return { file: dest, manifest, encrypted: recipients.length > 0, uploadedKey, ms: Date.now() - t0 };
  } finally { rmSync(stage, { recursive: true, force: true }); rmSync(`${dest}.partial`, { force: true }); }
}

export class RestoreError extends Error {}

export interface RestoreOptions {
  dbTarget: string;
  /** a NEW folder for the uploaded files (must not exist, or be empty) */
  uploadsTarget?: string;
  /** or put the files into this storage (e.g. a new S3 bucket/prefix) */
  uploadsStorage?: FileStorage;
  /** the age private key (AGE-SECRET-KEY-1...), given only at restore time */
  identity?: string;
  /** PostgreSQL target: where the archive is unpacked while it is checked (default: the system temp folder) */
  workDir?: string;
}

/** Restores a full backup archive: decrypt, verify everything, and only then write to new locations. */
export async function restoreBackup(archive: string, o: RestoreOptions): Promise<{ manifest: Manifest; db: string; uploads: number }> {
  const toPg = isPgUrl(o.dbTarget);
  if (!toPg && existsSync(o.dbTarget)) throw new RestoreError(`Restore target exists, refusing to overwrite: ${o.dbTarget}`);
  if (o.uploadsTarget && existsSync(o.uploadsTarget) && readdirSync(o.uploadsTarget).length) throw new RestoreError(`Uploads target is not empty, refusing to overwrite: ${o.uploadsTarget}`);
  const workRoot = toPg ? (o.workDir ?? tmpdir()) : path.dirname(o.dbTarget); mkdirSync(workRoot, { recursive: true });
  const work = mkdtempSync(path.join(workRoot, '.restore-'));
  try {
    // 1. decrypt + unpack into a private work folder (only the three expected files)
    let source: Readable = createReadStream(archive);
    if (archive.endsWith('.age')) {
      if (!o.identity) throw new RestoreError('This backup is encrypted: give the age private key file (--identity or BACKUP_AGE_IDENTITY_FILE)');
      const d = new Decrypter(); d.addIdentity(o.identity.trim());
      try { source = Readable.fromWeb(await d.decrypt(Readable.toWeb(source) as ReadableStream<Uint8Array>) as never); }
      catch (e) { throw new RestoreError(`Cannot decrypt the backup (wrong key or damaged file): ${(e as Error).message}`); }
    }
    const allowed = new Set(['manifest.json', 'db.sqlite', 'db.pgdump', 'uploads.tar']);
    try { await pipeline(source, tar.x({ cwd: work, strict: true, filter: (p, e) => allowed.has(p.replace(/^\.\//, '')) && (e as { type?: string }).type === 'File' })); }
    catch (e) { throw new RestoreError(`The backup is damaged or was changed: ${(e as Error).message}`); }
    const pgArchive = existsSync(path.join(work, 'db.pgdump'));
    for (const f of ['manifest.json', pgArchive ? 'db.pgdump' : 'db.sqlite', 'uploads.tar']) if (!existsSync(path.join(work, f))) throw new RestoreError(`The backup is incomplete: ${f} is missing`);
    if (pgArchive !== toPg) throw new RestoreError(pgArchive ? 'This is a PostgreSQL backup: give a postgres:// URL of a NEW database as the target' : 'This is a SQLite backup: give a new database file as the target');
    // 2. verify BEFORE writing anything: format, hashes, the database itself, every row count, every uploaded file
    const m = JSON.parse(readFileSync(path.join(work, 'manifest.json'), 'utf8')) as Manifest;
    if (m.format !== BACKUP_FORMAT) throw new RestoreError(`Unknown backup format: ${String(m.format)}`);
    if ((m.engine ?? 'sqlite') !== (pgArchive ? 'postgresql' : 'sqlite')) throw new RestoreError('The backup does not match its manifest (database engine)');
    const dbFile = path.join(work, pgArchive ? 'db.pgdump' : 'db.sqlite'); const upTar = path.join(work, 'uploads.tar');
    const same = (a: { size: number; sha256: string }, b: { size: number; sha256: string }) => a.size === b.size && a.sha256 === b.sha256;
    if (!same(await fileInfo(dbFile), m.db)) throw new RestoreError('The database in the backup does not match its manifest (hash)');
    if (!same(await fileInfo(upTar), m.uploadsTar)) throw new RestoreError('The uploads archive does not match its manifest (hash)');
    const countsMatch = (c: { tables: unknown; tenants: unknown }) => JSON.stringify(c.tables) === JSON.stringify(m.tables) && JSON.stringify(c.tenants) === JSON.stringify(m.tenants);
    if (!pgArchive) {
      const chk = new Database(dbFile, { readonly: true }); try { const r = chk.pragma('integrity_check', { simple: true }); if (r !== 'ok') throw new RestoreError(`The database failed its integrity check: ${String(r)}`); } finally { chk.close(); }
      if (!countsMatch(databaseCounts(dbFile))) throw new RestoreError('Row counts do not match the manifest');
    }
    const files = await tarContents(upTar);
    const want = Object.keys(m.uploads).sort(); const have = Object.keys(files).sort();
    if (JSON.stringify(want) !== JSON.stringify(have) || want.some((k) => !same(files[k], m.uploads[k]))) throw new RestoreError('Uploaded files do not match the manifest');
    // 3. write: a NEW database (file checked again by restoreDatabase; PostgreSQL: every count checked, dropped again on any difference),
    //    then the files, checked again after writing
    if (pgArchive) {
      let c; try { c = await restorePg(dbFile, o.dbTarget); } catch (e) { throw new RestoreError(`The PostgreSQL restore failed: ${(e as Error).message}`); }
      if (!countsMatch(c)) { await dropRestoredPg(o.dbTarget); throw new RestoreError('Row counts do not match the manifest'); }
    } else await restoreDatabase(dbFile, o.dbTarget);
    if (o.uploadsTarget) {
      mkdirSync(o.uploadsTarget, { recursive: true });
      await tar.x({ file: upTar, cwd: o.uploadsTarget, strict: true, filter: (_p, e) => ['File', 'Directory'].includes((e as { type?: string }).type ?? '') });
      for (const k of want) { const f = path.join(o.uploadsTarget, k); if (!existsSync(f) || !same(await fileInfo(f), m.uploads[k])) throw new RestoreError(`Restored file does not match: ${k}`); }
    }
    if (o.uploadsStorage) {
      const tmp = path.join(work, 'files'); mkdirSync(tmp); await tar.x({ file: upTar, cwd: tmp, strict: true, filter: (_p, e) => ['File', 'Directory'].includes((e as { type?: string }).type ?? '') });
      for (const k of want) { const [t, key] = k.split('/'); await o.uploadsStorage.write(t, key, readFileSync(path.join(tmp, k))); }
    }
    return { manifest: m, db: o.dbTarget, uploads: want.length };
  } finally { rmSync(work, { recursive: true, force: true }); }
}

/**
 * Restores a single-file database backup (codela-*.db, older backups) to a new database file (P1-7). The backup is checked first
 * (SQLite integrity check), the target must not exist, and the copy is checked again.
 */
export async function restoreDatabase(backupFile: string, target: string): Promise<string> {
  if (existsSync(target)) throw new Error(`Restore target exists, refusing to overwrite: ${target}`);
  const src = new Database(backupFile, { readonly: true, fileMustExist: true });
  try {
    const r = src.pragma('integrity_check', { simple: true }); if (r !== 'ok') throw new Error(`Backup failed integrity check: ${String(r)}`);
    mkdirSync(path.dirname(target), { recursive: true }); await src.backup(target);
  } catch (e) { rmSync(target, { force: true }); throw e; } finally { src.close(); }
  const check = new Database(target);
  try { const r = check.pragma('integrity_check', { simple: true }); if (r !== 'ok') throw new Error(`Restored copy failed integrity check: ${String(r)}`); check.pragma('journal_mode = WAL'); } catch (e) { check.close(); rmSync(target, { force: true }); throw e; }
  check.close(); return target;
}

export function appVersion(): string {
  try { return process.env.APP_VERSION ?? (JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as { version: string }).version; } catch { return 'unknown'; }
}

/** Off-server check with the REAL bucket and key (run by the owner once they exist): writes one small encrypted object. Exit 2 = not configured. */
export async function liveCheck(env: NodeJS.ProcessEnv = process.env): Promise<{ ok: boolean; message: string; code: number }> {
  let s3: S3Config | null; try { s3 = s3ConfigFromEnv('BACKUP', env); } catch (e) { return { ok: false, code: 2, message: (e as Error).message }; }
  const recipient = (env.BACKUP_AGE_RECIPIENT ?? '').trim();
  const missing = [!s3 && 'BACKUP_S3_ENDPOINT / BACKUP_S3_BUCKET / BACKUP_S3_ACCESS_KEY_ID / BACKUP_S3_SECRET_ACCESS_KEY', !recipient && 'BACKUP_AGE_RECIPIENT'].filter(Boolean);
  if (missing.length) return { ok: false, code: 2, message: `Not configured, nothing was sent. Missing: ${missing.join(', ')}` };
  try {
    const e = new Encrypter(); e.addRecipient(recipient); const body = Buffer.from(await e.encrypt(randomBytes(64)));
    const key = `live-check/codela-${stampOf(new Date())}.age`; await putObject(s3!, key, body, { meta: { purpose: 'live-check' } });
    return { ok: true, code: 0, message: `OK: wrote ${s3!.prefix}${key} (${body.length} bytes, encrypted) to ${s3!.endpoint}/${s3!.bucket}; the storage confirmed the bytes (Content-MD5). It is a tiny test object and is not deleted (the key is write-only).` };
  } catch (err) { return { ok: false, code: 1, message: `FAILED: ${(err as Error).message}` }; }
}

// ---------- CLI ----------
const flag = (args: string[], name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
async function cli(args: string[]) {
  loadEnv();
  const uploadDir = process.env.UPLOAD_DIR ? path.resolve(REPO_ROOT, process.env.UPLOAD_DIR) : path.join(REPO_ROOT, 'data', 'uploads');
  if (args[0] === 'live-check') { const r = await liveCheck(); console.log(`[backup:live-check] ${r.message}`); process.exit(r.code); }
  if (args[0] === 'restore') {
    const [from, to] = args.slice(1).filter((a, i, all) => !a.startsWith('--') && !(all[i - 1] ?? '').startsWith('--'));
    if (!from || !to) { console.error('[restore] usage: npm run restore -- <backup.tar.age | backup.db> <new-database.db | postgres://…/new_database> [--uploads <new-folder>] [--identity <age-key-file>]'); process.exit(1); }
    if (from.endsWith('.db')) { const f = await restoreDatabase(path.resolve(from), path.resolve(to)); console.log(`[restore] wrote ${f}. Set DATABASE_FILE to it and start the API.`); return; }
    const idFile = flag(args, '--identity') ?? process.env.BACKUP_AGE_IDENTITY_FILE;
    const identity = idFile ? (readFileSync(path.resolve(idFile), 'utf8').split('\n').find((l) => l.startsWith('AGE-SECRET-KEY-')) ?? '') : undefined;
    const up = flag(args, '--uploads');
    const r = await restoreBackup(path.resolve(from), { dbTarget: isPgUrl(to) ? to : path.resolve(to), uploadsTarget: up ? path.resolve(up) : undefined, identity });
    const shown = isPgUrl(r.db) ? `PostgreSQL database ${new URL(r.db).pathname.slice(1)} (set DATABASE_URL to it)` : r.db; // never the password
    console.log(`[restore] verified and wrote ${shown} (${Object.values(r.manifest.tables).reduce((a, b) => a + b, 0)} rows, last migration ${r.manifest.lastMigration})${up ? ` and ${r.uploads} files to ${path.resolve(up)}` : ` (${r.uploads} files not restored: add --uploads <new-folder>)`}. Set DATABASE_FILE${up ? ' and UPLOAD_DIR' : ''} to them and start the API.`);
    return;
  }
  const pgUrl = isPgUrl(process.env.DATABASE_URL ?? '') ? process.env.DATABASE_URL! : null;
  const src = databaseFile(); if (!pgUrl && !existsSync(src)) { console.error(`[backup] database not found: ${src}`); process.exit(1); }
  useStorage(uploadDir, storageFromEnv(uploadDir));
  const opts: BackupOptions = { dbFile: src, dbUrl: pgUrl ?? undefined, uploadDir, outDir: defaultBackupDir(), keep: backupKeep(), recipient: process.env.BACKUP_AGE_RECIPIENT ?? null, s3: s3ConfigFromEnv('BACKUP') };
  // recorded in job_runs (start, end, result) and never run twice at once; the database is opened without applying migrations
  const sqlite = pgUrl ? null : new Database(src); sqlite?.pragma('busy_timeout = 5000');
  const db = pgUrl ? await createPgDb(pgUrl, { migrate: false, max: 2 }) : drizzle(sqlite!) as unknown as Db;
  let out: Awaited<ReturnType<typeof createBackup>> | undefined;
  const r = await runJob(db, 'backup', async () => { out = await createBackup(opts); return Object.keys(out.manifest.uploads).length; }, { ttlMs: 6 * 3600_000 });
  if (sqlite) sqlite.close(); else await (db.$client as unknown as { end: () => Promise<void> }).end();
  if (!r.ran) { console.error('[backup] another backup is running'); process.exit(1); }
  if (r.status === 'failed') { console.error(`[backup] failed: ${r.error}`); process.exit(1); }
  console.log(JSON.stringify({ time: new Date().toISOString(), level: 'info', msg: 'backup written', file: out!.file, encrypted: out!.encrypted, uploaded: out!.uploadedKey, files: Object.keys(out!.manifest.uploads).length, missingFiles: out!.manifest.missingUploads.length, ms: out!.ms }));
  if (!out!.encrypted) console.error('[backup] WARNING: BACKUP_AGE_RECIPIENT is not set, so this backup is NOT encrypted and was NOT sent off the server.');
  if (out!.manifest.missingUploads.length) console.error(`[backup] WARNING: ${out!.manifest.missingUploads.length} file(s) listed in the database were not found in storage (see manifest.missingUploads).`);
}
if (process.argv[1] && /backup\.(ts|js)$/.test(process.argv[1])) cli(process.argv.slice(2)).catch((e) => { console.error(`[${process.argv[2] === 'restore' ? 'restore' : 'backup'}] failed:`, (e as Error).message); process.exit(1); });
