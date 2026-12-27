import { count } from 'drizzle-orm';
import { pgOf, platformStaff, type Db } from '@codela/db';
import { logLine } from './request-log';
import { createApp } from './app';
import { openDatabase } from './database';
import { loadEnv } from './env';
import { providersFromEnv } from './providers/notify';
import { startOutboxWorker } from './scheduler';
import { startAddOnScheduler } from './addon-lifecycle';
import { ensurePerfIndexes } from './perf';
import { startHoldSweeper } from './realestate';
import { createPlatformStaff } from './platform-admin';
import { rateLimitStoreKind, startRateLimitPruner } from './rate-limit-store';

/** The whole API ready to serve, without listening on a port: server.ts listens, scripts/start-all.mjs serves it inside the website's process. */
export async function buildApi() {
  loadEnv();
  // applies pending migrations, after a copy of the database when one is pending (plan M-3); MIGRATE_ON_START=0 (second and later instances) never migrates
  const { db, name } = await openDatabase();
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
  await (app.locals.ready as Promise<void>);
  return { app, db, name };
}

/** Hosts without a terminal: ADMIN_EMAIL + ADMIN_PASSWORD create the first super admin, only while the platform has no staff at all. */
export async function firstAdmin(db: Db, env: NodeJS.ProcessEnv): Promise<'skipped' | 'exists' | 'created'> {
  const email = env.ADMIN_EMAIL?.trim(), password = env.ADMIN_PASSWORD; if (!email || !password) return 'skipped';
  if ((await db.select({ c: count() }).from(platformStaff))[0]!.c > 0) return 'exists';
  await createPlatformStaff(db, { email, password, name: env.ADMIN_NAME?.trim() || 'Super Admin', role: 'super_admin', department: 'management' });
  return 'created';
}
