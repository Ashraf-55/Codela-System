import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { notificationOutbox } from '@codela/db';
import { setup, tenantClient } from './_helpers';
import { enqueue, retryDue, MAX_ATTEMPTS } from '../src/outbox';
import { PermanentSendError, providersFromEnv, resendEmail, twilioSms, whatsappCloud } from '../src/providers/notify';
import { liveCheck } from '../src/connect/live-check';
import request from 'supertest';
import { metaSignature, twilioSignature } from '../src/delivery-signatures';
import { getOne } from '@codela/db';
import { testRun } from './_db';

/*
 * The messaging adapters (WhatsApp Cloud API, Twilio SMS, Resend e-mail) behind the existing outbox providers interface, tested with a
 * FAKE transport (an injected fetch that answers like the providers' documented APIs). This proves our requests, error handling and the
 * outbox path; it does NOT prove the real services accept them: that is `npm run connect:live-check -- whatsapp|sms|email` with real keys.
 */
type Call = { url: string; method: string; headers: Record<string, string>; body: string };
let calls: Call[]; let reply: (url: string) => Response;
const fake = (async (url: string | URL, init?: RequestInit) => {
  const body = init?.body instanceof URLSearchParams ? init.body.toString() : String(init?.body ?? '');
  calls.push({ url: String(url), method: init?.method ?? 'GET', headers: Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v])), body });
  return reply(String(url));
}) as typeof fetch;
const json = (status: number, j: unknown) => new Response(JSON.stringify(j), { status, headers: { 'content-type': 'application/json' } });
beforeEach(() => { calls = []; reply = (u) => (u.includes('graph.facebook.com') ? json(200, { messages: [{ id: 'wamid.ABC' }] }) : u.includes('twilio') ? json(201, { sid: 'SM123' }) : json(200, { id: 'em_1' })); });

describe('WhatsApp Cloud API adapter', () => {
  it('sends a text inside the 24h window, or the approved template with the message as its body parameter', async () => {
    const w = whatsappCloud({ token: 'WA-TOKEN', phoneNumberId: '1098', fetchImpl: fake });
    expect(await w.send({ to: '+201012345678', body: 'مرحبا' })).toEqual({ id: 'wamid.ABC' });
    expect(calls[0]).toMatchObject({ url: 'https://graph.facebook.com/v21.0/1098/messages', method: 'POST', headers: { authorization: 'Bearer WA-TOKEN', 'content-type': 'application/json' } });
    expect(JSON.parse(calls[0]!.body)).toEqual({ messaging_product: 'whatsapp', to: '201012345678', type: 'text', text: { body: 'مرحبا' } });
    const tpl = whatsappCloud({ token: 'WA-TOKEN', phoneNumberId: '1098', templateName: 'codela_update', templateLang: 'ar', fetchImpl: fake });
    await tpl.send({ to: '201012345678', body: 'طلبك جاهز' });
    expect(JSON.parse(calls[1]!.body)).toMatchObject({ type: 'template', template: { name: 'codela_update', language: { code: 'ar' }, components: [{ type: 'body', parameters: [{ type: 'text', text: 'طلبك جاهز' }] }] } });
  });
  it('a bad number never reaches the network and is permanent; a 400 from Meta is permanent; a 500 or 429 may pass later; the token never appears in the error', async () => {
    const w = whatsappCloud({ token: 'WA-TOKEN', phoneNumberId: '1098', fetchImpl: fake });
    await expect(w.send({ to: '0101', body: 'x' })).rejects.toBeInstanceOf(PermanentSendError); expect(calls).toHaveLength(0);
    reply = () => json(400, { error: { code: 131030, message: 'Recipient phone number not in allowed list' } });
    const e400 = await w.send({ to: '+201012345678', body: 'x' }).catch((e) => e); expect(e400).toBeInstanceOf(PermanentSendError); expect(String(e400.message)).toContain('131030'); expect(String(e400.message)).not.toContain('WA-TOKEN');
    for (const st of [500, 429, 401]) { reply = () => json(st, {}); const e = await w.send({ to: '+201012345678', body: 'x' }).catch((x) => x); expect(e.permanent, String(st)).toBeUndefined(); }
  });
});

