import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { closeDb, createDb, DIALECT, MigrationsPendingError, rateLimitHits, seedPlatform } from '@codela/db';
import { createApp } from '../src/app';
import { DatabaseRateLimitStore, pruneRateLimitHits, rateLimitStoreKind } from '../src/rate-limit-store';

// Phase 5, more than one API instance: the rate limiters can count in the database (RATE_LIMIT_STORE=database) so two instances
// share one limit, and only the instance that migrates may start while a migration is pending (MIGRATE_ON_START=0 for the others).

const tmpFile = () => path.join(mkdtempSync(path.join(tmpdir(), 'codela-rl-')), 'db.sqlite');
const opts = { windowMs: 60_000 } as Parameters<DatabaseRateLimitStore['init']>[0];

describe('database rate-limit store', () => {
  it('counts hits per limiter and client, starts a new window when the old one has passed, decrements and resets', async () => {
    const db = createDb(':memory:'); let now = 1_000_000;
    const a = new DatabaseRateLimitStore(db, 'auth', () => now); a.init(opts);
    const other = new DatabaseRateLimitStore(db, 'form', () => now); other.init(opts);
    expect((await a.increment('1.2.3.4')).totalHits).toBe(1);
    const second = await a.increment('1.2.3.4'); expect(second.totalHits).toBe(2); expect(second.resetTime!.getTime()).toBe(1_060_000);
    expect((await a.increment('5.6.7.8')).totalHits).toBe(1); // another client
    expect((await other.increment('1.2.3.4')).totalHits).toBe(1); // another limiter
    await a.decrement('1.2.3.4'); expect((await a.get('1.2.3.4'))?.totalHits).toBe(1);
    now += 60_000; // the window is over: the next hit starts again at 1 with a new reset time
    expect(await a.get('1.2.3.4')).toBeUndefined();
    const fresh = await a.increment('1.2.3.4'); expect(fresh.totalHits).toBe(1); expect(fresh.resetTime!.getTime()).toBe(1_120_000);
    await a.resetKey('1.2.3.4'); expect(await a.get('1.2.3.4')).toBeUndefined();
    expect(await pruneRateLimitHits(db, now)).toBe(2); // 5.6.7.8 and form:1.2.3.4 have expired
    expect(await db.select().from(rateLimitHits)).toEqual([]);
  });

  it('two connections to one database (two instances) share one counter', async () => {
    const file = tmpFile(); const d1 = createDb(file); const d2 = createDb(file);
    const s1 = new DatabaseRateLimitStore(d1, 'auth'); const s2 = new DatabaseRateLimitStore(d2, 'auth'); s1.init(opts); s2.init(opts);
    const hits: number[] = [];
    for (let i = 0; i < 6; i++) hits.push((await (i % 2 ? s2 : s1).increment('9.9.9.9')).totalHits);
    expect(hits).toEqual([1, 2, 3, 4, 5, 6]);
    await closeDb(d1); await closeDb(d2);
  });

  it('RATE_LIMIT_STORE: unset or memory keeps the in-memory store, database shares it, anything else stops the start', () => {
    expect(rateLimitStoreKind({})).toBe('memory'); expect(rateLimitStoreKind({ RATE_LIMIT_STORE: 'memory' })).toBe('memory');
    expect(rateLimitStoreKind({ RATE_LIMIT_STORE: 'Database' })).toBe('database');
    expect(() => rateLimitStoreKind({ RATE_LIMIT_STORE: 'redis' })).toThrow(/not "memory" or "database"/);
  });
});

describe('two API instances on one database', () => {
  const twoApps = (kind: 'memory' | 'database') => {
    const file = tmpFile(); const d1 = createDb(file); seedPlatform(d1); const d2 = createDb(file);
    const mk = (db: typeof d1) => createApp({ db, secureCookies: false, authRateLimitMax: 4, globalRateLimitMax: 1_000_000, publicFormRateLimitMax: 1000, rateLimitStore: kind, uploadDir: mkdtempSync(path.join(tmpdir(), 'codela-up-')) });
    return { a: mk(d1), b: mk(d2), close: async () => { await closeDb(d1); await closeDb(d2); } };
  };
  const wrongLogin = (app: ReturnType<typeof createApp>) => request(app).post('/api/v1/auth/login').send({ email: 'nobody@nowhere.test', password: 'Wrong-Pass-1!' });

  it('database store: the sign-in limit holds across both instances (4 attempts in total, not 4 each)', async () => {
    const { a, b, close } = twoApps('database');
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) codes.push((await wrongLogin(i % 2 ? b : a)).status);
    expect(codes.slice(0, 4).every((c) => c === 401 || c === 400)).toBe(true);
    expect(codes.slice(4)).toEqual([429, 429]);
    await close();
  });

  it('memory store (one instance, the default): each process counts only its own, as before', async () => {
    const { a, b, close } = twoApps('memory');
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) codes.push((await wrongLogin(i % 2 ? b : a)).status);
    expect(codes).not.toContain(429); // 3 per instance, under each instance's 4: this is why more than one instance needs the database store
    await close();
  });

  it('a session created on one instance is valid on the other (sessions live in the database)', async () => {
    const { a, b, close } = twoApps('database');
    const r = await request(a).post('/api/v1/auth/register-business').send({ businessName: 'Two Co', slug: 'twoco', productSlug: 'business', name: 'Owner', email: 'o@twoco.test', password: 'Str0ng-Pass!1' });
    expect(r.status).toBe(201);
    const cookie = r.headers['set-cookie'] as unknown as string[];
    const me = await request(b).get('/api/v1/auth/me').set('Cookie', cookie);
    expect(me.status).toBe(200); expect(me.body.data.user.email).toBe('o@twoco.test');
    const out = await request(b).post('/api/v1/auth/logout').set('Cookie', cookie).set('x-csrf-token', r.body.data.csrfToken);
    expect(out.status).toBeLessThan(300);
    expect((await request(a).get('/api/v1/auth/me').set('Cookie', cookie)).status).toBe(401); // signed out on B = signed out on A
    await close();
  });
});

describe('only one instance migrates', () => {
  // PostgreSQL finds a pending migration at the first query, not in createDb(): multi-instance.test.ts checks the exit code there
  it.skipIf(DIALECT === 'pg')('MIGRATE_ON_START=0 refuses to start while a migration is pending, and starts once it is applied', async () => {
    const file = tmpFile();
    expect(() => createDb(file, { migrate: false })).toThrow(MigrationsPendingError);
    await closeDb(createDb(file)); // the migrating instance
    const db = createDb(file, { migrate: false }); expect(await db.select().from(rateLimitHits)).toEqual([]); await closeDb(db);
  });
});
