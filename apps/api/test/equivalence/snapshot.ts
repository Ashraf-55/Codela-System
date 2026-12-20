/*
 * Behaviour-equivalence snapshot (CODELA 2.0 stage 2: the async data layer must not change a single answer).
 *
 *   npx tsx apps/api/test/equivalence/snapshot.ts record   -> writes apps/api/test/equivalence/snapshots/<product>.json.gz (on the code BEFORE a change)
 *   npx tsx apps/api/test/equivalence/snapshot.ts check    -> captures again and diffs against the committed snapshots (exit 1 on any difference)
 *
 * For each of the 10 products it seeds the demo data (src/seed-demo.ts: every create/update it makes goes through the API), then records,
 * as that product's owner: every entity list and the first records' detail pages, the dashboard (KPIs), every report, the product's own
 * screens, a search; a write flow on every entity (a rejected update, a real update, a delete); then everything again after the writes; and
 * the permission answers of an employee login and of an anonymous caller. Only what differs between two runs of the same code is normalised:
 * ids, timestamps, dates (kept as days from today), tokens and cursors; the order of rows that tie on time is not compared (rows are sorted).
 */
import './clock'; // first: the time of day is pinned for every answer (see clock.ts)
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { gunzipSync, gzipSync } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import { closeDb, createDb, createPgDatabase, DIALECT, dropPgDatabase, pgDatabaseUrl } from '@codela/db';
import { createApp } from '../../src/app';
import { PRODUCTS } from '../../src/products/registry';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..', '..', '..');
const OUT = path.join(HERE, 'snapshots');
const mode = process.argv[2] ?? 'check';
const only = process.argv[3];
const PASSWORD = 'Demo-Pass-2026!';

// extra screens of each product (GET, no parameters), under /api/v1/tenant
const EXTRA: Record<string, string[]> = {
  medical: ['/medical/today', '/medical/inbox', '/medical/reports/overview'],
  realestate: ['/realestate/collections', '/realestate/finance', '/realestate/targets'],
  booking: ['/booking/stock', '/booking/usage', '/booking/availability'],
  restaurant: ['/restaurant/floor', '/restaurant/food-cost'],
  automotive: ['/auto/catalog', '/auto/accounting', '/auto/analytics', '/auto/inbox', '/auto/invoices', '/auto/eta/status'],
  learning: ['/learn/arrears', '/learn/early-warning'],
  business: ['/business/accounting', '/business/insights'],
  fleet: ['/fleet/or/branches', '/fleet/or/forecast'],
  ecommerce: ['/stock-balances'], construction: [],
};