describe('Twilio SMS and Resend e-mail adapters', () => {
  it('Twilio: form body, basic auth, messaging-service SID, status callback; E.164 required', async () => {
    const s = twilioSms({ accountSid: 'AC1', authToken: 'TW-SECRET', from: 'MG99', statusCallback: 'https://api.example.com/api/v1/webhooks/twilio-status', fetchImpl: fake });
    expect(await s.send({ to: '+201012345678', body: 'Hi' })).toEqual({ id: 'SM123' });
    expect(calls[0]!.url).toBe('https://api.twilio.com/2010-04-01/Accounts/AC1/Messages.json'); expect(calls[0]!.headers.authorization).toBe(`Basic ${Buffer.from('AC1:TW-SECRET').toString('base64')}`);
    expect(Object.fromEntries(new URLSearchParams(calls[0]!.body))).toEqual({ To: '+201012345678', Body: 'Hi', MessagingServiceSid: 'MG99', StatusCallback: 'https://api.example.com/api/v1/webhooks/twilio-status' });
    await expect(s.send({ to: '01012345678', body: 'x' })).rejects.toBeInstanceOf(PermanentSendError);
  });
  it('Resend: escaped HTML next to the plain text, right-to-left safe', async () => {
    const m = resendEmail({ apiKey: 're_KEY', from: 'Codela <no-reply@codela.tech>', fetchImpl: fake });
    await m.send({ to: 'a@b.test', subject: 'S', body: '<b>x</b>\nسطر' });
    const b = JSON.parse(calls[0]!.body); expect(b).toMatchObject({ to: ['a@b.test'], subject: 'S', text: '<b>x</b>\nسطر' }); expect(b.html).toContain('&lt;b&gt;x&lt;/b&gt;<br>سطر'); expect(b.html).toContain('dir="auto"');
    await expect(m.send({ to: 'not-an-email', body: 'x' })).rejects.toBeInstanceOf(PermanentSendError);
  });
  it('a channel exists only when all its keys are set', () => {
    expect(Object.keys(providersFromEnv({}, fake))).toEqual([]);
    expect(Object.keys(providersFromEnv({ WHATSAPP_TOKEN: 't' }, fake))).toEqual([]);
    expect(Object.keys(providersFromEnv({ WHATSAPP_TOKEN: 't', WHATSAPP_PHONE_NUMBER_ID: '1', TWILIO_ACCOUNT_SID: 'a', TWILIO_AUTH_TOKEN: 'b', TWILIO_FROM: '+1', RESEND_API_KEY: 'r', EMAIL_FROM: 'x@y.z' }, fake)).sort()).toEqual(['email', 'sms', 'whatsapp']);
  });
});

describe('through the outbox', () => {
  const env = { WHATSAPP_TOKEN: 'WA-TOKEN', WHATSAPP_PHONE_NUMBER_ID: '1098', TWILIO_ACCOUNT_SID: 'AC1', TWILIO_AUTH_TOKEN: 'TW-SECRET', TWILIO_FROM: '+15550001111' };
  it('sends, stores the provider message id; a permanent failure is not retried, a temporary one is', async () => {
    const { app, db } = setup(); const t = await tenantClient(app, 'msg-a', 'medical'); const providers = providersFromEnv(env, fake);
    (await testRun(db, "update plans set limits = json_set(limits, '$.sms', json('true'), '$.whatsapp', json('true'))"));
    const payload = { code: 'X-1', name: 'Ali', status: 'ready' };
    await enqueue(db, t.tenantId, 'whatsapp', '+201012345678', 'status_update', payload);
    await enqueue(db, t.tenantId, 'sms', '01-bad', 'status_update', payload);
    await retryDue(db, providers);
    const rows = (await db.select().from(notificationOutbox).where(eq(notificationOutbox.tenantId, t.tenantId))).filter((r) => r.channel !== 'email');
    expect(rows.find((r) => r.channel === 'whatsapp')).toMatchObject({ status: 'sent', providerId: 'wamid.ABC', attempts: 1 });
    expect(rows.find((r) => r.channel === 'sms')).toMatchObject({ status: 'failed', attempts: MAX_ATTEMPTS, lastError: 'Recipient must be in E.164 format (+20...)' });
    reply = () => json(503, {}); await enqueue(db, t.tenantId, 'sms', '+201012345678', 'status_update', payload); await retryDue(db, providers);
    const tmp = (await db.select().from(notificationOutbox).where(eq(notificationOutbox.toAddr, '+201012345678'))).find((r) => r.channel === 'sms')!;
    expect(tmp).toMatchObject({ status: 'failed', attempts: 1 }); expect(tmp.lastError).not.toContain('TW-SECRET');
  });
});

