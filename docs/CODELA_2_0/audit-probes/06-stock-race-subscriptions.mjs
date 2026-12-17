import { login, call } from './_client.mjs'; import Database from 'better-sqlite3';
const db = new Database(process.env.DATABASE_FILE); const out = [];
const e = await login('demo-ecommerce@demo.local');
const ord = (await call(e, 'GET', '/tenant/p/order?pageSize=1')).j.data[0]; const line = ord.data.lines[0];
const r = await Promise.all(Array.from({ length: 10 }, () => call(e, 'POST', '/tenant/p/order', { customerId: ord.data.customerId, lines: [{ ...line, qty: 1 }] })));
out.push('10 parallel orders, stock 4 -> ' + r.map((x) => x.status).join(',') + ' | created=' + r.filter((x) => x.status === 201).length);
// subscription enforcement
const tid = db.prepare("select id from tenants where slug='demo-learning'").get().id; const L = await login('demo-learning@demo.local');
const sub = db.prepare('select id,status,trial_ends_at from subscriptions where tenant_id=?').get(tid); out.push('learning sub: ' + JSON.stringify(sub));
const write = async (lbl) => { const x = await call(L, 'POST', '/tenant/p/student', { name: 'Sub test ' + lbl, phone: '0101234567' + Math.floor(Math.random() * 9) }); const y = await call(L, 'GET', '/tenant/p/student?pageSize=1'); out.push(`${lbl}: write=${x.status} ${x.j?.error?.code ?? ''} read=${y.status} ${y.j?.error?.code ?? ''}`); };
await write('trialing');
for (const st of ['past_due', 'expired', 'canceled', 'suspended']) { db.prepare('update subscriptions set status=?, trial_ends_at=?, current_period_end=?, grace_ends_at=? where id=?').run(st, '2020-01-01T00:00:00.000Z', '2020-01-01T00:00:00.000Z', '2020-01-02T00:00:00.000Z', sub.id); await write(st); }
db.prepare("update tenants set status='suspended' where id=?").run(tid); await write('tenant suspended'); 
db.prepare('update tenants set status=? where id=?').run('active', tid); db.prepare('update subscriptions set status=?, trial_ends_at=?, current_period_end=null, grace_ends_at=null where id=?').run(sub.status, sub.trial_ends_at, sub.id);
console.log(out.join('\n'));
