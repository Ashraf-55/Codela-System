import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import pg from 'pg';
import { migrateToPg } from '../../../../packages/db/src/pg-migrate';
import { normalize } from '../search';

// Load test with agreed numbers (plan 4.4):  npm run loadtest -- --label=before|after
//   --records=100000  records for ONE business   --users=200  concurrent virtual users   --target=300  p95 target in ms
// Starts the real API in a child process on a throw-away SQLite file, fills one business with N records directly in SQL,
// then hits the real HTTP endpoints. Nothing here touches your own database or runs in production.
// LOAD_PG_URL=<an EMPTY, throw-away PostgreSQL database> runs the same measurements on PostgreSQL (same data, copied over).
const arg = (n: string, d: string) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=')[1] ?? d;
const RECORDS = Number(arg('records', '100000')); const USERS = Number(arg('users', '200')); const TARGET = Number(arg('target', '300')); const LABEL = arg('label', 'run'); const THINK = Number(arg('think', '6000'));
const OUT = arg('out', path.join(os.tmpdir(), `loadtest-${LABEL}.json`)); const PORT = 4300 + Math.floor(Math.random() * 400);
if (process.env.NODE_ENV === 'production') { console.error('[loadtest] refused: NODE_ENV=production'); process.exit(1); }

const FIRST = ['محمد', 'أحمد', 'محمود', 'مصطفى', 'علي', 'عمر', 'يوسف', 'إبراهيم', 'خالد', 'حسن', 'سارة', 'منى', 'نور', 'هدى', 'ياسمين', 'فاطمة', 'مريم', 'آية', 'رنا', 'دعاء'];
const LAST = ['سالم', 'عبدالله', 'حسين', 'منصور', 'إسماعيل', 'فؤاد', 'الشافعي', 'رمضان', 'جابر', 'عثمان', 'نصار', 'بدوي', 'زكي', 'الجمل', 'صبري', 'شحاتة', 'الهواري', 'عطية', 'غنيم', 'مرسي'];
const pick = <T,>(a: T[], i: number) => a[i % a.length];
let seed = 12345; const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
const ri = (n: number) => Math.floor(rnd() * n);
const statuses = ['scheduled', 'confirmed', 'completed', 'cancelled'];
const day = (i: number) => new Date(Date.UTC(2025, 0, 1) + (i % 700) * 86400000).toISOString().slice(0, 10);

