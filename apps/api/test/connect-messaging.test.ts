import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { notificationOutbox } from '@codela/db';
import { setup, tenantClient } from './_helpers';
import { enqueue, retryDue, MAX_ATTEMPTS } from '../src/outbox';
import { PermanentSendError, providersFromEnv, resendEmail, twilioSms, whatsappCloud } from '../src/providers/notify';
import { liveCheck } from '../src/connect/live-check';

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
    db.$client.prepare("update plans set limits = json_set(limits, '$.sms', json('true'), '$.whatsapp', json('true'))").run();
    const payload = { code: 'X-1', name: 'Ali', status: 'ready' };
    enqueue(db, t.tenantId, 'whatsapp', '+201012345678', 'status_update', payload);
    enqueue(db, t.tenantId, 'sms', '01-bad', 'status_update', payload);
    await retryDue(db, providers);
    const rows = db.select().from(notificationOutbox).where(eq(notificationOutbox.tenantId, t.tenantId)).all().filter((r) => r.channel !== 'email');
    expect(rows.find((r) => r.channel === 'whatsapp')).toMatchObject({ status: 'sent', providerId: 'wamid.ABC', attempts: 1 });
    expect(rows.find((r) => r.channel === 'sms')).toMatchObject({ status: 'failed', attempts: MAX_ATTEMPTS, lastError: 'Recipient must be in E.164 format (+20...)' });
    reply = () => json(503, {}); enqueue(db, t.tenantId, 'sms', '+201012345678', 'status_update', payload); await retryDue(db, providers);
    const tmp = db.select().from(notificationOutbox).where(eq(notificationOutbox.toAddr, '+201012345678')).all().find((r) => r.channel === 'sms')!;
    expect(tmp).toMatchObject({ status: 'failed', attempts: 1 }); expect(tmp.lastError).not.toContain('TW-SECRET');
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
