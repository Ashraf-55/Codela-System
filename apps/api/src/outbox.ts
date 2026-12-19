import { Router } from 'express';
import { and, asc, desc, eq, lte, ne, or } from 'drizzle-orm';
import { notificationOutbox, tenants, type Db, getOne, runQuery } from '@codela/db';
import { HttpError, conflict, notFound } from './errors';
import { getEntitlements } from './entitlements';
import { requirePermission } from './auth';
import { renderTemplate, type Message } from './templates';
import { WEBHOOK_MAX_ATTEMPTS, deliverWebhookRow, httpSender, type WebhookSender } from './connect/webhook-delivery';

export type Channel = 'email' | 'sms' | 'whatsapp';
/** Outbound webhooks (Codela Connect) ride the same queue: channel 'webhook', to_addr = endpoint id, template = event type. */
export const WEBHOOK_CHANNEL = 'webhook';
export type { Message };
/** Real providers (SMTP, an SMS aggregator, WhatsApp Business API) implement this. None ships connected: see DEPLOYMENT.md. */
export interface NotificationProvider { send(m: Message): Promise<void | { id?: string }> }
export type Providers = Partial<Record<Channel, NotificationProvider>> & { /** how webhook deliveries are sent; default: the SSRF-checked HTTPS sender */ webhook?: WebhookSender };
export const MAX_ATTEMPTS = 3;
/** At most this many messages per worker pass or per request dispatch; the rest wait for the next minute (P0-4). */
export const RETRY_BATCH = 200;
const ENTITLEMENT: Record<Channel, string | null> = { email: null, sms: 'sms', whatsapp: 'whatsapp' };

/** Queue a message (safe inside a transaction). Delivery happens afterwards via dispatchQueued. */
/** Template -> the preference key that can switch it off (account e-mails such as verify/reset/billing are never switched off). */
const PREF_OF: Record<string, 'reminders' | 'orders'> = { appointment_reminder: 'reminders', appointment_confirmed: 'reminders', booking_created: 'reminders', order_update: 'orders', status_update: 'orders' };
/** Entitlement and preferences decide a message's first status; worked out once per batch. */
async function statusFor(db: Db, tenantId: string, channel: Channel, template: string): Promise<string> {
  const ent = ENTITLEMENT[channel]; const entitled = !ent || (await getEntitlements(db, tenantId)).limits[ent] === true;
  const prefs = (await getOne(db.select({ p: tenants.notifyPrefs }).from(tenants).where(eq(tenants.id, tenantId))))?.p ?? {};
  const kind = PREF_OF[template]; const optedOut = prefs[channel] === false || (kind !== undefined && prefs[kind] === false);
  return optedOut ? 'opted_out' : entitled ? 'queued' : 'not_entitled';
}
export async function enqueue(db: Db, tenantId: string, channel: Channel, to: string, template: string, payload: Record<string, unknown>) {
  await db.insert(notificationOutbox).values({ tenantId, channel, toAddr: to, template, payload, status: await statusFor(db, tenantId, channel, template) });
}
/** The same as enqueue for many recipients of one template (a campaign): the plan and preferences are read once, not per message (P0-5). */
export async function enqueueMany(db: Db, tenantId: string, channel: Channel, template: string, items: { to: string; payload: Record<string, unknown> }[]) {
  if (!items.length) return; const status = await statusFor(db, tenantId, channel, template);
  for (let i = 0; i < items.length; i += 500) await db.insert(notificationOutbox).values(items.slice(i, i + 500).map((m) => ({ tenantId, channel, toAddr: m.to, template, payload: m.payload, status })));
}
/** Account-security mail (verification, password reset): ignores the tenant's notification preferences and plan entitlements - a business must never be able to switch off its own password reset. */
export async function enqueueSystem(db: Db, tenantId: string, to: string, template: string, payload: Record<string, unknown>) {
  await db.insert(notificationOutbox).values({ tenantId, channel: 'email', toAddr: to, template, payload, status: 'queued' });
}
/** Queue one webhook delivery (safe inside a transaction, like enqueue). Sent by the same worker, with the same back-off, up to WEBHOOK_MAX_ATTEMPTS. */
export async function enqueueWebhook(db: Db, tenantId: string, endpointId: string, eventType: string, payload: Record<string, unknown>) {
  return (await getOne(db.insert(notificationOutbox).values({ tenantId, channel: WEBHOOK_CHANNEL, toAddr: endpointId, template: eventType, payload, status: 'queued' }).returning({ id: notificationOutbox.id }))).id;
}
let defaultSender: WebhookSender | undefined;
async function deliver(db: Db, providers: Providers, row: typeof notificationOutbox.$inferSelect) {
  if (row.channel === WEBHOOK_CHANNEL) return deliverWebhookRow(db, row, providers.webhook ?? (defaultSender ??= httpSender()));
  const provider = providers[row.channel as Channel];
  if (!provider) return void await runQuery(db.update(notificationOutbox).set({ status: 'no_provider' }).where(eq(notificationOutbox.id, row.id)));
  const rendered = await renderTemplate(db, row.template, row.channel, row.payload);
  if (!rendered) return void await runQuery(db.update(notificationOutbox).set({ status: 'failed', attempts: MAX_ATTEMPTS, lastError: `Unknown template ${row.template}` }).where(eq(notificationOutbox.id, row.id)));
  const msg = { ...rendered, to: row.toAddr };
  try { const sent = await provider.send(msg); await db.update(notificationOutbox).set({ status: 'sent', attempts: row.attempts + 1, sentAt: new Date().toISOString(), lastError: null, providerId: sent && sent.id ? sent.id : null }).where(eq(notificationOutbox.id, row.id)); }
  catch (e) { // a permanent failure (bad recipient, invalid request) uses up the attempts at once: sending it again cannot succeed
    const permanent = (e as { permanent?: boolean })?.permanent === true;
    await db.update(notificationOutbox).set({ status: 'failed', attempts: permanent ? Math.max(MAX_ATTEMPTS, row.attempts + 1) : row.attempts + 1, lastError: String((e as Error).message).slice(0, 300) }).where(eq(notificationOutbox.id, row.id)); }
}
/** Delivers one queued row now (e.g. a webhook test event), through the same path as the worker. */
export async function deliverNow(db: Db, providers: Providers, id: string) {
  const row = await getOne(db.select().from(notificationOutbox).where(eq(notificationOutbox.id, id))); if (row && row.status === 'queued') await deliver(db, providers, row);
  return await getOne(db.select().from(notificationOutbox).where(eq(notificationOutbox.id, id)));
}
export async function dispatchQueued(db: Db, providers: Providers, tenantId: string) {
  for (const row of await db.select().from(notificationOutbox).where(and(eq(notificationOutbox.tenantId, tenantId), eq(notificationOutbox.status, 'queued'))).orderBy(asc(notificationOutbox.createdAt)).limit(RETRY_BATCH)) await deliver(db, providers, row);
}
/** Worker pass: delivers queued messages (any tenant) and re-sends failed ones that have attempts left, with back-off of 2^attempts minutes from creation.
 *  The choice is made in SQL on outbox_status_ix, oldest first, RETRY_BATCH at a time: exhausted messages are never read again (P0-4). */
