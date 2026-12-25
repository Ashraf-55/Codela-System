import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { billingInvoices, paymentTransactions, webhookEvents } from '@codela/db';
import { createDb, seedPlatform } from '@codela/db';
import { createApp } from '../src/app';
import { PaymobClient, computePaymobHmac, computePaymobRedirectHmac, parsePaymobRedirect } from '../src/providers/paymob';
import { getEntitlements } from '../src/entitlements';
import { tenantClient } from './_helpers';
import { getOne } from '@codela/db';

/*
 * Paymob (Accept, classic API) against an IN-PROCESS FAKE of Paymob's documented endpoints. These tests prove our side
 * (request shapes, mandatory HMAC, de-duplication, amount checks, the signed browser return), NOT that Paymob's real service
 * answers this way: that is checked once keys exist with `npm run connect:live-check -- paymob` and one sandbox payment.
 */
const SECRET = 'paymob-test-hmac';
type Seen = { path: string; body: Record<string, unknown>; auth?: string };
let server: http.Server; let base = ''; let seen: Seen[] = []; let fail: string | null = null; let orderSeq = 7000;
beforeEach(async () => {
  seen = []; fail = null;
  server = http.createServer((req, res) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => {
    const path = (req.url ?? '').split('?')[0]!; let body: Record<string, unknown> = {}; try { body = b ? JSON.parse(b) : {}; } catch { /* not json */ }
    seen.push({ path, body, auth: req.headers.authorization }); const send = (st: number, j: unknown) => { res.writeHead(st, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); };
    if (fail === path) return send(401, { detail: 'Incorrect credentials' });
    if (path === '/api/auth/tokens') return body.api_key === 'test-api-key' ? send(201, { token: 'AUTH-T' }) : send(403, { detail: 'bad key' });
    if (path === '/api/ecommerce/orders') return body.auth_token === 'AUTH-T' ? send(201, { id: ++orderSeq }) : send(401, {});
    if (path === '/api/acceptance/payment_keys') return send(201, { token: 'PAY-KEY' });
    if (path.startsWith('/api/acceptance/transactions/')) return req.headers.authorization === 'Bearer AUTH-T' ? send(200, { id: Number(path.split('/').pop()), success: true }) : send(401, {});
    if (path === '/api/acceptance/void_refund/refund') return send(201, { id: 99, is_refunded: true });
    send(404, {});
  }); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r())); base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  vi.stubEnv('PAYMOB_API_KEY', 'test-api-key'); vi.stubEnv('PAYMOB_INTEGRATION_ID', '77'); vi.stubEnv('PAYMOB_IFRAME_ID', '88'); vi.stubEnv('PAYMOB_HMAC_SECRET', SECRET); vi.stubEnv('PAYMOB_BASE_URL', base);
});
afterEach(async () => { vi.unstubAllEnvs(); await new Promise<void>((r) => server.close(() => r())); });

function mk() { const db = createDb(':memory:'); seedPlatform(db); return { db, app: createApp({ db, secureCookies: false, authRateLimitMax: 1000, paymentProvider: 'paymob' }) }; }
const txObj = (orderId: string, amount: number, extra: Record<string, unknown> = {}) => ({ amount_cents: amount, created_at: '2026-12-19T10:00:00', currency: 'EGP', error_occured: false, has_parent_transaction: false, id: 5001, integration_id: 77, is_3d_secure: true, is_auth: false, is_capture: false, is_refunded: false, is_standalone_payment: true, is_voided: false, order: { id: Number(orderId) }, owner: 1, pending: false, source_data: { pan: '2346', sub_type: 'Visa', type: 'card' }, success: true, ...extra });
/** The flat query Paymob puts on the browser return (booleans as text, `order` = order id). */
const flat = (o: ReturnType<typeof txObj>): Record<string, string> => { const { source_data: sd, order, ...rest } = o; return Object.fromEntries(Object.entries({ ...rest, order: order.id, 'source_data.pan': sd.pan, 'source_data.sub_type': sd.sub_type, 'source_data.type': sd.type }).map(([k, v]) => [k, String(v)])); };
const sign = (o: object) => computePaymobHmac(o as Record<string, unknown>, SECRET);
const post = (app: ReturnType<typeof mk>['app'], obj: object, hmac?: string | null) => request(app).post(`/api/v1/webhooks/paymob${hmac === null ? '' : `?hmac=${hmac ?? sign(obj)}`}`).set('content-type', 'application/json').send({ type: 'TRANSACTION', obj });
const back = (app: ReturnType<typeof mk>['app'], q: Record<string, string>) => request(app).get(`/api/v1/webhooks/paymob/return?${new URLSearchParams(q).toString()}`);
async function checkout(app: ReturnType<typeof mk>['app'], slug: string) {
  const t = await tenantClient(app, slug, 'medical'); const r = await t.post('/api/v1/tenant/subscription/checkout', { billingPeriod: 'monthly' }); expect(r.status, JSON.stringify(r.body)).toBe(201);
  return { t, amount: r.body.data.invoice.amount as number, order: r.body.data.transaction.providerRef as string, redirectUrl: r.body.data.redirectUrl as string };
}