// ---------- normalisation ----------
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const today = Date.parse(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`);
function norm(v: unknown, key = ''): unknown {
  if (Array.isArray(v)) { const a = v.map((x) => norm(x)); return a.every((x) => x && typeof x === 'object') ? a.sort((x, y) => (JSON.stringify(x) < JSON.stringify(y) ? -1 : 1)) : a; }
  // keys keep the order the API sends them in: a client may depend on it, so the comparison covers it (PostgreSQL json keeps it as SQLite does)
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [UUID.test(k) ? '<id>' : k, norm(x, k)]));
  if (typeof v !== 'string') return v;
  if (UUID.test(v)) return '<id>';
  if (/cursor|token|csrf|secret|hash/i.test(key) && v.length >= 8) return '<token>';
  if (key === 'etaTime') return '<clock>'; // estimated from the current wall-clock minute
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v)) return '<ts>';
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return `D${Math.round((Date.parse(`${v}T00:00:00Z`) - today) / 86_400_000)}`;
  return v.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<id>').replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z?/g, '<ts>');
}
const shot = (r: request.Response) => ({ status: r.status, body: norm(r.body) });
/** Rows in an order that does not depend on random ids or same-millisecond ties: by their normalised content. */
const canonical = <T,>(rows: T[]) => rows.map((r) => [JSON.stringify(norm(r)), r] as const).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map(([, r]) => r);

/** Every row of a list (cursor pages, up to 3000): which rows fill page 1 can depend on same-millisecond ties, the whole set cannot. */
async function allRows(agent: ReturnType<typeof request.agent>, url: string): Promise<{ id: string }[]> {
  const out: { id: string }[] = []; let cursor = '';
  for (let i = 0; i < 30; i++) {
    const r = await agent.get(`${url}?pageSize=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : `&page=1`}`); if (r.status !== 200) break;
    out.push(...(r.body.data as { id: string }[])); cursor = r.body.meta?.nextCursor ?? ''; if (!cursor) break;
  }
  return out;
}

async function capture(): Promise<Record<string, unknown>> {
  const dir = mkdtempSync(path.join(tmpdir(), 'codela-eq-')); const file = path.join(dir, 'eq.db');
  const pg = await freshPgDatabase(); // PostgreSQL (DATABASE_URL set): an empty database per capture, used by the seed and the API
  const env = { ...process.env, ...(pg ? { DATABASE_URL: pg.url } : {}), DATABASE_FILE: file, HEAVY_WORKERS: '0', NODE_ENV: 'development', DEMO_PASSWORD: PASSWORD };
  // the demo seed is the create/update flow of every product; its complaints (a sample the API refused) are part of the snapshot
  let seedLog = '';
  try { execFileSync(path.join(ROOT, 'node_modules', '.bin', 'tsx'), ['--import', path.join(ROOT, 'apps/api/test/equivalence/clock.ts'), path.join(ROOT, 'apps/api/src/seed-demo.ts')], { env, cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] }); }
  catch (e) { seedLog = `seed failed: ${String((e as { stderr?: Buffer }).stderr ?? e)}`; }
  process.env.HEAVY_WORKERS = '0';
  const db = createDb(file);
  const app = createApp({ db, secureCookies: false, authRateLimitMax: 1_000_000, publicFormRateLimitMax: 1_000_000, globalRateLimitMax: 1_000_000, rootDomain: 'localhost', log: false, uploadDir: dir });
  const out: Record<string, unknown> = {};
  for (const slug of Object.keys(PRODUCTS)) {
    if (only && slug !== only) continue;
    const p = PRODUCTS[slug]; const snap: Record<string, unknown> = { seedLog: norm(seedLog) };
    const agent = request.agent(app); const login = await agent.post('/api/v1/auth/login').send({ email: `demo-${slug}@demo.local`, password: PASSWORD });
    snap.login = shot(login); const csrf = login.body?.data?.csrfToken as string;
    const T = '/api/v1/tenant'; const w = (m: 'post' | 'patch' | 'delete', u: string, b?: object) => agent[m](u).set('x-csrf-token', csrf).send(b ?? {});
    const reads = async (tag: string) => {
      snap[`${tag}:me`] = shot(await agent.get('/api/v1/auth/me'));
      snap[`${tag}:meta`] = shot(await agent.get(`${T}/p-meta`));
      snap[`${tag}:dashboard`] = shot(await agent.get(`${T}/dashboard`));
      for (const rep of p.reports) snap[`${tag}:report:${rep.key}`] = shot(await agent.get(`${T}/reports/${rep.key}`));
      for (const u of EXTRA[slug] ?? []) snap[`${tag}:extra:${u}`] = shot(await agent.get(`${T}${u}`));
      snap[`${tag}:search`] = shot(await agent.get('/api/v1/search?q=%D8%A7'));
      for (const e of p.entities) {
        const l = await agent.get(`${T}/p/${e.key}?pageSize=100`); snap[`${tag}:list:${e.key}`] = { status: l.status, meta: norm({ ...l.body?.meta, refTitles: undefined }), error: norm(l.body?.error) };
        const rows = canonical(await allRows(agent, `${T}/p/${e.key}`)); snap[`${tag}:rows:${e.key}`] = norm(rows);
        for (let i = 0; i < Math.min(3, rows.length); i++) snap[`${tag}:get:${e.key}:${i}`] = shot(await agent.get(`${T}/p/${e.key}/${rows[i].id}`));
      }
    };
    await reads('before');
    // write flow on every entity: a rejected update, a real update of the title field, a delete of the oldest row
    for (const e of p.entities) {
      const rows = canonical(await allRows(agent, `${T}/p/${e.key}`)) as { id: string; data: Record<string, unknown> }[];
      if (!rows.length) { snap[`write:${e.key}`] = 'no rows'; continue; }
      const first = rows[rows.length - 1]; const f = e.fields[e.titleField];
      snap[`write:${e.key}:bad`] = shot(await w('patch', `${T}/p/${e.key}/${first.id}`, { [Object.keys(e.fields)[0]]: { not: 'valid' } }));
      if (f && (f.type === 'string' || f.type === 'text') && !f.readonly) snap[`write:${e.key}:update`] = shot(await w('patch', `${T}/p/${e.key}/${first.id}`, { [e.titleField]: `${String(first.data[e.titleField] ?? '')} (2)` }));
      snap[`write:${e.key}:delete`] = shot(await w('delete', `${T}/p/${e.key}/${rows[0].id}`));
    }
    await reads('after');
    // permissions: an employee login and an anonymous caller
    const emp = await w('post', `${T}/employees`, { name: 'Eq Emp', email: `eq-${slug}@demo.local`, password: 'Eq-Emp-Pass-2026!', role: 'employee' });
    snap.employeeCreate = shot(emp);
    const ea = request.agent(app); const el = await ea.post('/api/v1/auth/login').send({ email: `eq-${slug}@demo.local`, password: 'Eq-Emp-Pass-2026!' });
    const ecsrf = el.body?.data?.csrfToken as string;
    for (const e of p.entities) {
      snap[`employee:list:${e.key}`] = (await ea.get(`${T}/p/${e.key}?pageSize=100`)).status;
      snap[`employee:create:${e.key}`] = shot(await ea.post(`${T}/p/${e.key}`).set('x-csrf-token', ecsrf).send({}));
      snap[`anonymous:list:${e.key}`] = shot(await request(app).get(`${T}/p/${e.key}`));
    }
    snap['employee:dashboard'] = shot(await ea.get(`${T}/dashboard`));
    out[slug] = snap;
  }
  await closeDb(db); await pg?.drop();
  return out;
}
async function freshPgDatabase() {
  const base = process.env.DATABASE_URL; if (DIALECT !== 'pg' || !base) return null;
  const name = `c20eq_${process.pid}_${Date.now()}`; const url = pgDatabaseUrl(base, name);
  await createPgDatabase(base, name); process.env.DATABASE_URL = url; // createDb() below opens it
  return { url, drop: async () => { process.env.DATABASE_URL = base; await dropPgDatabase(base, name); } };
}

const diff = (a: unknown, b: unknown, at: string, acc: string[], max = 40) => {
  if (acc.length > max) return;
  if (JSON.stringify(a) === JSON.stringify(b)) return;
  if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
    const n = acc.length;
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) diff((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${at}.${k}`, acc, max);
    if (acc.length === n) acc.push(`${at}: expected key order ${JSON.stringify(Object.keys(a)).slice(0, 300)} got ${JSON.stringify(Object.keys(b)).slice(0, 300)}`);
    return;
  }
  acc.push(`${at}: expected ${JSON.stringify(a)?.slice(0, 300)} got ${JSON.stringify(b)?.slice(0, 300)}`);
};

