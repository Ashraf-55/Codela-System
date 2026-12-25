import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { and, eq } from 'drizzle-orm';
import { auditLogs, notificationOutbox, notifications, webhookEndpoints } from '@codela/db';
import { createDb, seedPlatform } from '@codela/db';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app';
import { retryDue, type Providers } from '../src/outbox';
import { DISABLE_AFTER, WEBHOOK_MAX_ATTEMPTS, httpSender, signWebhook, verifyWebhookSignature, type WebhookSender } from '../src/connect/webhook-delivery';
import { checkWebhookUrl, isBlockedAddress, resolvePublic } from '../src/connect/ssrf';
import { tenantClient, type TC } from './_helpers';
import { getOne, runQuery } from '@codela/db';

/* Codela Connect: outbound webhooks on the existing outbox (signed, retried with back-off, logged, switched off after repeated failures, SSRF-safe). */
type Sent = { url: string; headers: Record<string, string>; body: string };
let sent: Sent[]; let answer: () => { status?: number; error?: string }; let providers: Providers;
const fake: WebhookSender = async (url, headers, body) => { sent.push({ url, headers, body }); return answer(); };
function mkApp() {
  const db = createDb(':memory:'); seedPlatform(db);
  const app = createApp({ db, secureCookies: false, authRateLimitMax: 1000, globalRateLimitMax: 1_000_000, uploadDir: mkdtempSync(path.join(tmpdir(), 'codela-up-')), providers });
  return { db, app };
}
beforeEach(() => { process.env.SECRETS_KEY = 'test-secrets-key-0123456789'; sent = []; answer = () => ({ status: 200 }); providers = { webhook: fake }; });
afterEach(() => { delete process.env.SECRETS_KEY; });
const WH = '/api/v1/tenant/developers/webhooks';
const register = (o: TC, b: object) => o.post(WH, b);
const due = async (db: ReturnType<typeof mkApp>['db']) => (await db.select().from(notificationOutbox).where(eq(notificationOutbox.channel, 'webhook')));
const later = (min: number) => new Date(Date.now() + min * 60_000 + 1000);