describe('Paymob client against the fake Paymob server', () => {
  it('auth → order → payment key → hosted page, with the documented request bodies (amount in piasters)', async () => {
    const { app } = mk(); const c = await checkout(app, 'pmx-a');
    expect(seen.map((s) => s.path)).toEqual(['/api/auth/tokens', '/api/ecommerce/orders', '/api/acceptance/payment_keys']);
    expect(seen[1]!.body).toMatchObject({ auth_token: 'AUTH-T', amount_cents: c.amount, currency: 'EGP', delivery_needed: false });
    expect(seen[2]!.body).toMatchObject({ auth_token: 'AUTH-T', amount_cents: c.amount, order_id: Number(c.order), integration_id: 77, currency: 'EGP' });
    expect(c.redirectUrl).toBe(`${base}/api/acceptance/iframes/88?payment_token=PAY-KEY`);
  });
  it('a refused credential is a clear 502 that stores nothing and never echoes the key; lookups and refunds use the auth token', async () => {
    const { app, db } = mk(); fail = '/api/auth/tokens';
    const t = await tenantClient(app, 'pmx-b', 'medical'); const r = await t.post('/api/v1/tenant/subscription/checkout', { billingPeriod: 'monthly' });
    expect(r.status).toBe(502); expect(r.body.error.code).toBe('PAYMENT_PROVIDER_ERROR'); expect(JSON.stringify(r.body)).not.toContain('test-api-key');
    expect((await db.select().from(paymentTransactions))).toHaveLength(0); expect((await db.select().from(billingInvoices))).toHaveLength(0);
    fail = null; const client = new PaymobClient({ apiKey: 'test-api-key', integrationId: 77, iframeId: 88, hmacSecret: SECRET, baseUrl: base });
    expect(await client.retrieveTransaction(5001)).toMatchObject({ id: 5001, success: true }); expect(seen.at(-1)!.auth).toBe('Bearer AUTH-T');
    expect(await client.refund(5001, 100)).toMatchObject({ is_refunded: true }); expect(seen.at(-1)!.body).toMatchObject({ auth_token: 'AUTH-T', transaction_id: 5001, amount_cents: 100 });
  });
});

