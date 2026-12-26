// PG_URL=postgres://... npm run db:pg -- backup <new-file.db>     a verified SQLite copy (backup, or the way back to SQLite)
// PG_URL=postgres://... npm run db:pg -- upgrade <new-work.db>    after deploying new code, with every API instance STOPPED
// PG_URL defaults to DATABASE_URL (.env). The daily ENCRYPTED backup with the uploaded files is `npm run backup`.
// Restore = npm run db:to-pg -- <file.db> into an EMPTY PostgreSQL database.
import pg from 'pg';
import { loadEnv, postgresUrl } from '../apps/api/src/env';
import { createDb, PG_APP_NAME, seedPlatform } from '../packages/db/src';
import { pgToSqlite, upgradePg } from '../packages/db/src/pg-export';
import { ensurePerfIndexes } from '../apps/api/src/perf';

loadEnv();
const [command, file] = process.argv.slice(2); const url = process.env.PG_URL ?? postgresUrl();
if (!['backup', 'upgrade'].includes(command ?? '') || !file || !url) { console.error('Usage: PG_URL=... npm run db:pg -- backup|upgrade <new file>'); process.exit(2); }
const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  if (command === 'backup') {
    const r = await pgToSqlite(client, file);
    console.log(`OK: ${r.tables.reduce((a, t) => a + t.source, 0)} rows in ${file}, every table and business matches.`);
  } else {
    // what a running API saved during the copy would be lost
    const live = (await client.query('select count(*)::int as n from pg_stat_activity where datname = current_database() and application_name = $1', [PG_APP_NAME])).rows[0].n;
    if (live) throw new Error(`The API is still running (${live} connections): stop every instance first. Nothing was changed`);
    const r = await upgradePg(client, file, (path) => { const db = createDb(path, { migrate: true }); seedPlatform(db); ensurePerfIndexes(db); return db.$client; });
    console.log(`OK: upgraded. The previous data is in schema ${r.previous}; drop it once you are satisfied. ${file} holds a copy too.`);
  }
} catch (e) { console.error(`FAILED: ${(e as Error).message}`); process.exitCode = 1; } finally { await client.end(); }