// `record` captures four times: answers that differ between runs of the SAME code (the app's own tie-breaks on random ids, e.g. which of two
// equally loaded brokers gets a lead) are listed in `noise` and not compared; everything else must match exactly.
(async () => { const runs = [await capture()]; if (mode === 'record') for (let i = 0; i < 3; i++) runs.push(await capture()); return runs; })().then(([snap, ...others]) => {
  mkdirSync(OUT, { recursive: true }); let bad = 0;
  for (const [slug, s] of Object.entries(snap)) {
    const f = path.join(OUT, `${slug}.json.gz`);
    if (mode === 'record') {
      const noise: string[] = []; for (const o of others) diff(s, o[slug], slug, noise, 1e9); // noise of the fixture being replaced stays noise: a tie can go either way in any run, so 4 runs that agree do not prove it is stable
      const kept = existsSync(f) ? (JSON.parse(gunzipSync(readFileSync(f)).toString('utf8')) as { noise: string[] }).noise : [];
      const paths = [...new Set([...kept, ...noise.map((n) => n.slice(0, n.indexOf(': expected')))])];
      writeFileSync(f, gzipSync(JSON.stringify({ noise: paths, answers: s }, null, 1) + '\n', { level: 9 })); console.log(`${slug}: recorded ${Object.keys(s as object).length} answers, ${paths.length} noisy paths${paths.length ? `: ${paths.join(', ')}` : ''}`); continue;
    }
    if (!existsSync(f)) { console.log(`${slug}: NO BASELINE`); bad++; continue; }
    const base = JSON.parse(gunzipSync(readFileSync(f)).toString('utf8')) as { noise: string[]; answers: unknown };
    const all: string[] = []; diff(base.answers, JSON.parse(JSON.stringify(s)), slug, all, 1e9);
    const acc = all.filter((d) => !base.noise.some((n) => d === n || d.startsWith(`${n}: `) || d.startsWith(`${n}.`))).slice(0, 40);
    console.log(`${slug}: ${Object.keys(s as object).length} answers, ${acc.length ? `${acc.length}+ DIFFERENCES` : '0 differences'}`); for (const d of acc) console.log(`  ${d}`);
    if (acc.length) bad++;
  }
  process.exit(bad ? 1 : 0);
}, (e) => { console.error(e); process.exit(2); });