describe('send, then the provider\'s signed delivery receipt (fake provider, real webhook route)', () => {
  const env = { WHATSAPP_TOKEN: 'WA-TOKEN', WHATSAPP_PHONE_NUMBER_ID: '1098', WHATSAPP_TEMPLATE_NAME: 'codela_update', WHATSAPP_TEMPLATE_LANG: 'ar', WHATSAPP_APP_SECRET: 'meta-app-secret',
    TWILIO_ACCOUNT_SID: 'AC1', TWILIO_AUTH_TOKEN: 'TW-SECRET', TWILIO_FROM: '+15550001111', PUBLIC_API_URL: 'https://api.example.com' };
  beforeEach(() => { for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v); }); afterEach(() => { vi.unstubAllEnvs(); });
  const row = async (db: ReturnType<typeof setup>['db'], providerId: string) => (await getOne(db.select().from(notificationOutbox).where(eq(notificationOutbox.providerId, providerId))))!;
  it('WhatsApp template send → wamid stored → only X-Hub-Signature-256-signed statuses move it; failed carries Meta\'s reason and never undoes delivered', async () => {
    const { app, db } = setup(); const t = await tenantClient(app, 'msg-wa', 'medical'); const providers = providersFromEnv(process.env, fake);
    (await testRun(db, "update plans set limits = json_set(limits, '$.whatsapp', json('true'))"));
    let n = 0; reply = () => json(200, { messages: [{ id: `wamid.E2E${++n}` }] });
    await enqueue(db, t.tenantId, 'whatsapp', '+201012345678', 'status_update', { code: 'X-1', name: 'Ali', status: 'ready' });
    await enqueue(db, t.tenantId, 'whatsapp', '+201098765432', 'status_update', { code: 'X-2', name: 'Mona', status: 'ready' });
    await retryDue(db, providers);
    expect(calls.filter((c) => c.url.includes('graph.facebook.com'))).toHaveLength(2);
    expect(JSON.parse(calls[0]!.body)).toMatchObject({ type: 'template', template: { name: 'codela_update', language: { code: 'ar' } } });
    expect((await row(db, 'wamid.E2E1')).status).toBe('sent');
    const hook = (statuses: object[], sig?: string) => { const body = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: { statuses } }] }] });
      return request(app).post('/api/v1/webhooks/whatsapp').set('content-type', 'application/json').set('x-hub-signature-256', sig ?? metaSignature('meta-app-secret', Buffer.from(body))).send(body); };
    // forged: wrong secret, missing header, and a valid signature over a different body
    expect((await hook([{ id: 'wamid.E2E1', status: 'delivered' }], metaSignature('not-the-secret', Buffer.from('{}')))).status).toBe(401);
    expect((await request(app).post('/api/v1/webhooks/whatsapp').set('content-type', 'application/json').send('{"entry":[]}')).status).toBe(401);
    expect((await hook([{ id: 'wamid.E2E1', status: 'read' }], metaSignature('meta-app-secret', Buffer.from('{"entry":[]}')))).status).toBe(401);
    expect((await row(db, 'wamid.E2E1')).status).toBe('sent');
    expect((await hook([{ id: 'wamid.E2E1', status: 'delivered' }, { id: 'wamid.E2E2', status: 'failed', errors: [{ code: 131026, title: 'Message undeliverable' }] }])).status).toBe(200);
    expect((await row(db, 'wamid.E2E1')).status).toBe('delivered'); expect((await row(db, 'wamid.E2E2'))).toMatchObject({ status: 'failed', lastError: 'Message undeliverable' });
    expect((await hook([{ id: 'wamid.E2E1', status: 'failed', errors: [{ title: 'late' }] }, { id: 'wamid.unknown', status: 'read' }])).status).toBe(200);
    expect((await row(db, 'wamid.E2E1')).status).toBe('delivered');
    expect(JSON.stringify((await db.select().from(notificationOutbox)))).not.toContain('WA-TOKEN');
  });
  it('Twilio SMS send registers our status callback → the callback signed for that exact URL moves the row; ErrorCode is kept on failure', async () => {
    const { app, db } = setup(); const t = await tenantClient(app, 'msg-sms', 'medical'); const providers = providersFromEnv(process.env, fake);
    (await testRun(db, "update plans set limits = json_set(limits, '$.sms', json('true'))"));
    let n = 0; reply = () => json(201, { sid: `SME2E${++n}` });
    await enqueue(db, t.tenantId, 'sms', '+201012345678', 'status_update', { code: 'X-1', name: 'Ali', status: 'ready' });
    await enqueue(db, t.tenantId, 'sms', '+201098765432', 'status_update', { code: 'X-2', name: 'Mona', status: 'ready' });
    await retryDue(db, providers);
    const callback = new URLSearchParams(calls[0]!.body).get('StatusCallback')!; expect(callback).toBe('https://api.example.com/api/v1/webhooks/twilio-status');
    const cb = (p: Record<string, string>, token = 'TW-SECRET') => request(app).post('/api/v1/webhooks/twilio-status').set('x-twilio-signature', twilioSignature(token, callback, p)).type('form').send(p);
    expect((await cb({ MessageSid: 'SME2E1', MessageStatus: 'delivered' }, 'wrong-token')).status).toBe(401);
    expect((await row(db, 'SME2E1')).status).toBe('sent');
    expect((await cb({ MessageSid: 'SME2E1', MessageStatus: 'delivered' })).status).toBe(200); expect((await row(db, 'SME2E1')).status).toBe('delivered');
    expect((await cb({ MessageSid: 'SME2E2', MessageStatus: 'undelivered', ErrorCode: '30003' })).status).toBe(200);
    expect((await row(db, 'SME2E2'))).toMatchObject({ status: 'failed', lastError: 'Twilio error 30003' });
  });
});