export async function retryDue(db: Db, providers: Providers, now = new Date()) {
  // messages get MAX_ATTEMPTS tries; webhook deliveries keep going to WEBHOOK_MAX_ATTEMPTS on the same back-off
  const due = Array.from({ length: WEBHOOK_MAX_ATTEMPTS }, (_, a) => and(eq(notificationOutbox.status, 'failed'), eq(notificationOutbox.attempts, a), lte(notificationOutbox.createdAt, new Date(now.getTime() - 2 ** a * 60_000).toISOString()), ...(a >= MAX_ATTEMPTS ? [eq(notificationOutbox.channel, WEBHOOK_CHANNEL)] : [])));
  const rows = await db.select().from(notificationOutbox).where(or(eq(notificationOutbox.status, 'queued'), ...due)).orderBy(asc(notificationOutbox.createdAt)).limit(RETRY_BATCH);
  for (const row of rows) await deliver(db, providers, row);
  return rows.length;
}
export function outboxRouter(db: Db, providers: Providers) {
  const r = Router();
  r.get('/tenant/outbox', requirePermission('tenant.settings'), async (req, res) => res.json({ data: await db.select({ id: notificationOutbox.id, channel: notificationOutbox.channel, toAddr: notificationOutbox.toAddr, template: notificationOutbox.template, status: notificationOutbox.status, attempts: notificationOutbox.attempts, lastError: notificationOutbox.lastError, createdAt: notificationOutbox.createdAt, sentAt: notificationOutbox.sentAt })
    .from(notificationOutbox).where(and(eq(notificationOutbox.tenantId, req.auth!.tenantId), ne(notificationOutbox.channel, WEBHOOK_CHANNEL))).orderBy(desc(notificationOutbox.createdAt)).limit(100) })); // messages only: webhook deliveries have their own log (Settings → Developers)
  r.post('/tenant/outbox/:id/retry', requirePermission('tenant.settings'), async (req, res, next) => {
    try {
      const row = await getOne(db.select().from(notificationOutbox).where(and(eq(notificationOutbox.id, String(req.params.id)), eq(notificationOutbox.tenantId, req.auth!.tenantId), ne(notificationOutbox.channel, WEBHOOK_CHANNEL)))); if (!row) throw notFound('Message not found');
      if (row.status !== 'failed' && row.status !== 'no_provider') throw conflict('Only failed messages can be retried');
      if (row.attempts >= MAX_ATTEMPTS) throw new HttpError(409, 'CONFLICT', 'Maximum attempts reached');
      await deliver(db, providers, row); res.json({ data: { ok: true } });
    } catch (e) { next(e); }
  });
  return r;
}
