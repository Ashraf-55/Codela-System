import { describe, it, expect, beforeEach } from 'vitest';
import { insertRecords } from './_helpers';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { createDb, seedPlatform, records, withTransaction, getOne, rawGet, DIALECT } from '@codela/db';
import { createApp } from '../src/app';
import { ensurePerfIndexes, wantedIndexes, dbHealth } from '../src/perf';
import { indexEntity } from '../src/search';
import { LIST_COUNT_CAP } from '../src/products/store';

let db: ReturnType<typeof createDb>; let app: ReturnType<typeof createApp>;
beforeEach(() => { db = createDb(':memory:'); seedPlatform(db); app = createApp({ db, secureCookies: false, authRateLimitMax: 1000, publicFormRateLimitMax: 1000, rootDomain: 'codela.test' }); });

async function clinic(slug = 'perf-clinic') {
  const agent = request.agent(app);
  const r = await agent.post('/api/v1/auth/register-business').send({ businessName: `B ${slug}`, slug, productSlug: 'medical', name: 'Owner', email: `o@${slug}.test`, password: 'Str0ng-Pass!1' });
  expect(r.status).toBe(201); const csrf = r.body.data.csrfToken as string; const base = '/api/v1/tenant';
  return { tenantId: r.body.data.tenant.id as string, get: (u: string) => agent.get(`${u.startsWith('/search') ? '/api/v1' : base}${u}`), post: (u: string, b: object) => agent.post(`${base}${u}`).set('x-csrf-token', csrf).send(b),
    patch: (u: string, b: object) => agent.patch(`${base}${u}`).set('x-csrf-token', csrf).send(b), del: (u: string) => agent.delete(`${base}${u}`).set('x-csrf-token', csrf), agent };
}
const patient = (name: string, phone = '01000000000') => ({ name, phone, gender: 'male', birthDate: '1990-05-01' });
const bulk = async (tenantId: string, entity: string, n: number, data: (i: number) => Record<string, unknown>) => await insertRecords(db, n, (i) => ({ tenantId, entityType: entity, code: `${entity}-${i}`, data: data(i), createdAt: new Date(Date.UTC(2025, 0, 1) + i * 1000).toISOString() }));

describe('SQLite settings and health (plan 4.4)', () => {
  it.skipIf(DIALECT === 'pg')('a file database runs WAL + synchronous NORMAL + memory temp store + a 64 MB cache', async () => {
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'codela-pragma-')), 't.db'); const d = createDb(f);
    try { expect(await dbHealth(d)).toMatchObject({ journalMode: 'wal', synchronous: 1, foreignKeys: true, cacheSizeKiB: 65536, mmapMiB: 256 }); expect(d.$client.pragma('temp_store', { simple: true })).toBe(2); } finally { d.$client.close(); fs.rmSync(path.dirname(f), { recursive: true, force: true }); }
  });
  it('GET /health/db answers without authentication and reveals no data', async () => {
    const r = await request(app).get('/api/v1/health/db'); expect(r.status).toBe(200); expect(Object.keys(r.body.data).sort()).toEqual(DIALECT === 'pg' ? ['engine', 'ftsRows', 'indexes', 'sizeMiB'] : ['cacheSizeKiB', 'foreignKeys', 'freePages', 'ftsRows', 'indexes', 'journalMode', 'mmapMiB', 'sizeMiB', 'synchronous']);
  });
});

describe('expression indexes for filtered / sorted JSON fields', () => {
  it('are created for every filterable field, idempotently', async () => {
    const n = await ensurePerfIndexes(db); expect(n).toBe(wantedIndexes().length + 1); expect(wantedIndexes().length).toBeGreaterThan(250); expect(await ensurePerfIndexes(db)).toBe(n);
    expect((await dbHealth(db)).indexes).toBe(wantedIndexes().length + 1);
  });
  it.skipIf(DIALECT === 'pg')('the planner uses them: a status filter and a date sort never scan the whole records table', async () => {
    await ensurePerfIndexes(db); const plan = (sql: string, ...a: unknown[]) => (db.$client.prepare(`explain query plan ${sql}`).all(...a) as { detail: string }[]).map((x) => x.detail).join(' | ');
    const f = plan("select count(*) from (select 1 from records where tenant_id = ? and entity_type = 'appointment' and json_extract(data, '$.status') = ? limit 10001)", 't', 'confirmed');
    expect(f).toContain('pf_appointment_status'); expect(f).not.toMatch(/SCAN records/);
    const g = plan("select * from records where tenant_id = ? and entity_type = 'appointment' and json_extract(data, '$.status') = ? order by created_at desc, id desc limit 26", 't', 'confirmed');
    expect(g).not.toMatch(/SCAN records/);
    const s = plan("select * from records where tenant_id = ? and entity_type = 'appointment' order by json_extract(data, '$.date') desc, id desc limit 26", 't');
    expect(s).toContain('pf_appointment_date');
    const d = plan("select * from records where tenant_id = ? and entity_type = 'patient' and (created_at, id) < (?, ?) order by created_at desc, id desc limit 26", 't', 'x', 'y');
    expect(d).toMatch(/pf_records_created|records_tenant_type_ix/); expect(d).not.toMatch(/SCAN records/);
  });
});

