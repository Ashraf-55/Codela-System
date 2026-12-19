import { and, eq, gt, lte, sql } from 'drizzle-orm';
import type { Options, Store, ClientRateLimitInfo } from 'express-rate-limit';
import { rateLimitHits, type Db } from '@codela/db';
import { runJob } from './jobs';

/**
 * Rate-limiter counters in the database, for more than one API instance (CODELA 2.0 phase 5).
 *
 * express-rate-limit keeps its counters in the memory of one process: with two instances behind the load balancer every
 * limit would quietly double (30 sign-in attempts per 15 minutes per IP becomes 60). With RATE_LIMIT_STORE=database every
 * limiter (global API, sign-in, public forms, the assistant) counts in the `rate_limit_hits` table instead, which all
 * instances share. Unset, the in-memory store stays exactly as before (one instance needs no database write per request).
 *
 * One atomic upsert per hit, written in portable SQL (ON CONFLICT … DO UPDATE with CASE), so it works on SQLite today and on
 * PostgreSQL unchanged. Keys are "<limiter>:<client key>". Expired rows are pruned hourly through runJob (one instance at a time).
 */
export type RateLimitStoreKind = 'memory' | 'database';

export function rateLimitStoreKind(env: NodeJS.ProcessEnv = process.env): RateLimitStoreKind {
  const v = (env.RATE_LIMIT_STORE ?? '').trim().toLowerCase();
  if (v === '' || v === 'memory') return 'memory';
  if (v === 'database') return 'database';
  throw new Error(`RATE_LIMIT_STORE="${env.RATE_LIMIT_STORE}" is not "memory" or "database"`);
}

export class DatabaseRateLimitStore implements Store {
  windowMs = 60_000;
  readonly localKeys = false;
  constructor(private readonly db: Db, readonly prefix: string, private readonly now: () => number = Date.now) {}
  init(options: Options) { this.windowMs = options.windowMs; }
  private key(k: string) { return `${this.prefix}:${k}`; }

  async get(key: string): Promise<ClientRateLimitInfo | undefined> {
    const [r] = await this.db.select().from(rateLimitHits).where(and(eq(rateLimitHits.key, this.key(key)), gt(rateLimitHits.resetAt, this.now())));
    return r ? { totalHits: r.count, resetTime: new Date(r.resetAt) } : undefined;
  }

  async increment(key: string): Promise<ClientRateLimitInfo> {
    const now = this.now(); const reset = now + this.windowMs; const t = rateLimitHits;
    const [r] = await this.db.insert(t).values({ key: this.key(key), count: 1, resetAt: reset }).onConflictDoUpdate({
      target: t.key,
      set: { count: sql`case when ${t.resetAt} <= ${now} then 1 else ${t.count} + 1 end`, resetAt: sql`case when ${t.resetAt} <= ${now} then ${reset} else ${t.resetAt} end` },
    }).returning({ count: t.count, resetAt: t.resetAt });
    return { totalHits: r.count, resetTime: new Date(r.resetAt) };
  }

  async decrement(key: string): Promise<void> {
    await this.db.update(rateLimitHits).set({ count: sql`${rateLimitHits.count} - 1` }).where(and(eq(rateLimitHits.key, this.key(key)), gt(rateLimitHits.count, 0)));
  }

  async resetKey(key: string): Promise<void> {
    await this.db.delete(rateLimitHits).where(eq(rateLimitHits.key, this.key(key)));
  }
}

/** The store a limiter uses: undefined keeps express-rate-limit's own memory store (the default, one instance). */
export function limiterStore(db: Db, name: string, kind: RateLimitStoreKind): Store | undefined {
  return kind === 'database' ? new DatabaseRateLimitStore(db, name) : undefined;
}

/** Expired counters go away hourly; runJob keeps two instances from pruning at once. */
export async function pruneRateLimitHits(db: Db, now = Date.now()): Promise<number> {
  const r = await db.delete(rateLimitHits).where(lte(rateLimitHits.resetAt, now)).returning({ key: rateLimitHits.key });
  return r.length;
}
export function startRateLimitPruner(db: Db, everyMs = 3_600_000) {
  const t = setInterval(() => { void runJob(db, 'ratelimit.prune', () => pruneRateLimitHits(db)); }, everyMs); t.unref?.(); return t;
}