// the first requests can hit a keep-alive socket the server has just closed; retry those setup calls (measured requests are never retried)
const sfetch = async (u: string, o?: RequestInit): Promise<Response> => { for (let k = 0; ; k++) { try { return await fetch(u, o); } catch (e) { if (k >= 4) throw e; await new Promise((r) => setTimeout(r, 300)); } } };
/** npx starts the server as a grandchild: stop the whole group, or it keeps the port. */
const stop = (c: ChildProcess) => { try { process.kill(-c.pid!, 'SIGKILL'); } catch { /* already gone */ } };

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codela-load-')); const file = path.join(dir, 'load.db');
  const apiDir = fs.existsSync(path.join(process.cwd(), 'src', 'server.ts')) ? process.cwd() : path.resolve(process.cwd(), 'apps', 'api');
  let child: ChildProcess = spawn('npx', ['tsx', 'src/server.ts'], { cwd: apiDir, detached: true, env: { ...process.env, DATABASE_URL: '', DATABASE_FILE: file, PORT: String(PORT), E2E_RELAX_RATE_LIMITS: '1', NODE_ENV: 'development', PAYMENT_PROVIDER: 'sandbox', CSRF_SECRET: 'loadtest-secret-loadtest-secret-loadtest' }, stdio: process.env.LOADTEST_VERBOSE ? 'inherit' : 'ignore' });
  const base = `http://127.0.0.1:${PORT}/api/v1`;
  try {
    for (let i = 0; i < 120; i++) { try { if ((await fetch(`${base}/health`)).ok) break; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 500)); if (i === 119) throw new Error('API did not start'); }
    const reg = await sfetch(`${base}/auth/register-business`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ businessName: 'Load Clinic', slug: 'load-clinic', productSlug: 'medical', name: 'Owner', email: 'owner@load.test', password: 'Str0ng-Pass!1' }) });
    if (reg.status !== 201) throw new Error(`register failed ${reg.status}`);
    const cookie = reg.headers.getSetCookie().map((c) => c.split(';')[0]).join('; '); const regBody = (await reg.json()) as { data: { tenant: { id: string }; csrfToken: string } }; const tenantId = regBody.data.tenant.id; const csrf = regBody.data.csrfToken;

    // ---- fill one business with RECORDS records (patients 40%, appointments 40%, invoices 10%, payments 10%) ----
    const t0 = Date.now(); const db = new Database(file); db.pragma('busy_timeout = 20000'); db.pragma('journal_mode = WAL'); db.pragma('synchronous = OFF');
    db.exec("update plans set limits = json_set(limits, '$.maxRecords', 5000000)"); // the throw-away database only: the benchmark business must be allowed to hold and add this many records
    const insR = db.prepare('insert into records (id, tenant_id, entity_type, code, unique_key, data, created_by, created_at, updated_at) values (?,?,?,?,?,?,null,?,?)'); const insRec = (...a: unknown[]) => insR.run(...a, a[6]); // updated_at starts equal to created_at
    const insS = db.prepare('insert into search_index (id, tenant_id, entity_type, entity_id, title, subtitle, keywords, permission_key) values (?,?,?,?,?,?,?,?)');
    const nP = Math.floor(RECORDS * 0.4), nA = Math.floor(RECORDS * 0.4), nI = Math.floor(RECORDS * 0.1), nPay = RECORDS - nP - nA - nI;
    const patientIds: string[] = []; const doctorIds = Array.from({ length: 12 }, () => randomUUID()); const invoiceIds: string[] = [];
    db.transaction(() => {
      const ts = (i: number) => new Date(Date.UTC(2025, 0, 1) + i * 40000).toISOString();
      for (let i = 0; i < nP; i++) { const id = randomUUID(); patientIds.push(id); const name = `${pick(FIRST, ri(1000))} ${pick(LAST, ri(1000))} ${pick(LAST, i)}`; const phone = `010${String(10000000 + i).slice(-8)}`;
        const data = { name, phone, email: i % 3 === 0 ? `p${i}@mail.test` : null, gender: i % 2 ? 'male' : 'female', birthDate: `19${60 + (i % 40)}-0${1 + (i % 9)}-1${i % 9}` }; const code = `PAT-${String(i + 1).padStart(6, '0')}`;
        insRec(id, tenantId, 'patient', code, null, JSON.stringify(data), ts(i)); insS.run(randomUUID(), tenantId, 'patient', id, name, code, normalize([name, code, id, phone, data.email].filter(Boolean).join(' ')), 'patients.read'); }
      for (let i = 0; i < nA; i++) { const id = randomUUID(); const date = day(ri(700)); const code = `APT-${String(i + 1).padStart(6, '0')}`;
        const data = { patientId: pick(patientIds, ri(nP)), doctorId: pick(doctorIds, i), date, startTime: `${9 + (i % 8)}:00`, status: pick(statuses, ri(4)), notes: null }; insRec(id, tenantId, 'appointment', code, null, JSON.stringify(data), ts(nP + i));
        insS.run(randomUUID(), tenantId, 'appointment', id, code, code, normalize([code, id, date].join(' ')), 'appointments.read'); }
      for (let i = 0; i < nI; i++) { const id = randomUUID(); invoiceIds.push(id); const total = 10000 + ri(90000); const paid = i % 3 === 0 ? total : 0; const data = { patientId: pick(patientIds, ri(nP)), status: paid ? 'paid' : 'issued', total, paidAmount: paid, balance: total - paid, lines: [] };
        insRec(id, tenantId, 'invoice', `INV-${String(i + 1).padStart(6, '0')}`, null, JSON.stringify(data), ts(i)); }
      for (let i = 0; i < nPay; i++) { const data = { invoiceId: pick(invoiceIds, ri(nI)), amount: 5000 + ri(50000), method: pick(['cash', 'card', 'transfer', 'instapay'], i), date: day(ri(700)) }; insRec(randomUUID(), tenantId, 'payment', `PAY-${String(i + 1).padStart(6, '0')}`, null, JSON.stringify(data), ts(i)); }
    })();
    db.close(); const seedSec = ((Date.now() - t0) / 1000).toFixed(1);
    if (process.env.LOAD_PG_URL) {
      stop(child); db.close();
      const client = new pg.Client({ connectionString: process.env.LOAD_PG_URL }); await client.connect();
      const source = new Database(file);
      try { if (!(await migrateToPg(source, client)).ok) throw new Error('the PostgreSQL copy does not match'); } finally { source.close(); await client.end(); }
      await new Promise((r) => setTimeout(r, 1500)); // the port is free once the first server has gone
      child = spawn('npx', ['tsx', 'src/server.ts'], { cwd: apiDir, detached: true, stdio: 'ignore', env: { ...process.env, DATABASE_FILE: file, DATABASE_URL: process.env.LOAD_PG_URL, PG_EXPERIMENTAL: '1', CSRF_SECRET: 'loadtest-secret-loadtest-secret-loadtest', PORT: String(PORT), E2E_RELAX_RATE_LIMITS: '1', NODE_ENV: 'development' } });
      for (let i = 0; i < 120; i++) { try { if ((await fetch(`${base}/health`)).ok) break; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 500)); if (i === 119) throw new Error('API did not start on PostgreSQL'); }
      console.log('[loadtest] running against PostgreSQL');
    }
    const sample = ((await (await sfetch(`${base}/tenant/p/patient?pageSize=1&sort=createdAt&dir=asc`, { headers: { cookie } })).json()) as { data: { data: { name: string } }[] }).data?.[0];
    console.log(`[loadtest] ${LABEL}: ${RECORDS} records seeded in ${seedSec}s (file ${(fs.statSync(file).size / 1e6).toFixed(0)} MB), ${USERS} concurrent users, target p95 < ${TARGET} ms${sample ? '' : ' (WARNING: sample read failed)'}`);

    const name1 = encodeURIComponent(`${FIRST[3]} ${LAST[7]}`);
    const scenarios: [string, string][] = [
      ['قائمة المرضى (الصفحة 1)', '/tenant/p/patient?page=1&pageSize=25'],
      ['بحث مريض بالاسم', `/tenant/p/patient?q=${name1}&pageSize=25`],
      ['بحث مريض برقم الهاتف', '/tenant/p/patient?q=01000123&pageSize=25'],
      ['مواعيد: فلتر حالة + ترتيب بالتاريخ', '/tenant/p/appointment?status=confirmed&pageSize=25'],
      ['مواعيد: صفحة عميقة (بالمؤشر)', `/tenant/p/appointment?sort=createdAt&dir=desc&pageSize=25&cursor=${Buffer.from(JSON.stringify(['2025-03-01T00:00:00.000Z', 'zzzz'])).toString('base64url')}`],
      ['البحث الشامل', `/search?q=${name1}&pageSize=10`],
      ['لوحة المؤشرات', '/tenant/p-dashboard-placeholder'],
      ['تقرير الإيراد حسب الطريقة', '/tenant/reports/revenueByMethod'],
    ];
    scenarios[6][1] = '/tenant/dashboard';
    const results: Record<string, unknown>[] = [];
    async function run(url: string, total: number, conc: number) {
      const lat: number[] = []; let errors = 0; let next = 0; const t = Date.now();
      await Promise.all(Array.from({ length: conc }, async () => { while (next < total) { next++; const s = performance.now(); try { const r = await fetch(base + url, { headers: { cookie } }); await r.arrayBuffer(); if (!r.ok) errors++; } catch { errors++; } lat.push(performance.now() - s); } }));
      lat.sort((a, b) => a - b); const q = (p: number) => Math.round(lat[Math.min(lat.length - 1, Math.floor(lat.length * p))] * 10) / 10;
      return { p50: q(0.5), p95: q(0.95), p99: q(0.99), errors, rps: Math.round((total / ((Date.now() - t) / 1000)) * 10) / 10 };
    }
    // Real users pause between clicks: each of the USERS virtual users sends 3 requests with a random 0-THINK ms pause before each (avg THINK/2).
    // That is the number judged against the target. The "stress" run (everyone firing back-to-back, no pause) shows the raw capacity of one server process.
    async function runThink(url: string) {
      const lat: number[] = []; let errors = 0; const t = Date.now();
      await Promise.all(Array.from({ length: USERS }, async () => { for (let k = 0; k < 3; k++) { await new Promise((r) => setTimeout(r, Math.random() * THINK)); const s0 = performance.now(); try { const r = await fetch(base + url, { headers: { cookie } }); await r.arrayBuffer(); if (!r.ok) errors++; } catch { errors++; } lat.push(performance.now() - s0); } }));
      lat.sort((a, b) => a - b); const q = (p: number) => Math.round(lat[Math.min(lat.length - 1, Math.floor(lat.length * p))] * 10) / 10;
      return { p50: q(0.5), p95: q(0.95), p99: q(0.99), errors, rps: Math.round((lat.length / ((Date.now() - t) / 1000)) * 10) / 10 };
    }
    for (const [label, url] of scenarios) {
      await run(url, 5, 1); // warm-up
      const one = await run(url, 30, 1); const users = await runThink(url); const stress = await run(url, USERS, USERS);
      const pass = users.p95 < TARGET && users.errors === 0;
      results.push({ label, url, single: one, users, stress, pass });
      console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${label}\n        1 user p95 ${one.p95} ms | ${USERS} users with pauses: p50 ${users.p50} / p95 ${users.p95} / p99 ${users.p99} ms, err ${users.errors} | stress (no pauses): p95 ${stress.p95} ms, ${stress.rps} req/s, err ${stress.errors}`);
    }
    // writes: adding a patient costs more now (more indexes to keep current), so it is measured too: 20 users adding 200 patients
    { const lat: number[] = []; let errors = 0; let n = 0; const t = Date.now();
      await Promise.all(Array.from({ length: 20 }, async () => { for (let k = 0; k < 10; k++) { const i = ++n; const s0 = performance.now(); try { const r = await fetch(`${base}/tenant/p/patient`, { method: 'POST', headers: { cookie, 'x-csrf-token': csrf, 'content-type': 'application/json' }, body: JSON.stringify({ name: `كتابة ${i} اختبار`, phone: `0155${String(1000000 + i).slice(-7)}`, gender: 'male', birthDate: '1990-05-01' }) }); const txt = await r.text(); if (r.status !== 201) { errors++; if (errors === 1) console.log(`  (first write error: ${r.status} ${txt.slice(0, 200)})`); } } catch (e) { errors++; if (errors === 1) console.log(`  (first write error: ${(e as Error).message})`); } lat.push(performance.now() - s0); } }));
      lat.sort((a, b) => a - b); const q = (p: number) => Math.round(lat[Math.min(lat.length - 1, Math.floor(lat.length * p))] * 10) / 10; const w = { p50: q(0.5), p95: q(0.95), p99: q(0.99), errors, rps: Math.round((lat.length / ((Date.now() - t) / 1000)) * 10) / 10 };
      const pass = w.p95 < TARGET && errors === 0; results.push({ label: 'إضافة مريض (كتابة، 20 مستخدم)', url: 'POST /tenant/p/patient', single: w, users: w, stress: w, pass });
      console.log(`  ${pass ? 'PASS' : 'FAIL'}  إضافة مريض (كتابة، 20 مستخدم)\n        p50 ${w.p50} / p95 ${w.p95} / p99 ${w.p99} ms, ${w.rps} req/s, err ${errors}`); }
    fs.writeFileSync(OUT, JSON.stringify({ label: LABEL, records: RECORDS, users: USERS, target: TARGET, seedSec, results }, null, 2)); console.log(`[loadtest] saved ${OUT}`);
  } finally { stop(child); fs.rmSync(dir, { recursive: true, force: true }); }
}
main().catch((e) => { console.error('[loadtest] failed:', (e as Error).message, (e as { cause?: unknown }).cause ?? ''); process.exit(1); });
