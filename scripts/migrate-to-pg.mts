// Usage: PG_URL=postgres://user:pass@host/db npm run db:to-pg -- data/codela.db [--verify-only]
// The SQLite file is opened read-only and is never changed. The PostgreSQL database must be empty.
import Database from 'better-sqlite3';
import pg from 'pg';
import { migrateToPg, verifyCopy } from '../packages/db/src/pg-migrate';

const [file, flag] = process.argv.slice(2);
if (!file || !process.env.PG_URL) { console.error('Usage: PG_URL=... npm run db:to-pg -- <sqlite file> [--verify-only]'); process.exit(2); }
const src = new Database(file, { readonly: true, fileMustExist: true });
const client = new pg.Client({ connectionString: process.env.PG_URL });
await client.connect();
try {
  const report = await (flag === '--verify-only' ? verifyCopy : migrateToPg)(src, client);
  for (const t of report.tables.filter((x) => x.source || x.target || !x.match)) console.log(`${t.match ? 'ok ' : 'BAD'} ${t.name}: ${t.source} -> ${t.target}`);
  console.log('Not migrated (SQLite only):', report.notMigrated.join(', ') || 'nothing');
  console.log(report.ok ? 'OK: every table and every business matches.' : 'MISMATCH: do not switch over.');
  process.exitCode = report.ok ? 0 : 1;
} finally { await client.end(); src.close(); }
