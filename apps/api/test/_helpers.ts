import { sql } from 'drizzle-orm';
import request from 'supertest';
import { expect } from 'vitest';
import { createDb, seedPlatform, rawRun, rawGet, rawAll, jsonColumn, records, withTransaction } from '@codela/db';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app';
import { totpAt } from '../src/totp';

// globalRateLimitMax is raised here only: the all-entities isolation sweep makes more than 600 calls a minute as products grow. The limiter itself is tested with its own apps.
export function setup() {
  const db = createDb(':memory:'); seedPlatform(db);
  const app = createApp({ db, secureCookies: false, authRateLimitMax: 1000, publicFormRateLimitMax: 1000, globalRateLimitMax: 1_000_000, rootDomain: 'codela.test', uploadDir: mkdtempSync(path.join(tmpdir(), 'codela-up-')) });
  return { db, app };
}
export async function tenantClient(app: ReturnType<typeof createApp>, slug: string, productSlug: string) {
  const agent = request.agent(app);
  const r = await agent.post('/api/v1/auth/register-business').send({ businessName: `Biz ${slug}`, slug, productSlug, name: 'Owner', email: `o@${slug}.test`, password: 'Str0ng-Pass!1' });
  expect(r.status).toBe(201);
  const csrf = r.body.data.csrfToken as string; const base = '/api/v1/tenant/p';
  const w = (m: 'post' | 'patch' | 'delete', u: string, b?: object) => agent[m](u).set('x-csrf-token', csrf).send(b ?? {});
  return { agent, csrf, tenantId: r.body.data.tenant.id as string,
    list: (e: string, qs = '') => agent.get(`${base}/${e}${qs}`), get: (e: string, id: string) => agent.get(`${base}/${e}/${id}`),
    create: (e: string, b: object) => w('post', `${base}/${e}`, b), patch: (e: string, id: string, b: object) => w('patch', `${base}/${e}/${id}`, b), del: (e: string, id: string) => w('delete', `${base}/${e}/${id}`),
    post: (u: string, b?: object) => w('post', u, b), kpis: async () => (await agent.get('/api/v1/tenant/dashboard')).body.data.kpis as Record<string, number>,
    report: async (k: string) => (await agent.get(`/api/v1/tenant/reports/${k}`)).body.data as { key: string; value: number }[],
    search: async (q: string) => (await agent.get(`/api/v1/search?q=${encodeURIComponent(q)}`)).body.data as { entityType: string; title: string }[] };
}
export type TC = Awaited<ReturnType<typeof tenantClient>>;
/** Moves a test business to a higher plan of its own product, as an upgrade would: for fixtures that need more branches than Starter's one (plan limits, audit H-2). */
export async function onTier(db: ReturnType<typeof createDb>, t: { tenantId: string }, tier: 'professional' | 'business') {
  (await rawRun(db, sql`update subscriptions set plan_id = (select p2.id from plans p2 where p2.tier = ${tier} and p2.product_slug = (select p1.product_slug from plans p1 where p1.id = subscriptions.plan_id)) where tenant_id = ${t.tenantId}`));
}
export async function employeeAgent(app: ReturnType<typeof createApp>, owner: TC, slug: string) {
  await owner.post('/api/v1/tenant/employees', { name: 'Emp', email: `emp@${slug}.test`, password: 'Emp-Pass-1234!', role: 'employee' });
  const agent = request.agent(app); const l = await agent.post('/api/v1/auth/login').send({ email: `emp@${slug}.test`, password: 'Emp-Pass-1234!' });
  return { agent, csrf: l.body.data.csrfToken as string };
}

/** P1-3: platform staff must use two-step sign-in. Test staff are created with this secret ({ totpSecret: STAFF_TOTP }) and sign in with staffOtp(). */
export const STAFF_TOTP = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
export const staffOtp = () => totpAt(STAFF_TOTP, Math.floor(Date.now() / 30_000));

/** The date `n` days from today as a business sees it (tenant timezone, default Africa/Cairo), YYYY-MM-DD.
 *  The server works in the tenant's local day, so tests must too: a UTC date is a different day between 22:00 and 24:00 UTC. */
export function localDay(n = 0, tz = 'Africa/Cairo'): string {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  return new Date(Date.parse(`${today}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

type AnyDb = ReturnType<typeof createDb>;
/** Row count of a table, on either database. */
export async function countRows(db: AnyDb, table: string): Promise<number> {
  return Number((await rawGet<{ c: number | string }>(db, sql.raw(`select count(*) as c from ${table}`))).c);
}
/** Sets keys inside a JSON column (as SQLite json_set does: existing keys keep their place, new keys go last), on either database. */
export async function setJson(db: AnyDb, table: 'plans' | 'records', column: 'limits' | 'data', patch: Record<string, unknown>, id?: string) {
  const rows = await rawAll<{ id: string; v: unknown }>(db, sql`select id, ${sql.identifier(column)} as v from ${sql.identifier(table)} ${id ? sql`where id = ${id}` : sql``}`);
  for (const r of rows) await rawRun(db, sql`update ${sql.identifier(table)} set ${sql.identifier(column)} = ${JSON.stringify({ ...(jsonColumn(r.v) as object), ...patch })} where id = ${r.id}`);
}
/** Test data in bulk: n records in one transaction, 500 rows per statement (one round trip per chunk on PostgreSQL). */
export async function insertRecords(db: AnyDb, n: number, row: (i: number) => typeof records.$inferInsert) {
  await withTransaction(db, async () => { for (let i = 0; i < n; i += 500) await db.insert(records).values(Array.from({ length: Math.min(500, n - i) }, (_, k) => row(i + k))); });
}
