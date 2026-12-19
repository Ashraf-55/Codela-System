import { createDb, isPg, seedPlatform, PreMigrationBackupError, type Db } from '@codela/db';
import { logLine } from './request-log';
import { createApp } from './app';
import { databaseFile, loadEnv } from './env';
import { providersFromEnv } from './providers/notify';
import { startOutboxWorker } from './scheduler';
import { installCrashHandlers } from './monitoring';
import { startAddOnScheduler } from './addon-lifecycle';
import { ensurePerfIndexes } from './perf';
import { startHoldSweeper } from './realestate';

loadEnv();
installCrashHandlers();
const port = Number(process.env.PORT ?? 4000);
const file = databaseFile();
let db: Db;
try { db = createDb(file); }  // applies pending migrations, after a copy of the database when one is pending (plan M-3)
catch (e) {
  if (e instanceof PreMigrationBackupError) { logLine({ level: 'fatal', msg: `API not started: ${e.message}`, db: file }); process.exit(1); }
  throw e;
}
seedPlatform(db);            // idempotent: never overwrites admin edits
logLine({ level: 'info', msg: 'performance indexes ready', count: ensurePerfIndexes(db) });
if (!isPg(db)) { // SQLite: refresh query-planner statistics (cheap, only does work when needed); PostgreSQL's autovacuum does this itself
  db.$client.pragma('optimize');
  setInterval(() => db.$client.pragma('optimize'), 6 * 3600 * 1000).unref();
}
const providers = providersFromEnv();
startOutboxWorker(db, providers);
startAddOnScheduler(db);     // monthly add-on renewals / expiry (hourly, idempotent)
startHoldSweeper(db);        // real estate: unit holds whose time is up go back on sale (every 5 minutes)
// E2E / load-test only: raise the per-IP auth + public-form limiters (ignored in production, so the real protection can never be loosened there)
const relax = process.env.NODE_ENV !== 'production' && process.env.E2E_RELAX_RATE_LIMITS === '1' ? { authRateLimitMax: 10_000, publicFormRateLimitMax: 10_000, globalRateLimitMax: 100_000 } : {};
const app = createApp({ db, providers, ...relax });
(app.locals.ready as Promise<void>).then(() => app.listen(port, () => logLine({ level: 'info', msg: 'listening', port, db: file })), (e: unknown) => {
  logLine({ level: 'error', msg: 'startup failed', error: String(e instanceof Error ? e.message : e).slice(0, 300) }); process.exit(1);
});