describe('webhook endpoints', () => {
  it('the signing secret is shown once, stored sealed, never listed, never audited', async () => {
    const { app, db } = mkApp(); const o = await tenantClient(app, 'wh-a', 'business');
    const r = await register(o, { url: 'https://hooks.example.com/codela', events: ['customer.created'], description: 'ERP' }); expect(r.status, JSON.stringify(r.body)).toBe(201);
    const secret = r.body.data.secret as string; expect(secret).toMatch(/^whsec_/);
    const row = (await getOne(db.select().from(webhookEndpoints)))!; expect(JSON.stringify(row)).not.toContain(secret.slice(6));
    const list = await o.agent.get(WH); expect(list.body.data).toHaveLength(1); expect(JSON.stringify(list.body)).not.toContain(secret.slice(6)); expect(list.body.data[0].secret).toBeUndefined();
    const rot = await o.post(`${WH}/${row.id}/rotate-secret`); expect(rot.status).toBe(200); expect(rot.body.data.secret).not.toBe(secret);
    expect(JSON.stringify((await db.select().from(auditLogs)))).not.toContain(secret.slice(6)); expect(JSON.stringify((await db.select().from(auditLogs)))).not.toContain(rot.body.data.secret.slice(6));
    expect((await db.select().from(auditLogs)).map((a) => a.action)).toEqual(expect.arrayContaining(['webhook.created', 'webhook.secret_rotated']));
  });
  it('refuses unsafe URLs and events outside the catalogue; without SECRETS_KEY the feature says so (501)', async () => {
    const { app } = mkApp(); const o = await tenantClient(app, 'wh-b', 'business');
    for (const url of ['http://127.0.0.1/x', 'https://10.0.0.5/x', 'https://169.254.169.254/latest/meta-data', 'https://localhost/x', 'https://[::1]/x', 'https://user:pw@example.com/x', 'ftp://example.com/x', 'https://example.com:22/x', 'https://intranet/x', 'https://db.internal/x'])
      expect((await register(o, { url, events: ['customer.created'] })).status, url).toBe(400);
    expect((await register(o, { url: 'https://example.com/x', events: ['nonsense.created'] })).status).toBe(400);
    expect((await register(o, { url: 'https://example.com/x', events: ['*'] })).status).toBe(201);
    delete process.env.SECRETS_KEY;
    const r = await register(o, { url: 'https://example.com/y', events: ['customer.created'] }); expect(r.status).toBe(501); expect(r.body.error.messageAr).toBeTruthy();
    expect((await o.agent.get('/api/v1/tenant/developers/catalog')).body.data.webhooksReady).toBe(false);
  });
  it('an endpoint only gets events of modules its creator may read', async () => {
    const { app, db } = mkApp(); const o = await tenantClient(app, 'wh-c', 'business');
    expect((await o.post('/api/v1/tenant/roles', { name: 'integrator', permissions: ['developers.manage', 'businessCustomers.read'] })).status).toBe(201);
    await o.post('/api/v1/tenant/employees', { name: 'Dev', email: 'dev@wh-c.test', password: 'Emp-Pass-1234!', role: 'integrator' });
    const dev = request.agent(app); const csrf = (await dev.post('/api/v1/auth/login').send({ email: 'dev@wh-c.test', password: 'Emp-Pass-1234!' })).body.data.csrfToken;
    expect((await dev.post(WH).set('x-csrf-token', csrf).send({ url: 'https://example.com/h', events: ['task.created'] })).status).toBe(400);
    const cat = (await dev.get('/api/v1/tenant/developers/catalog')).body.data; expect(cat.events.map((e: { entity: string }) => e.entity)).toEqual(['customer']);
    expect((await dev.post(WH).set('x-csrf-token', csrf).send({ url: 'https://example.com/h', events: ['*'] })).status).toBe(201);
    await o.create('task', { title: 'Hidden task' }); await o.create('customer', { name: 'Visible Co' });
    expect((await due(db)).map((d) => d.template)).toEqual(['customer.created']);
  });
});