describe('live check (the one command that talks to the real service; here with a fake transport)', () => {
  let lines: string[]; const log = (s: string) => { lines.push(s); };
  beforeEach(() => { lines = []; }); afterEach(() => { vi.unstubAllEnvs(); });
  it('exits 2 without calling anything when keys are missing, 64 on a bad target', async () => {
    for (const t of ['paymob', 'whatsapp', 'sms', 'email']) { lines = []; expect(await liveCheck(t, [], {}, fake, log), t).toBe(2); expect(lines[0]).toMatch(/^NOT CONFIGURED/); }
    expect(calls).toHaveLength(0); expect(await liveCheck('nope', [], {}, fake, log)).toBe(64);
  });
  it('passes and fails clearly, and never prints a key', async () => {
    reply = (u) => (u.includes('graph.facebook.com') ? json(200, { display_phone_number: '+20 100 000 0000', verified_name: 'Codela Test', quality_rating: 'GREEN' }) : json(200, {}));
    expect(await liveCheck('whatsapp', [], { WHATSAPP_TOKEN: 'WA-SECRET-TOKEN', WHATSAPP_PHONE_NUMBER_ID: '1098' }, fake, log)).toBe(0);
    expect(lines[0]).toContain('Codela Test'); expect(calls[0]!.url).toContain('/1098?fields=');
    reply = () => json(401, { error: { message: 'Invalid OAuth access token' } });
    expect(await liveCheck('whatsapp', [], { WHATSAPP_TOKEN: 'WA-SECRET-TOKEN', WHATSAPP_PHONE_NUMBER_ID: '1098' }, fake, log)).toBe(1);
    expect(lines.at(-1)).toMatch(/^FAILED: WhatsApp Cloud API responded 401/); expect(lines.join('\n')).not.toContain('WA-SECRET-TOKEN');
    reply = (u) => (u.endsWith('/auth/tokens') ? json(201, { token: 'T' }) : u.endsWith('/orders') ? json(201, { id: 42 }) : json(201, { token: 'PK' }));
    lines = []; expect(await liveCheck('paymob', [], { PAYMOB_API_KEY: 'PM-SECRET', PAYMOB_INTEGRATION_ID: '1', PAYMOB_IFRAME_ID: '2', PAYMOB_HMAC_SECRET: 'H' }, fake, log)).toBe(0);
    expect(lines.join('\n')).toContain('Test order 42'); expect(lines.join('\n')).not.toContain('PM-SECRET');
  });
});
