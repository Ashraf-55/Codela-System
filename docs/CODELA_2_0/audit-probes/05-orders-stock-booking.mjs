import { login, call } from './_client.mjs';
const out = []; const T = async (s, n, m, p, b) => { const r = await call(s, m, p, b); out.push(`${String(r.status).padEnd(4)} ${n}  ${r.j?.error?.code ? r.j.error.code + ' ' + String(r.j.error.message).slice(0, 110) : JSON.stringify(r.j?.data?.data ? { st: r.j.data.data.status, stock: r.j.data.data.stockState, tot: r.j.data.data.total } : r.j?.data).slice(0, 160)}`); return r; };
const e = await login('demo-ecommerce@demo.local');
const ord = (await call(e, 'GET', '/tenant/p/order?pageSize=1')).j.data[0]; out.push('order line shape: ' + JSON.stringify(ord.data.lines[0]));
const line = ord.data.lines[0]; const cust = ord.data.customerId;
const bal = (await call(e, 'GET', `/tenant/stock-balances?variantId=${line.variantId}`)).j; out.push('balance: ' + JSON.stringify(bal).slice(0, 200));
await T(e, 'order qty 999999 (oversell)', 'POST', '/tenant/p/order', { customerId: cust, lines: [{ ...line, qty: 999999 }] });
await T(e, 'order with client unitPrice 1', 'POST', '/tenant/p/order', { customerId: cust, lines: [{ ...line, qty: 1, unitPrice: 1 }] });
const ok = await T(e, 'order qty 1', 'POST', '/tenant/p/order', { customerId: cust, lines: [{ ...line, qty: 1 }] });
if (ok.j?.data?.id) { await T(e, 'pending -> delivered (skip steps)', 'PATCH', `/tenant/p/order/${ok.j.data.id}`, { status: 'delivered' }); await T(e, 'cancel', 'PATCH', `/tenant/p/order/${ok.j.data.id}`, { status: 'cancelled' }); await T(e, 'cancelled -> paid', 'PATCH', `/tenant/p/order/${ok.j.data.id}`, { status: 'paid' }); }
// concurrency: 20 parallel orders for the remaining stock
const b = await login('demo-booking@demo.local');
const ap = (await call(b, 'GET', '/tenant/p/appointment?pageSize=1&status=confirmed')).j.data[0] ?? (await call(b, 'GET', '/tenant/p/appointment?pageSize=1')).j.data[0]; const a = ap.data;
out.push('appt: ' + JSON.stringify({ d: a.date, s: a.startTime, staff: a.staffId, st: a.status }));
await T(b, 'double-book same staff/date/time', 'POST', '/tenant/p/appointment', { customerId: a.customerId, serviceId: a.serviceId, staffId: a.staffId, date: a.date, startTime: a.startTime });
const fut = new Date(Date.now() + 9 * 864e5).toISOString().slice(0, 10);
const res = await Promise.all(Array.from({ length: 8 }, () => call(b, 'POST', '/tenant/p/appointment', { customerId: a.customerId, serviceId: a.serviceId, staffId: a.staffId, date: fut, startTime: '11:00' })));
out.push('8 parallel bookings same slot -> ' + res.map((r) => r.status).join(','));
console.log(out.join('\n'));