describe('webhook deliveries', () => {
  it('a record change is queued in the same outbox, signed with HMAC-SHA256 over timestamp + body, and logged with its status code', async () => {
    const { app, db } = mkApp(); const o = await tenantClient(app, 'wh-d', 'business');
    const secret = (await register(o, { url: 'https://hooks.example.com/in', events: ['customer.created', 'task.status_changed'] })).body.data.secret as string;
    const c = (await o.create('customer', { name: 'Acme', phone: '01000000009' })).body.data;
    const t = (await o.create('task', { title: 'Ship it' })).body.data; await o.patch('task', t.id, { status: 'doing' });
    expect((await due(db)).map((d) => [d.template, d.status])).toEqual(expect.arrayContaining([['customer.created', 'queued'], ['task.status_changed', 'queued']])); expect((await due(db))).toHaveLength(2);
    expect(await retryDue(db, providers)).toBe(2); expect(sent).toHaveLength(2);
    const first = sent.find((s) => s.headers['codela-event'] === 'customer.created')!;
    expect(first.url).toBe('https://hooks.example.com/in'); expect(verifyWebhookSignature(secret, first.headers['codela-signature'], first.body)).toBe(true);
    expect(verifyWebhookSignature(secret, first.headers['codela-signature'], first.body.replace('Acme', 'Evil'))).toBe(false);
    expect(verifyWebhookSignature('whsec_wrong', first.headers['codela-signature'], first.body)).toBe(false);
    const ev = JSON.parse(first.body); expect(ev).toMatchObject({ type: 'customer.created', data: { entity: 'customer', id: c.id, code: c.code, fields: { name: 'Acme' } } });
    expect(first.headers['codela-delivery']).toBeTruthy(); expect(first.body).not.toContain(secret.slice(6)); expect(JSON.stringify(first.headers)).not.toContain(secret.slice(6));
    const st = JSON.parse(sent.find((s) => s.headers['codela-event'] === 'task.status_changed')!.body); expect(st.data).toMatchObject({ status: 'doing', previousStatus: 'todo' });
    const log = (await o.agent.get('/api/v1/tenant/developers/deliveries')).body.data as { status: string; responseStatus: number; event: string }[];
    expect(log.every((d) => d.status === 'sent' && d.responseStatus === 200)).toBe(true);
    expect(JSON.stringify((await db.select().from(notificationOutbox)))).not.toContain(secret.slice(6));
    // the existing outbox page still lists messages only
    expect(((await o.agent.get('/api/v1/tenant/outbox')).body.data as { channel: string }[]).some((m) => m.channel === 'webhook')).toBe(false);
  });
  it('never sends sensitive fields, and only the id/code/status of a sensitive entity', async () => {
    const { app, db } = mkApp(); const o = await tenantClient(app, 'wh-e', 'business');
    await register(o, { url: 'https://hooks.example.com/in', events: ['employee.created'] });
    expect((await o.create('employee', { name: 'Salaried Person', salary: 1234500, phone: '01000000008' })).status).toBe(201);
    await retryDue(db, providers); const ev = JSON.parse(sent[0]!.body);
    expect(ev.data.fields).toEqual({}); expect(sent[0]!.body).not.toContain('1234500'); expect(sent[0]!.body).not.toContain('Salaried Person');
  });
  it('retries on the outbox back-off up to the limit, then counts the failure against the endpoint', async () => {
    const { app, db } = mkApp(); const o = await tenantClient(app, 'wh-f', 'business');
    await register(o, { url: 'https://hooks.example.com/in', events: ['customer.created'] }); answer = () => ({ status: 503, error: 'HTTP 503: busy' });
    await o.create('customer', { name: 'Retry Co' });
    await retryDue(db, providers); expect((await due(db))[0]).toMatchObject({ status: 'failed', attempts: 1, responseStatus: 503, lastError: 'HTTP 503: busy' });
    expect(await retryDue(db, providers, new Date(Date.now() + 30_000))).toBe(0); // 2^1 minutes have not passed
    for (let a = 1; a < WEBHOOK_MAX_ATTEMPTS; a++) expect(await retryDue(db, providers, later(2 ** a))).toBe(1);
    expect((await due(db))[0]).toMatchObject({ status: 'failed', attempts: WEBHOOK_MAX_ATTEMPTS }); expect(sent).toHaveLength(WEBHOOK_MAX_ATTEMPTS);
    expect(await retryDue(db, providers, later(10_000))).toBe(0); // exhausted: never read again
    expect((await getOne(db.select().from(webhookEndpoints)))!).toMatchObject({ failureCount: 1, status: 'active' });
  });
  it('a success resets the failure count; after repeated exhausted deliveries the endpoint is switched off and the business told', async () => {
    const { app, db } = mkApp(); const o = await tenantClient(app, 'wh-g', 'business');
    const ep = (await register(o, { url: 'https://hooks.example.com/in', events: ['customer.created'] })).body.data;
    (await runQuery(db.update(webhookEndpoints).set({ failureCount: DISABLE_AFTER - 1 }).where(eq(webhookEndpoints.id, ep.id))));
    await o.create('customer', { name: 'One' }); await retryDue(db, providers);
    expect((await getOne(db.select().from(webhookEndpoints)))!.failureCount).toBe(0);
    (await runQuery(db.update(webhookEndpoints).set({ failureCount: DISABLE_AFTER - 1 }).where(eq(webhookEndpoints.id, ep.id)))); answer = () => ({ error: 'Connection failed: ECONNREFUSED' });
    await o.create('customer', { name: 'Two' }); for (let a = 0; a < WEBHOOK_MAX_ATTEMPTS; a++) await retryDue(db, providers, later(a ? 2 ** a : 0));
    expect((await getOne(db.select().from(webhookEndpoints)))!).toMatchObject({ status: 'disabled', failureCount: DISABLE_AFTER });
    expect((await db.select().from(notifications).where(and(eq(notifications.tenantId, o.tenantId), eq(notifications.type, 'webhook_disabled'))))).toHaveLength(1);
    // while off, nothing new is queued; switching it back on resets the count
    await o.create('customer', { name: 'Three' }); expect((await due(db)).filter((d) => d.status === 'queued')).toHaveLength(0);
    const on = await o.agent.patch(`${WH}/${ep.id}`).set('x-csrf-token', o.csrf).send({ status: 'active' }); expect(on.body.data).toMatchObject({ status: 'active', failureCount: 0 });
  });
  it('test events and redelivery send now and answer with the result; removing an endpoint closes its waiting deliveries', async () => {
    const { app, db } = mkApp(); const o = await tenantClient(app, 'wh-h', 'business');
    const ep = (await register(o, { url: 'https://hooks.example.com/in', events: ['customer.created'] })).body.data;
    answer = () => ({ status: 500, error: 'HTTP 500' });
    const t = await o.post(`${WH}/${ep.id}/test`); expect(t.status).toBe(200); expect(t.body.data).toMatchObject({ event: 'ping', status: 'failed', responseStatus: 500 });
    answer = () => ({ status: 204 });
    const rd = await o.post(`/api/v1/tenant/developers/deliveries/${t.body.data.id}/redeliver`); expect(rd.body.data).toMatchObject({ event: 'ping', status: 'sent', responseStatus: 204 });
    expect(JSON.parse(sent[0]!.body).id).toBe(JSON.parse(sent[1]!.body).id); // same event id: the receiver can tell a repeat
    await o.create('customer', { name: 'Waiting' });
    expect((await o.agent.delete(`${WH}/${ep.id}`).set('x-csrf-token', o.csrf)).status).toBe(200);
    expect((await due(db)).find((d) => d.template === 'customer.created')).toMatchObject({ status: 'failed', lastError: 'The endpoint was removed' });
    expect(await retryDue(db, providers)).toBe(0);
  });
  it('a change that is rolled back sends nothing', async () => {
    const { app, db } = mkApp(); const o = await tenantClient(app, 'wh-i', 'business');
    await register(o, { url: 'https://hooks.example.com/in', events: ['*'] });
    expect((await o.create('customer', {})).status).toBe(400); expect((await due(db))).toHaveLength(0);
  });
  it('another business never sees these endpoints or deliveries', async () => {
    const { app } = mkApp(); const a = await tenantClient(app, 'wh-j', 'business'); const b = await tenantClient(app, 'wh-k', 'business');
    const ep = (await register(a, { url: 'https://hooks.example.com/in', events: ['customer.created'] })).body.data; await a.post(`${WH}/${ep.id}/test`);
    expect((await b.agent.get(WH)).body.data).toEqual([]); expect((await b.agent.get('/api/v1/tenant/developers/deliveries')).body.data).toEqual([]);
    expect((await b.post(`${WH}/${ep.id}/test`)).status).toBe(404); expect((await b.agent.delete(`${WH}/${ep.id}`).set('x-csrf-token', b.csrf)).status).toBe(404);
  });
});