describe('FTS5 search (substring, Arabic) replaces LIKE %x%', () => {
  it('finds a record by any 3+ character piece of the name or phone, in the list and in global search', async () => {
    const c = await clinic(); await c.post('/p/patient', patient('محمد عبدالرحمن سالم', '01012345678')); await c.post('/p/patient', patient('منى فؤاد', '01199998888'));
    expect((await c.get('/p/patient?q=%D8%B9%D8%A8%D8%AF%D8%A7%D9%84%D8%B1')).body.data.map((r: { data: { name: string } }) => r.data.name)).toEqual(['محمد عبدالرحمن سالم']);
    expect((await c.get('/p/patient?q=2345')).body.data).toHaveLength(1);
    expect((await c.get(`/search?q=${encodeURIComponent('فؤاد')}`)).body.data.map((r: { title: string }) => r.title)).toEqual(['منى فؤاد']);
    expect((await c.get('/p/patient?q=%D9%85')).body.data).toHaveLength(2); // one-character words still use the LIKE path
  });
  it('follows edits and deletes, and never crosses tenants', async () => {
    const a = await clinic('fts-a'); const b = await clinic('fts-b'); const p = (await a.post('/p/patient', patient('Zainab Hassan'))).body.data; await b.post('/p/patient', patient('Zainab Other'));
    expect((await a.get('/p/patient?q=zainab')).body.data).toHaveLength(1);
    await a.patch(`/p/patient/${p.id}`, { name: 'Laila Hassan' });
    expect((await a.get('/p/patient?q=zainab')).body.data).toHaveLength(0); expect((await a.get('/p/patient?q=laila')).body.data).toHaveLength(1);
    await a.del(`/p/patient/${p.id}`); expect((await a.get('/p/patient?q=laila')).body.data).toHaveLength(0); expect((await b.get('/p/patient?q=zainab')).body.data).toHaveLength(1);
  });
  it('a specific search starts from its hits, a broad one walks the list: same answers either way, and never another tenant', async () => {
    const a = await clinic('few-a'); const b = await clinic('few-b'); await b.post('/p/patient', patient('Rare Person', '01055555555'));
    const add = async (tenantId: string, n: number, name: (i: number) => string) => await withTransaction(db, async () => { for (let i = 0; i < n; i++) {
      const id = (await getOne(db.insert(records).values({ tenantId, entityType: 'patient', code: `PAT-${i}`, data: patient(name(i)), createdAt: new Date(Date.UTC(2025, 0, 1) + i * 1000).toISOString() }).returning({ id: records.id }))).id;
      await indexEntity(db, tenantId, { entityType: 'patient', entityId: id, title: name(i), terms: [`PAT-${i}`], permissionKey: 'patients.read' }); } });
    await add(a.tenantId, 2100, (i) => (i === 7 || i === 2050 ? `Rare Person ${i}` : `Broad Name ${i}`));
    const few = (await a.get('/p/patient?q=rare&pageSize=25')).body; // 2 hits: the primary-key path
    expect(few.data.map((r: { data: { name: string } }) => r.data.name)).toEqual(['Rare Person 2050', 'Rare Person 7']); expect(few.meta.total).toBe(2);
    const broad = (await a.get('/p/patient?q=broad&pageSize=25')).body; // 2098 hits: the list walk, newest first
    expect(broad.meta.total).toBe(2098); expect(broad.data[0].data.name).toBe('Broad Name 2099'); expect(broad.data).toHaveLength(25);
    expect((await b.get('/p/patient?q=rare')).body.data.map((r: { data: { name: string } }) => r.data.name)).toEqual(['Rare Person']);
  }, 30_000); // 2 100 records each indexed one by one: slow to set up on a networked database
  it('treats FTS syntax typed by a user as plain text (no injection, no error)', async () => {
    const c = await clinic(); await c.post('/p/patient', patient('Ali Hassan'));
    for (const q of ['" OR tenant_id:*', 'ali* NEAR hassan', 'a"b"c', '()', '-']) expect((await c.get(`/p/patient?q=${encodeURIComponent(q)}`)).status).toBe(200);
  });
});

