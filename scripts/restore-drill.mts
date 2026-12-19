// Restore drill (plan M-2): the real commands, end to end, on a fresh demo database. Run weekly in CI (.github/workflows/restore-drill.yml)
// and by hand before going live:   npx tsx scripts/restore-drill.mts
//   1. seed:demo into a new database, plus a few uploaded files through the API's own storage layer
//   2. npm run backup  (encrypted to a throw-away age key; sent to BACKUP_S3_* too when those are set, e.g. the S3 server CI starts)
//   3. when the archive went to S3, it is downloaded back from the bucket and that copy is the one restored
//   4. npm run restore -- <archive> <new.db> --uploads <new folder> --identity <key file>
//   5. every table and every tenant has the same rows, every file the same bytes, and the age CLI (when installed) can decrypt the archive
// Disaster-recovery drill:   npm run dr:drill   (the same steps, then:)
//   6. the server is gone: a NEW API process starts from the restored database and uploads folder only (another port, another folder),
//      answers its health check, every demo business's owner signs in, and a restored file downloads through the API with the same bytes
//   7. a change made after the backup is NOT in the restored copy (that is the data a disaster loses: at most one backup interval)
//   8. prints and writes the measured recovery time (restore start -> API serving sign-ins) and the age of the restored data (JSON report)
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateX25519Identity, identityToRecipient } from 'age-encryption';
import Database from 'better-sqlite3';
import { databaseCounts } from '../apps/api/src/backup';
import { getObject, s3ConfigFromEnv } from '../apps/api/src/s3';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const W = mkdtempSync(path.join(tmpdir(), 'codela-drill-')); const DB = path.join(W, 'live.db'); const UP = path.join(W, 'uploads'); const OUT = path.join(W, 'backups');
const fail = (m: string): never => { console.error(`restore drill: FAILED: ${m}`); process.exit(1); };
const run = (args: string[], env: Record<string, string>) => { const r = spawnSync('npm', args, { cwd: ROOT, env: { ...process.env, ...env }, encoding: 'utf8' }); if (r.status !== 0) fail(`npm ${args.join(' ')}\n${r.stdout}\n${r.stderr}`); return r.stdout; };
const sha = (f: string) => createHash('sha256').update(readFileSync(f)).digest('hex');
const filesUnder = (d: string) => readdirSync(d, { recursive: true }).map(String).filter((f) => statSync(path.join(d, f)).isFile()).sort();

console.log(`restore drill in ${W}`);
run(['run', 'seed:demo'], { DATABASE_FILE: DB, NODE_ENV: 'development' });
// a few uploaded files, registered exactly as the API registers them (files rows + bytes under <tenant>/<key>)
const DR = process.argv.includes('--dr');
const d = new Database(DB); const tenants = d.prepare("select id, slug from tenants order by slug limit 3").all() as { id: string; slug: string }[];
tenants.forEach((t, i) => { const body = Buffer.from(`%PDF-1.7\n% drill file ${i}\n`); const key = `${createHash('md5').update(String(i)).digest('hex')}.pdf`; mkdirSync(path.join(UP, t.id), { recursive: true }); writeFileSync(path.join(UP, t.id, key), body);
  d.prepare("insert into files (id, tenant_id, purpose, original_name, mime, size, sha256, storage_key, visibility) values (?, ?, 'document', 'drill.pdf', 'application/pdf', ?, ?, ?, 'private')").run(crypto.randomUUID(), t.id, body.length, createHash('sha256').update(body).digest('hex'), key); });
d.close();
const before = databaseCounts(DB);

const backupAt = Date.now();
const id = await generateX25519Identity(); const rcpt = await identityToRecipient(id); const keyFile = path.join(W, 'drill-key.txt'); writeFileSync(keyFile, `${id}\n`, { mode: 0o600 });
const s3 = s3ConfigFromEnv('BACKUP');
run(['run', 'backup'], { DATABASE_FILE: DB, UPLOAD_DIR: UP, BACKUP_DIR: OUT, BACKUP_AGE_RECIPIENT: rcpt });
const archives = readdirSync(OUT).filter((f) => f.endsWith('.tar.age')); if (archives.length !== 1) fail(`expected one archive, found ${archives.join(', ')}`);
let archive = path.join(OUT, archives[0]);
if (s3) { // restore the copy that is in the bucket, not the local one
  const r = await getObject(s3, archives[0]); const remote = path.join(W, `remote-${archives[0]}`); writeFileSync(remote, Buffer.from(await r.arrayBuffer()));
  if (sha(remote) !== sha(archive)) fail('the copy in the bucket differs from the local archive');
  archive = remote; console.log(`downloaded ${s3.prefix}${archives[0]} from ${s3.endpoint}/${s3.bucket}`);
}
if (DR) { const l = new Database(DB); l.prepare("insert into audit_logs (id, action, meta) values (?, 'dr.after_backup', '{}')").run('dr-marker-after-backup'); l.close(); } // written after the backup: lost in a disaster
const restoreStart = Date.now();
const NEWDB = path.join(W, 'restored', 'codela.db'); const NEWUP = path.join(W, 'restored', 'uploads');
run(['run', 'restore', '--', archive, NEWDB, '--uploads', NEWUP, '--identity', keyFile], {});
// the backup's own job_runs row ("running") is in the snapshot by design; every other table must match the database as it was before the backup
const strip = (c: ReturnType<typeof databaseCounts>) => JSON.stringify({ ...c, tables: { ...c.tables, job_runs: 0 } });
const after = databaseCounts(NEWDB);
if (after.tables.job_runs !== (before.tables.job_runs ?? 0) + 1) fail('the backup run is not recorded in job_runs');
if (strip(after) !== strip(before)) fail(`row counts differ after restore\nbefore ${JSON.stringify(before.tables)}\nafter  ${JSON.stringify(after.tables)}`);
const a = filesUnder(UP); const b = filesUnder(NEWUP);
if (JSON.stringify(a) !== JSON.stringify(b) || a.some((f) => sha(path.join(UP, f)) !== sha(path.join(NEWUP, f)))) fail('uploaded files differ after restore');
if (spawnSync('age', ['--version']).status === 0) { const r = spawnSync('age', ['-d', '-i', keyFile, '-o', path.join(W, 'plain.tar'), archive]); if (r.status !== 0) fail(`age CLI could not decrypt: ${r.stderr}`); console.log('age CLI decrypts the archive'); }
console.log(`restore drill: OK (${Object.values(before.tables).reduce((x, y) => x + y, 0)} rows in ${Object.keys(before.tables).length} tables, ${Object.keys(before.tenants).length} tenants, ${a.length} files)`);

