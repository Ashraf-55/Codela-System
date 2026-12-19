// Restore drill (plan M-2): the real commands, end to end, on a fresh demo database. Run weekly in CI (.github/workflows/restore-drill.yml)
// and by hand before going live:   npx tsx scripts/restore-drill.mts
//   1. seed:demo into a new database, plus a few uploaded files through the API's own storage layer
//   2. npm run backup  (encrypted to a throw-away age key; sent to BACKUP_S3_* too when those are set, e.g. the S3 server CI starts)
//   3. when the archive went to S3, it is downloaded back from the bucket and that copy is the one restored
//   4. npm run restore -- <archive> <new.db> --uploads <new folder> --identity <key file>
//   5. every table and every tenant has the same rows, every file the same bytes, and the age CLI (when installed) can decrypt the archive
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
const d = new Database(DB); const tenants = d.prepare("select id from tenants order by slug limit 3").all() as { id: string }[];
tenants.forEach((t, i) => { const body = Buffer.from(`%PDF-1.7\n% drill file ${i}\n`); const key = `${createHash('md5').update(String(i)).digest('hex')}.pdf`; mkdirSync(path.join(UP, t.id), { recursive: true }); writeFileSync(path.join(UP, t.id, key), body);
  d.prepare("insert into files (id, tenant_id, purpose, original_name, mime, size, sha256, storage_key, visibility) values (?, ?, 'document', 'drill.pdf', 'application/pdf', ?, ?, ?, 'private')").run(crypto.randomUUID(), t.id, body.length, createHash('sha256').update(body).digest('hex'), key); });
d.close();
const before = databaseCounts(DB);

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
