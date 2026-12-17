import { login, call } from './_client.mjs'; import Database from 'better-sqlite3';
const db = new Database(process.env.DATABASE_FILE); const out = [];
const t = db.prepare("select id from tenants where slug='demo-medical'").get().id; const sub = db.prepare('select id, plan_id from subscriptions where tenant_id=?').get(t);
const starter = db.prepare("select id, limits from plans where product_slug='medical' and tier='starter'").get(); out.push('starter limits: ' + starter.limits);
db.prepare('update subscriptions set plan_id=? where id=?').run(starter.id, sub.id);
const m = await login('demo-medical@demo.local'); const before = (await call(m, 'GET', '/tenant/p/branch')).j; out.push('branches before: ' + before.meta?.total);
for (let i = 1; i <= 3; i++) { const r = await call(m, 'POST', '/tenant/p/branch', { name: `فرع اختبار ${i} ${Date.now()}`, address: 'x', phone: '0225551234' }); out.push(`create branch ${i}: ${r.status} ${r.j?.error?.code ?? ''} ${r.j?.error?.message ?? ''}`); }
out.push('branches after: ' + (await call(m, 'GET', '/tenant/p/branch')).j.meta?.total);
const ent = (await call(m, 'GET', '/tenant/subscription')).j.data; out.push('entitlements shown: limits=' + JSON.stringify(ent.limits) + ' usage=' + JSON.stringify(ent.usage));
db.prepare('update subscriptions set plan_id=? where id=?').run(sub.plan_id, sub.id); console.log(out.join('\n'));
