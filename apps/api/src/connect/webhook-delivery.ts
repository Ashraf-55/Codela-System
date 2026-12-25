import { createHmac, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import type { LookupFunction } from 'node:net';
import { and, eq } from 'drizzle-orm';
import { auditLogs, notificationOutbox, tenants, webhookEndpoints, type Db, runQuery, getOne } from '@codela/db';
import { notifyTenant } from '../notify';
import { unseal } from '../secrets';
import { checkWebhookUrl, defaultResolve, resolvePublic, type Resolve } from './ssrf';

/*
 * Outbound webhook delivery (Codela Connect). A delivery is a notification_outbox row with channel 'webhook' (to_addr = endpoint id,
 * template = event type, payload = the event body): the outbox's own worker sends it and retries it with its back-off. Nothing here
 * imports product code (the outbox is infrastructure, audit M-1).
 *
 * Signature (what a receiver checks): header `Codela-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`.
 * Receivers should reject a timestamp older than 5 minutes (replay) and compare in constant time; `verifyWebhookSignature` does both.
 */
export const WEBHOOK_MAX_ATTEMPTS = 6; // 1, 2, 4, 8, 16, 32 minutes after the event (the outbox's 2^attempts back-off)
export const DISABLE_AFTER = 5; // deliveries in a row that used up every attempt: the endpoint is switched off and the business told
export const MAX_BODY_BYTES = 256 * 1024;
export const TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 16 * 1024; // read at most this much of the receiver's answer
export const SIGNATURE_TOLERANCE_S = 300;

export function signWebhook(secret: string, timestamp: number, body: string): string {
  return `t=${timestamp},v1=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;
}
/** Receiver-side check (also documented for integrators): a valid v1 signature over this exact body, at most `toleranceS` old. */
export function verifyWebhookSignature(secret: string, header: string | undefined, body: string, nowS = Math.floor(Date.now() / 1000), toleranceS = SIGNATURE_TOLERANCE_S): boolean {
  if (!secret || !header) return false;
  const parts = Object.fromEntries(header.split(',').map((p) => { const i = p.indexOf('='); return [p.slice(0, i).trim(), p.slice(i + 1).trim()]; }));
  const t = Number(parts.t); if (!Number.isInteger(t) || Math.abs(nowS - t) > toleranceS || typeof parts.v1 !== 'string') return false;
  const want = Buffer.from(signWebhook(secret, t, body).split('v1=')[1]!), got = Buffer.from(parts.v1);
  return want.length === got.length && timingSafeEqual(want, got);
}

export interface SendResult { status?: number; error?: string }
/** Sends one signed POST. Implementations: `httpSender` (real, SSRF-checked); tests inject a fake. */
export type WebhookSender = (url: string, headers: Record<string, string>, body: string) => Promise<SendResult>;

/**
 * The real sender: SSRF checks (scheme, port, every resolved address public), a connection pinned to the checked address, no redirects
 * followed (a 3xx counts as a failure), a 10 s time limit, and at most 16 KB of the answer read. `allowPrivate` exists for tests only.
 */
export function httpSender(o: { resolve?: Resolve; allowPrivate?: boolean; timeoutMs?: number; production?: boolean } = {}): WebhookSender {
  return async (raw, headers, body) => {
    const chk = checkWebhookUrl(raw, { production: o.production }); if (!chk.ok && !o.allowPrivate) return { error: chk.reason };
    const url = new URL(raw);
    let address: string | undefined;
    if (!o.allowPrivate) { const r = await resolvePublic(url, o.resolve ?? defaultResolve); if (!r.ok) return { error: r.reason }; address = r.address; }
    if (Buffer.byteLength(body) > MAX_BODY_BYTES) return { error: 'The event is larger than 256 KB' };
    const pinned: LookupFunction | undefined = address ? ((_h, opts, cb) => { const fam = address!.includes(':') ? 6 : 4; if ((opts as { all?: boolean })?.all) (cb as unknown as (e: null, a: { address: string; family: number }[]) => void)(null, [{ address: address!, family: fam }]); else cb(null, address!, fam); }) : undefined;
    const mod = url.protocol === 'https:' ? https : http;
    return new Promise<SendResult>((resolve) => {
      let done = false; const finish = (r: SendResult) => { if (!done) { done = true; resolve(r); } };
      const req = mod.request(url, { method: 'POST', headers: { ...headers, 'content-length': String(Buffer.byteLength(body)) }, lookup: pinned, timeout: o.timeoutMs ?? TIMEOUT_MS, servername: url.hostname }, (res) => {
        const status = res.statusCode ?? 0; let size = 0; const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => { size += c.length; if (size <= MAX_RESPONSE_BYTES) chunks.push(c); else res.destroy(); });
        const end = () => { const text = Buffer.concat(chunks).toString('utf8').slice(0, 200).replace(/\s+/g, ' ').trim(); finish(status >= 200 && status < 300 ? { status } : { status, error: `HTTP ${status}${text ? `: ${text}` : ''}` }); };
        res.on('end', end); res.on('close', end); res.on('error', end);
      });
      req.on('timeout', () => { req.destroy(); finish({ error: `No answer within ${Math.round((o.timeoutMs ?? TIMEOUT_MS) / 1000)} s` }); });
      req.on('error', (e) => finish({ error: `Connection failed: ${(e as NodeJS.ErrnoException).code ?? 'error'}` }));
      req.end(body);
    });
  };
}

type Row = typeof notificationOutbox.$inferSelect;
const set = async (db: Db, id: string, v: Partial<Row>) => await runQuery(db.update(notificationOutbox).set(v).where(eq(notificationOutbox.id, id)));

/** One attempt at a webhook delivery row: sign, send, record the status code; after the last attempt count the failure against the endpoint. */
export async function deliverWebhookRow(db: Db, row: Row, send: WebhookSender, now = new Date()): Promise<void> {
  const ep = await getOne(db.select().from(webhookEndpoints).where(and(eq(webhookEndpoints.id, row.toAddr), eq(webhookEndpoints.tenantId, row.tenantId))));
  if (!ep || ep.status !== 'active') return void await set(db, row.id, { status: 'failed', attempts: WEBHOOK_MAX_ATTEMPTS, lastError: ep ? 'The endpoint is switched off' : 'The endpoint was removed' });
  const secret = unseal(ep.secret); // never logged, never returned
  if (!secret) return void await set(db, row.id, { status: 'no_provider', lastError: 'Webhook signing is not configured on the server (SECRETS_KEY)' });
  const body = JSON.stringify(row.payload); const ts = Math.floor(now.getTime() / 1000);
  const headers = { 'content-type': 'application/json', 'user-agent': 'Codela-Webhooks/1.0', 'codela-event': row.template, 'codela-delivery': row.id, 'codela-signature': signWebhook(secret, ts, body) };
  let r: SendResult; try { r = await send(ep.url, headers, body); } catch (e) { r = { error: String((e as Error)?.message ?? e) }; }
  const attempts = row.attempts + 1;
  if (!r.error && r.status !== undefined && r.status >= 200 && r.status < 300) {
    await set(db, row.id, { status: 'sent', attempts, sentAt: now.toISOString(), lastError: null, responseStatus: r.status });
    await db.update(webhookEndpoints).set({ failureCount: 0, lastDeliveryAt: now.toISOString() }).where(eq(webhookEndpoints.id, ep.id));
    return;
  }
  await set(db, row.id, { status: 'failed', attempts, lastError: String(r.error ?? `HTTP ${r.status}`).slice(0, 300), responseStatus: r.status ?? null });
  if (attempts < WEBHOOK_MAX_ATTEMPTS) return;
  const failures = ep.failureCount + 1;
  if (failures < DISABLE_AFTER) return void await runQuery(db.update(webhookEndpoints).set({ failureCount: failures }).where(eq(webhookEndpoints.id, ep.id)));
  const reason = `${failures} deliveries in a row failed`;
  await db.update(webhookEndpoints).set({ failureCount: failures, status: 'disabled', disabledReason: reason }).where(and(eq(webhookEndpoints.id, ep.id), eq(webhookEndpoints.status, 'active')));
  await db.insert(auditLogs).values({ action: 'webhook.disabled', tenantId: ep.tenantId, actorId: null, entity: 'webhook_endpoint', entityId: ep.id, meta: { reason } });
  const ar = (await getOne(db.select({ l: tenants.locale }).from(tenants).where(eq(tenants.id, ep.tenantId))))?.l !== 'en';
  await notifyTenant(db, ep.tenantId, 'webhook_disabled', ar ? 'تم إيقاف رابط Webhook بعد فشل متكرر' : 'A webhook endpoint was switched off after repeated failures',
    ar ? `${new URL(ep.url).host}: فشل ${failures} إرسالات متتالية. أصلح المستقبِل ثم أعد تشغيله من الإعدادات ← المطورين.` : `${new URL(ep.url).host}: ${failures} deliveries in a row failed. Fix the receiver, then switch it back on in Settings → Developers.`);
}