describe('signatures', () => {
  it('sign and verify: exact body, constant-time compare, 5-minute replay window', () => {
    const now = 1_800_000_000; const h = signWebhook('whsec_x', now, '{"a":1}');
    expect(h).toMatch(/^t=1800000000,v1=[0-9a-f]{64}$/);
    expect(verifyWebhookSignature('whsec_x', h, '{"a":1}', now)).toBe(true);
    expect(verifyWebhookSignature('whsec_x', h, '{"a":2}', now)).toBe(false);
    expect(verifyWebhookSignature('whsec_x', h, '{"a":1}', now + 301)).toBe(false);
    expect(verifyWebhookSignature('whsec_x', 'v1=abc', '{"a":1}', now)).toBe(false); expect(verifyWebhookSignature('whsec_x', undefined, '{"a":1}', now)).toBe(false);
  });
});

describe('SSRF protection', () => {
  it('blocks loopback, private, link-local, CGNAT, multicast, unique-local and mapped addresses; allows public ones', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '::1', '::', 'fc00::1', 'fd12::1', 'fe80::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:10.0.0.1', '2001:db8::1', '2002:a00:1::1', '64:ff9b::a00:1'])
      expect(isBlockedAddress(ip), ip).toBe(true);
    for (const ip of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '2606:4700:4700::1111', '2a00:1450:4001::1']) expect(isBlockedAddress(ip), ip).toBe(false);
  });
  it('https only in production; credentials and odd ports refused', () => {
    expect(checkWebhookUrl('http://example.com/x', { production: true }).ok).toBe(false); expect(checkWebhookUrl('http://example.com/x', { production: false }).ok).toBe(true);
    expect(checkWebhookUrl('https://example.com:8443/x', { production: true }).ok).toBe(true); expect(checkWebhookUrl('https://example.com:6379/x').ok).toBe(false);
  });
  it('a name that resolves to a private address is refused at send time (DNS answers are checked, then the connection is pinned)', async () => {
    const u = new URL('https://rebind.example.com/x');
    expect(await resolvePublic(u, async () => ['93.184.216.34', '10.0.0.1'])).toMatchObject({ ok: false });
    expect(await resolvePublic(u, async () => ['93.184.216.34'])).toEqual({ ok: true, address: '93.184.216.34' });
    expect(await resolvePublic(u, async () => { throw new Error('NXDOMAIN'); })).toMatchObject({ ok: false });
    const send = httpSender({ resolve: async () => ['169.254.169.254'] });
    expect(await send('https://metadata.example.com/', {}, '{}')).toEqual({ error: 'The host resolves to a private or local address' });
    expect(await httpSender()('http://127.0.0.1:8080/', {}, '{}')).toMatchObject({ error: expect.stringContaining('Private') });
  });
});