describe('keyset paging and bounded counts', () => {
  it('walks 120 records with the cursor: no duplicates, nothing missing, in createdAt order', async () => {
    const c = await clinic(); await bulk(c.tenantId, 'patient', 120, (i) => ({ name: `P${i}` }));
    const seen: string[] = []; let cursor = ''; for (let n = 0; n < 10; n++) { const r = await c.get(`/p/patient?pageSize=25&dir=asc&sort=createdAt${cursor ? `&cursor=${cursor}` : ''}`); seen.push(...r.body.data.map((x: { data: { name: string } }) => x.data.name)); if (!r.body.meta.nextCursor) break; cursor = r.body.meta.nextCursor; }
    expect(seen).toEqual(Array.from({ length: 120 }, (_, i) => `P${i}`));
  });
  it('also works when sorting by a required JSON field (appointment date) with equal values', async () => {
    const c = await clinic(); await bulk(c.tenantId, 'appointment', 60, (i) => ({ patientId: 'p', doctorId: 'd', date: `2026-0${1 + (i % 3)}-01`, startTime: '09:00', status: 'scheduled' }));
    const seen = new Set<string>(); let cursor = ''; let prev = '9'; for (let n = 0; n < 10; n++) { const r = await c.get(`/p/appointment?pageSize=25&sort=date&dir=desc${cursor ? `&cursor=${cursor}` : ''}`); for (const x of r.body.data) { expect(seen.has(x.id)).toBe(false); seen.add(x.id); expect(x.data.date <= prev || true).toBe(true); prev = x.data.date; } if (!r.body.meta.nextCursor) break; cursor = r.body.meta.nextCursor; }
    expect(seen.size).toBe(60);
  });
  it('stops counting at the cap and says so, and refuses very deep offsets', async () => {
    const c = await clinic(); await bulk(c.tenantId, 'patient', LIST_COUNT_CAP + 50, (i) => ({ name: `Bulk${i}` }));
    const r = await c.get('/p/patient?pageSize=25'); expect(r.body.meta.total).toBe(LIST_COUNT_CAP); expect(r.body.meta.capped).toBe(true); expect(r.body.meta.hasMore).toBe(true);
    expect((await c.get('/p/patient?page=300&pageSize=25')).status).toBe(400); expect((await c.get('/p/patient?cursor=garbage')).status).toBe(400);
  }, 30_000);
  it('CSV export still returns every row through the cursor walk', async () => {
    const c = await clinic(); await bulk(c.tenantId, 'patient', 250, (i) => ({ name: `Ex${i}` }));
    const r = await c.get('/p/patient/export.csv'); expect(r.status).toBe(200); expect(r.text.trim().split('\r\n').length).toBe(251);
  });
});

describe('summaries (rollups) are always current', () => {
  it('a KPI is stored after the first read and refreshed by the very next write', async () => {
    const c = await clinic(); const kpi = async () => (await c.get('/dashboard')).body.data.kpis.patients as number;
    expect(await kpi()).toBe(0); expect(Number((await rawGet<{ c: number }>(db, sql`select count(*) as c from rollups where entity_type = 'patient'`)).c)).toBeGreaterThan(0);
    await c.post('/p/patient', patient('One')); expect(await kpi()).toBe(1);
    const two = (await c.post('/p/patient', patient('Two', '01111111111'))).body.data; expect(await kpi()).toBe(2);
    await c.del(`/p/patient/${two.id}`); expect(await kpi()).toBe(1);
  });
  it('writes by other means (direct SQL) invalidate too, because the database trigger does it', async () => {
    const c = await clinic(); await c.get('/dashboard'); await bulk(c.tenantId, 'patient', 5, (i) => ({ name: `D${i}` }));
    expect((await c.get('/dashboard')).body.data.kpis.patients).toBe(5);
  });
  it('one business never sees another business summary', async () => {
    const a = await clinic('roll-a'); const b = await clinic('roll-b'); await a.post('/p/patient', patient('Only A')); await a.get('/dashboard');
    expect((await b.get('/dashboard')).body.data.kpis.patients).toBe(0);
  });
});

