import { MigrationsPendingError, pgOf, PreMigrationBackupError, type Db } from '@codela/db';
import { logLine } from './request-log';
import { createApp } from './app';
import { openDatabase } from './database';
import { loadEnv } from './env';
import { providersFromEnv } from './providers/notify';
import { startOutboxWorker } from './scheduler';
import { installCrashHandlers } from './monitoring';
import { startAddOnScheduler } from './addon-lifecycle';
import { ensurePerfIndexes } from './perf';
import { startHoldSweeper } from './realestate';
import { rateLimitStoreKind, startRateLimitPruner } from './rate-limit-store';

loadEnv();
installCrashHandlers();
const port = Number(process.env.PORT ?? 4000);
async function main() {
let db: Db; let name: string;
// applies pending migrations, after a copy of the database when one is pending (plan M-3); MIGRATE_ON_START=0 (second and later instances) never migrates
try { ({ db, name } = await openDatabase()); }
catch (e) {
  if (e instanceof MigrationsPendingError) { logLine({ level: 'warn', msg: `API not started yet: ${e.message}` }); process.exit(75); } // EX_TEMPFAIL: the service manager starts it again
  if (e instanceof PreMigrationBackupError) { logLine({ level: 'fatal', msg: `API not started: ${e.message}` }); process.exit(1); }
  throw e;
}
if (!pgOf(db)) {
  if (process.env.NODE_ENV === 'production') logLine({ level: 'warn', msg: 'running on SQLite: production is meant to run on PostgreSQL, set DATABASE_URL (docs/PRODUCTION.md 3b)' });
  const raw = db.$client;
  logLine({ level: 'info', msg: 'performance indexes ready', count: ensurePerfIndexes(db) });
  raw.pragma('optimize');
  setInterval(() => raw.pragma('optimize'), 6 * 3600 * 1000).unref(); // refresh query-planner statistics (cheap, only does work when needed)
}
const providers = providersFromEnv();
startOutboxWorker(db, providers);
startAddOnScheduler(db);     // monthly add-on renewals / expiry (hourly, idempotent)
startHoldSweeper(db);        // real estate: unit holds whose time is up go back on sale (every 5 minutes)
if (rateLimitStoreKind() === 'database') startRateLimitPruner(db); // phase 5: shared rate-limit counters, expired ones pruned hourly
// E2E / load-test only: raise the per-IP auth + public-form limiters (ignored in production, so the real protection can never be loosened there)
const relax = process.env.NODE_ENV !== 'production' && process.env.E2E_RELAX_RATE_LIMITS === '1' ? { authRateLimitMax: 10_000, publicFormRateLimitMax: 10_000, globalRateLimitMax: 100_000 } : {};
const app = createApp({ db, providers, ...relax });
(app.locals.ready as Promise<void>).then(() => app.listen(port, () => logLine({ level: 'info', msg: 'listening', port, db: name })), (e: unknown) => {
  logLine({ level: 'error', msg: 'startup failed', error: String(e instanceof Error ? e.message : e).slice(0, 300) }); process.exit(1);
});
}
main().catch((e: unknown) => { logLine({ level: 'fatal', msg: 'API not started', error: String(e instanceof Error ? e.message : e).slice(0, 300) }); process.exit(1); });