describe('the real HTTP sender (against a local receiver; the private-address check is lifted for this test only)', () => {
  let server: http.Server; let url = ''; let got: { headers: http.IncomingHttpHeaders; body: string }[] = []; let mode: 'ok' | 'fail' | 'slow' | 'big' | 'redirect' = 'ok';
  beforeEach(async () => {
    got = []; server = http.createServer((req, res) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => {
      got.push({ headers: req.headers, body: b });
      if (mode === 'slow') return void setTimeout(() => res.end('late'), 2000);
      if (mode === 'big') { res.writeHead(200); return void res.end('x'.repeat(100_000)); }
      if (mode === 'redirect') { res.writeHead(302, { location: 'http://169.254.169.254/' }); return void res.end(); }
      res.writeHead(mode === 'fail' ? 500 : 200); res.end(mode === 'fail' ? 'boom' : 'ok');
    }); });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r())); url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;
  });
  afterEach(() => new Promise<void>((r) => server.close(() => r())));
  it('posts the body and headers, records 2xx and non-2xx, does not follow redirects, enforces the time limit', async () => {
    const send = httpSender({ allowPrivate: true, timeoutMs: 500 });
    mode = 'ok'; expect(await send(url, { 'content-type': 'application/json', 'codela-signature': 't=1,v1=ab' }, '{"x":1}')).toEqual({ status: 200 });
    expect(got[0]).toMatchObject({ body: '{"x":1}', headers: { 'codela-signature': 't=1,v1=ab', 'content-type': 'application/json' } });
    mode = 'fail'; expect(await send(url, {}, '{}')).toEqual({ status: 500, error: 'HTTP 500: boom' });
    mode = 'redirect'; expect(await send(url, {}, '{}')).toMatchObject({ status: 302 }); expect(got).toHaveLength(3);
    mode = 'big'; expect(await send(url, {}, '{}')).toEqual({ status: 200 });
    mode = 'slow'; expect(await send(url, {}, '{}')).toEqual({ error: 'No answer within 1 s' });
    expect(await send(url, {}, 'x'.repeat(300 * 1024))).toEqual({ error: 'The event is larger than 256 KB' });
  });
});