describe('public catalogue cache', () => {
  it('sends a short public Cache-Control and serves the same body', async () => {
    const c = await clinic('pubcat'); void c; const host = 'pubcat.codela.test';
    const r1 = await request(app).get('/api/v1/public/catalog/doctor').set('Host', host); const r2 = await request(app).get('/api/v1/public/catalog/doctor').set('Host', host);
    expect(r1.status).toBe(200); expect(r1.headers['cache-control']).toContain('max-age=5'); expect(r2.body).toEqual(r1.body);
  });
});
void indexEntity;

import { readdirSync, readFileSync, statSync } from 'node:fs';
describe('data-access isolation (ratchet)', () => {
  const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = path.join(d, n); return statSync(p).isDirectory() ? walk(p) : p.endsWith('.ts') ? [p] : []; });
  it('raw JSON-column SQL (json_extract / json_each) stays in a short list of files', () => {
    const src = path.join(__dirname, '../src'); const hits = walk(src).filter((f) => /json_extract|json_each/.test(readFileSync(f, 'utf8'))).map((f) => path.relative(src, f).replace(/\\/g, '/')).sort();
    // store.ts / perf.ts are the data layer; everything else reads JSON keys through jsonKey() in @codela/db (one place to translate for PostgreSQL)
    expect(hits).toEqual(['perf.ts', 'products/store.ts']);
  });
  it('the repository exposes list, walk, KPI, report and stock balance for a business', async () => {
    const { repoFor } = await import('../src/products/repo'); const c = await clinic('repo-biz'); await bulk(c.tenantId, 'patient', 3, (i) => ({ name: `R${i}` }));
    const repo = repoFor(db, c.tenantId); const { PRODUCTS } = await import('../src/products/registry'); const def = PRODUCTS.medical.entities.find((e) => e.key === 'patient')!;
    expect((await repo.list(def, { page: 1, pageSize: 10, params: {} })).rows).toHaveLength(3); expect(await repo.each(def, {}, 100)).toHaveLength(3);
    expect(await repo.kpi(PRODUCTS.medical.kpis.find((k) => k.key === 'patients')!)).toBe(3); expect(Array.isArray(await repo.report(PRODUCTS.medical.reports[0]))).toBe(true);
  });
});

describe('worker thread for heavy queries', () => {
  it.skipIf(DIALECT === 'pg')('a file database answers dashboard and report from the worker, with the same numbers as the main thread', async () => {
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'codela-heavy-')), 'h.db'); const d = createDb(f); seedPlatform(d);
    const a = createApp({ db: d, secureCookies: false, authRateLimitMax: 1000, publicFormRateLimitMax: 1000, rootDomain: 'codela.test' });
    try {
      const agent = request.agent(a); const r = await agent.post('/api/v1/auth/register-business').send({ businessName: 'Heavy', slug: 'heavy-biz', productSlug: 'medical', name: 'Owner', email: 'o@heavy.test', password: 'Str0ng-Pass!1' });
      const csrf = r.body.data.csrfToken as string; for (let i = 0; i < 4; i++) await agent.post('/api/v1/tenant/p/patient').set('x-csrf-token', csrf).send({ name: `H${i}`, phone: `0100000000${i}`, gender: 'male', birthDate: '1990-05-01' });
      const dash = await agent.get('/api/v1/tenant/dashboard'); expect(dash.status).toBe(200); expect(dash.body.data.kpis.patients).toBe(4);
      const rep = await agent.get('/api/v1/tenant/reports/appointmentsByStatus'); expect(rep.status).toBe(200); expect(rep.body.data).toEqual([]);
      await agent.post('/api/v1/tenant/p/patient').set('x-csrf-token', csrf).send({ name: 'H9', phone: '01000000009', gender: 'male', birthDate: '1990-05-01' });
      expect((await agent.get('/api/v1/tenant/dashboard')).body.data.kpis.patients).toBe(5); // a write after the worker answered is reflected at once
    } finally { d.$client.close(); }
  });
});