describe('Paymob callbacks: the HMAC is mandatory', () => {
  it('forged, missing, wrong-secret or altered callbacks are refused and change nothing', async () => {
    const { app, db } = mk(); const c = await checkout(app, 'pmx-c'); const good = txObj(c.order, c.amount);
    expect((await post(app, good, null)).status).toBe(401);
    expect((await post(app, good, computePaymobHmac(good, 'another-secret'))).status).toBe(401);
    expect((await post(app, { ...good, amount_cents: 1 }, sign(good))).status).toBe(401); // a signed field was changed
    expect((await post(app, { ...good, id: 9 }, sign({ ...good, success: false }))).status).toBe(401);
    expect((await request(app).post(`/api/v1/webhooks/paymob?hmac=${sign(good)}`).set('content-type', 'application/json').send('not json')).status).toBe(401);
    expect((await getEntitlements(db, c.t.tenantId)).sub.status).toBe('trialing'); expect((await db.select().from(webhookEvents))).toHaveLength(0);
    expect((await post(app, good, sign(good).toUpperCase())).status).toBe(200); // hex case does not matter
    expect((await getEntitlements(db, c.t.tenantId)).sub.status).toBe('active');
  });
  it('success then duplicates: one webhook_events row, one invoice paid; a later failure for the same order never undoes it', async () => {
    const { app, db } = mk(); const c = await checkout(app, 'pmx-d'); const good = txObj(c.order, c.amount);
    const [a, b] = await Promise.all([post(app, good), post(app, good)]);
    expect([a.body.data.duplicate, b.body.data.duplicate].sort()).toEqual([false, true]);
    expect((await db.select().from(webhookEvents))).toHaveLength(1);
    expect((await post(app, txObj(c.order, c.amount, { id: 5002, success: false }))).status).toBe(200);
    expect((await getEntitlements(db, c.t.tenantId)).sub.status).toBe('active');
    expect((await getOne(db.select().from(paymentTransactions)))!.status).toBe('succeeded'); expect((await getOne(db.select().from(billingInvoices)))!.status).toBe('paid');
  });
  it('an unknown order is 404 (Paymob retries), a wrong currency is refused, a failure is recorded without activation', async () => {
    const { app, db } = mk(); const c = await checkout(app, 'pmx-e');
    expect((await post(app, txObj('999999', c.amount))).status).toBe(404);
    expect((await post(app, txObj(c.order, c.amount, { currency: 'USD', id: 6001 }))).status).toBe(409);
    expect((await post(app, txObj(c.order, c.amount, { success: false, id: 6002 }))).body.data).toEqual({ duplicate: false });
    expect((await getOne(db.select().from(paymentTransactions)))!.status).toBe('failed'); expect((await getEntitlements(db, c.t.tenantId)).sub.status).not.toBe('active');
  });
});

describe('Paymob browser return (signed GET)', () => {
  it('verifies the flat-query HMAC exactly like the callback', () => {
    const q = flat(txObj('7001', 10000)); const h = computePaymobRedirectHmac(q, SECRET);
    expect(h).toBe(sign(txObj('7001', 10000))); // same fields, same order
    expect(parsePaymobRedirect({ ...q, hmac: h }, SECRET)).toMatchObject({ kind: 'succeeded', orderId: '7001', amountCents: 10000, eventId: '5001:succeeded' });
    expect(parsePaymobRedirect({ ...q, amount_cents: '1', hmac: h }, SECRET)).toBeNull(); expect(parsePaymobRedirect(q, SECRET)).toBeNull(); expect(parsePaymobRedirect({ ...q, hmac: h }, '')).toBeNull();
  });
  it('a signed return applies the result (idempotently with the server callback) and sends the customer to Billing; a forged one changes nothing', async () => {
    const { app, db } = mk(); const c = await checkout(app, 'pmx-f'); const q = flat(txObj(c.order, c.amount));
    const forged = await back(app, { ...q, hmac: 'ab'.repeat(64) });
    expect(forged.status).toBe(303); expect(forged.headers.location).toBe('/app/billing?payment=invalid'); expect((await getEntitlements(db, c.t.tenantId)).sub.status).toBe('trialing');
    expect((await back(app, { ...q, hmac: computePaymobRedirectHmac(q, SECRET) })).headers.location).toBe('/app/billing?payment=success');
    expect((await getEntitlements(db, c.t.tenantId)).sub.status).toBe('active');
    expect((await post(app, txObj(c.order, c.amount))).body.data.duplicate).toBe(true); expect((await db.select().from(webhookEvents))).toHaveLength(1);
    const pend = flat(txObj(c.order, c.amount, { pending: true, success: false, id: 7 }));
    expect((await back(app, { ...pend, hmac: computePaymobRedirectHmac(pend, SECRET) })).headers.location).toBe('/app/billing?payment=pending');
    const bad = flat(txObj(c.order, c.amount - 1, { id: 8 }));
    expect((await back(app, { ...bad, hmac: computePaymobRedirectHmac(bad, SECRET) })).headers.location).toBe('/app/billing?payment=error');
    expect((await getOne(db.select().from(paymentTransactions)))!.status).toBe('succeeded');
  });
  it('without Paymob keys the return goes to Billing with an error, never a crash', async () => {
    vi.stubEnv('PAYMOB_HMAC_SECRET', ''); const { app } = mk();
    expect((await back(app, { id: '1', order: '2', hmac: 'x' })).headers.location).toBe('/app/billing?payment=error');
  });
});
