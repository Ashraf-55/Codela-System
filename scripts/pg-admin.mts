// PG_URL=postgres://... npm run db:pg -- backup <new-file.db>     a verified SQLite copy (backup, or the way back to SQLite)
// PG_URL=postgres://... npm run db:pg -- upgrade <new-work.db>    after deploying new code, with the API STOPPED
// PG_URL=postgres://... npm run db:pg -- archive now     ENCRYPTED backup with uploaded files, kept/rotated/uploaded like `npm run backup`
//                                                       (needs BACKUP_AGE_RECIPIENT; `npm run restore` gives back the .db, then db:to-pg)
// Restore = npm run db:to-pg -- <file.db> into an EMPTY PostgreSQL database.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { backupKeep, defaultBackupDir } from '../packages/db/src';
import { createBackup } from '../apps/api/src/backup';
import { loadEnv, REPO_ROOT } from '../apps/api/src/env';
import { s3ConfigFromEnv } from '../apps/api/src/s3';
import { storageFromEnv, useStorage } from '../apps/api/src/uploads';
import { createDb, seedPlatform } from '../packages/db/src';
import { pgToSqlite, upgradePg } from '../packages/db/src/pg-export';
import { ensurePerfIndexes } from '../apps/api/src/perf';

loadEnv();
const [command, file] = process.argv.slice(2);
if (!['backup', 'upgrade', 'archive'].includes(command ?? '') || !file || !process.env.PG_URL) { console.error('Usage: PG_URL=... npm run db:pg -- backup|upgrade <new file> | archive now'); process.exit(2); }
const client = new pg.Client({ connectionString: process.env.PG_URL });
await client.connect();
try {
  if (command === 'archive') {
    const recipient = process.env.BACKUP_AGE_RECIPIENT?.trim();
    if (!recipient) throw new Error('BACKUP_AGE_RECIPIENT is not set: PostgreSQL archives are only written encrypted');
    const uploadDir = process.env.UPLOAD_DIR ? path.resolve(REPO_ROOT, process.env.UPLOAD_DIR) : path.join(REPO_ROOT, 'data', 'uploads');
    useStorage(uploadDir, storageFromEnv(uploadDir));
    const work = mkdtempSync(path.join(tmpdir(), 'codela-pg-')); // the plain copy lives only here and is removed below
    try {
      const dbFile = path.join(work, 'codela.db'); await pgToSqlite(client, dbFile);
      const r = await createBackup({ dbFile, uploadDir, outDir: defaultBackupDir(), keep: backupKeep(), recipient, s3: s3ConfigFromEnv('BACKUP') });
      console.log(`OK: ${r.file} (encrypted)${r.uploadedKey ? `, uploaded as ${r.uploadedKey}` : ', NOT sent off this server (BACKUP_S3_* not set)'}`);
    } finally { rmSync(work, { recursive: true, force: true }); }
  } else if (command === 'backup') {
    const r = await pgToSqlite(client, file);
    console.log(`OK: ${r.tables.reduce((a, t) => a + t.source, 0)} rows in ${file}, every table and business matches.`);
  } else {
    const r = await upgradePg(client, file, (path) => { const db = createDb(path, { migrate: true }); seedPlatform(db); ensurePerfIndexes(db); return db.$client; });
    console.log(`OK: upgraded. The previous data is in schema ${r.previous}; drop it once you are satisfied. ${file} holds a copy too.`);
  }
} finally { await client.end(); }