if (DR) {
  const { spawn } = await import('node:child_process'); const { createServer } = await import('node:net');
  const port = await new Promise<number>((r) => { const sv = createServer(); sv.listen(0, '127.0.0.1', () => { const p = (sv.address() as { port: number }).port; sv.close(() => r(p)); }); });
  const restored = new Database(NEWDB, { readonly: true });
  if (restored.prepare("select 1 from audit_logs where id = 'dr-marker-after-backup'").get()) fail('a change made after the backup is in the restored copy');
  const sample = restored.prepare("select f.id, f.tenant_id as t, f.storage_key as k, t.slug from files f join tenants t on t.id = f.tenant_id where f.original_name = 'drill.pdf' order by t.slug limit 1").get() as { id: string; t: string; k: string; slug: string };
  const slugs = (restored.prepare("select slug from tenants where slug like 'demo-%' order by slug").all() as { slug: string }[]).map((x) => x.slug); restored.close();
  if (!sample || slugs.length === 0) fail("the restored copy has no demo business or no drill file to check");
  const api = spawn(process.execPath, ['--import', 'tsx', path.join(ROOT, 'apps/api/src/server.ts')], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, NODE_ENV: 'development', PORT: String(port), DATABASE_FILE: NEWDB, UPLOAD_DIR: NEWUP, BACKUP_DIR: path.join(W, 'restored', 'premigrate'), MIGRATE_ON_START: '1', E2E_RELAX_RATE_LIMITS: '1', SECRETS_KEY: process.env.SECRETS_KEY ?? 'dr-drill-only-secrets-key-not-for-production' } });
  const log: string[] = []; api.stdout!.on('data', (x) => log.push(String(x))); api.stderr!.on('data', (x) => log.push(String(x)));
  const stop = (m?: string) => { api.kill('SIGTERM'); if (m) fail(`${m}\n${log.join('').slice(-3000)}`); };
  const B = `http://127.0.0.1:${port}/api/v1`;
  let upAt = 0; for (let i = 0; i < 240 && !upAt; i++) { try { if ((await fetch(`${B}/health`)).ok) upAt = Date.now(); } catch { /* starting */ } if (!upAt) { if (api.exitCode !== null) stop('the API did not start on the restored copy'); await new Promise((r) => setTimeout(r, 250)); } }
  if (!upAt) stop('the API did not answer on the restored copy');
  const PASSWORD = process.env.DEMO_PASSWORD ?? 'Demo-Pass-2026!';
  const signIn = async (slug: string) => { const r = await fetch(`${B}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: `${slug}@demo.local`, password: PASSWORD }) }); if (r.status !== 200) stop(`${slug}: sign-in on the restored copy answered ${r.status}`); return r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; '); };
  for (const slug of slugs) await signIn(slug);
  const servingAt = Date.now();
  const cookie = await signIn(sample.slug); const f = await fetch(`${B}/tenant/files/${sample.id}`, { headers: { cookie } });
  if (f.status !== 200) stop(`the restored file answered ${f.status}`);
  const got = createHash('sha256').update(Buffer.from(await f.arrayBuffer())).digest('hex');
  if (got !== sha(path.join(UP, sample.t, sample.k))) stop('the file served from the restored copy has different bytes');
  stop();
  const report = { drill: 'disaster recovery', at: new Date().toISOString(), restoredFrom: s3 ? 'S3 bucket copy' : 'local archive', businessesSignedIn: slugs.length,
    fileServed: true, changeAfterBackupLost: true, recoveryTimeSeconds: Math.round((servingAt - restoreStart) / 100) / 10, restoredDataAgeSeconds: Math.round((restoreStart - backupAt) / 100) / 10,
    note: 'Measured on this machine with the demo data. Production: recovery time grows with the database and uploads size and the download from the bucket; data loss is at most one backup interval (codela-backup.timer: daily) unless backups run more often.' };
  const reportFile = process.env.DR_REPORT ?? path.join(W, 'dr-report.json'); writeFileSync(reportFile, JSON.stringify(report, null, 2));
  console.log(`DR drill: OK — new API on the restored copy, ${slugs.length} businesses signed in, a restored file served with the same bytes, the change after the backup is gone`);
  console.log(`DR drill: recovery time ${report.recoveryTimeSeconds} s (restore start -> sign-ins served), restored data age ${report.restoredDataAgeSeconds} s; report ${reportFile}`);
}
