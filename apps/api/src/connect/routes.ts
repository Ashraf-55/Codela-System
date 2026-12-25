import { randomBytes } from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { auditLogs, notificationOutbox, webhookEndpoints, type Db, runQuery, getOne, withTransaction } from '@codela/db';
import { hasPermission } from '@codela/shared';
import { requirePermission } from '../auth';
import { HttpError, badRequest, conflict, notFound } from '../errors';
import { WEBHOOK_CHANNEL, deliverNow, enqueueWebhook, type Providers } from '../outbox';
import { productOf } from '../products/routes';
import { keyGrantable, permissionCatalog } from '../roles';
import { seal, secretsKeyReady } from '../secrets';
import { recipesFor } from './recipes';
import { assertWithinLimit } from '../entitlements';
import { MAX_ACTIVE_KEYS, countActiveKeys, insertApiKey, listApiKeys, revokeApiKey } from './api-keys';
import { PING_EVENT, eventCatalog } from './events';
import { checkWebhookUrl } from './ssrf';
import { DISABLE_AFTER, WEBHOOK_MAX_ATTEMPTS } from './webhook-delivery';

/*
 * Settings → Developers (Codela Connect): API keys and outbound webhooks. Every route needs `developers.manage` and a signed-in
 * person (API keys cannot reach these paths, see api-keys.ts keyMayCall). A key or a signing secret is returned once, when it
 * is made, and never again; neither is ever written to the audit log or the request log.
 */
export const MAX_ENDPOINTS = 10;
const wrap = (fn: (req: Request, res: Response) => Promise<unknown> | unknown) => async (req: Request, res: Response, next: NextFunction) => { try { await fn(req, res); } catch (e) { next(e); } };
const newSecret = () => `whsec_${randomBytes(32).toString('base64url')}`;

export function developersRouter(db: Db, providers: Providers) {
  const r = Router();
  r.use(requirePermission('developers.manage'));
  const audit = async (req: Request, action: string, entity: string, entityId: string, meta: Record<string, unknown>) => await runQuery(db.insert(auditLogs).values({ action, tenantId: req.auth!.tenantId, actorId: req.auth!.userId, entity, entityId, meta }));
  const perms = (req: Request) => req.auth!.permissions;
  /** Scopes a key made by this person may carry: what the product offers a key, limited to what they hold themselves. */
  const scopeChoices = async (req: Request) => { const p = await productOf(db, req.auth!.tenantId); const ok = keyGrantable(p); const cat = permissionCatalog(p);
    return { modules: cat.modules.map((m) => ({ ...m, actions: m.actions.filter((a) => ok.has(`${m.module}.${a}`) && hasPermission(perms(req), `${m.module}.${a}`)) })).filter((m) => m.actions.length),
      core: cat.core.filter((c) => ok.has(c) && hasPermission(perms(req), c)) }; };
  const allowedEvents = async (req: Request) => { const cat = eventCatalog(await productOf(db, req.auth!.tenantId), perms(req)); return new Set(['*', ...cat.flatMap((e) => [`${e.entity}.*`, ...e.events])]); };

  r.get('/catalog', wrap(async (req, res) => { const events = eventCatalog(await productOf(db, req.auth!.tenantId), perms(req)); res.json({ data: { scopes: await scopeChoices(req), events, recipes: recipesFor(events), webhooksReady: secretsKeyReady(),
    limits: { keys: MAX_ACTIVE_KEYS, endpoints: MAX_ENDPOINTS, attempts: WEBHOOK_MAX_ATTEMPTS, disableAfter: DISABLE_AFTER }, production: process.env.NODE_ENV === 'production' } }); }));

  // ---- API keys ----
  r.get('/keys', wrap(async (req, res) => res.json({ data: await listApiKeys(db, req.auth!.tenantId) })));
  const keyBody = z.object({ name: z.string().trim().min(2).max(60), scopes: z.array(z.string().max(80)).min(1).max(200), expiresInDays: z.number().int().min(1).max(730).nullish() });
  r.post('/keys', wrap(async (req, res) => {
    const b = keyBody.parse(req.body); const t = req.auth!.tenantId;
    const ch = await scopeChoices(req); const ok = new Set([...ch.modules.flatMap((m) => m.actions.map((a) => `${m.module}.${a}`)), ...ch.core]);
    const scopes = [...new Set(b.scopes)]; const bad = scopes.filter((s) => !ok.has(s));
    if (bad.length) throw badRequest(`These permissions cannot be given to this key: ${bad.slice(0, 5).join(', ')}`);
    if (await countActiveKeys(db, t) >= MAX_ACTIVE_KEYS) throw conflict(`At most ${MAX_ACTIVE_KEYS} active API keys; revoke one first`);
    await assertWithinLimit(db, t, 'maxApiKeys'); // the plan's own limit, when it sets one
    const expiresAt = b.expiresInDays ? new Date(Date.now() + b.expiresInDays * 86_400_000).toISOString() : null;
    const { row, key } = await insertApiKey(db, { tenantId: t, createdBy: req.auth!.userId, name: b.name, scopes: scopes.sort(), expiresAt });
    await audit(req, 'api_key.created', 'api_key', row.id, { name: row.name, prefix: row.prefix, scopes: row.scopes, expiresAt }); // never the key itself
    res.status(201).json({ data: { id: row.id, name: row.name, prefix: row.prefix, scopes: row.scopes, expiresAt, createdAt: row.createdAt, key } });
  }));
  r.post('/keys/:id/revoke', wrap(async (req, res) => {
    const row = await revokeApiKey(db, req.auth!.tenantId, String(req.params.id)); if (!row) throw notFound('API key not found or already revoked');
    await audit(req, 'api_key.revoked', 'api_key', row.id, { name: row.name, prefix: row.prefix }); res.json({ data: { id: row.id, revokedAt: row.revokedAt } });
  }));

  // ---- webhooks ----
  const view = (e: typeof webhookEndpoints.$inferSelect) => ({ id: e.id, url: e.url, description: e.description, events: e.events, status: e.status, failureCount: e.failureCount, disabledReason: e.disabledReason, lastDeliveryAt: e.lastDeliveryAt, createdAt: e.createdAt });
  const endpointOf = async (req: Request) => { const e = await getOne(db.select().from(webhookEndpoints).where(and(eq(webhookEndpoints.id, String(req.params.id)), eq(webhookEndpoints.tenantId, req.auth!.tenantId)))); if (!e) throw notFound('Webhook endpoint not found'); return e; };
  const needSecrets = () => { if (!secretsKeyReady()) throw new HttpError(501, 'NOT_CONFIGURED', 'Webhooks are not available yet: the server has no SECRETS_KEY to protect signing secrets'); };
  const urlOk = (url: string) => { const c = checkWebhookUrl(url); if (!c.ok) throw new HttpError(400, 'VALIDATION_ERROR', c.reason, { url: [c.reason] }); return c.url.toString(); };
  const eventsOk = async (req: Request, events: string[]) => { const ok = await allowedEvents(req); const bad = events.filter((x) => !ok.has(x)); if (bad.length) throw badRequest(`Unknown or not allowed events: ${bad.slice(0, 5).join(', ')}`); return [...new Set(events)].sort(); };
  const hostOf = (u: string) => new URL(u).host;

  r.get('/webhooks', wrap(async (req, res) => res.json({ data: (await db.select().from(webhookEndpoints).where(eq(webhookEndpoints.tenantId, req.auth!.tenantId)).orderBy(desc(webhookEndpoints.createdAt))).map(view) })));
  const epBody = z.object({ url: z.string().trim().min(8).max(500), description: z.string().trim().max(120).nullish(), events: z.array(z.string().max(80)).min(1).max(300) });
  r.post('/webhooks', wrap(async (req, res) => {
    needSecrets(); const b = epBody.parse(req.body); const t = req.auth!.tenantId;
    const url = urlOk(b.url); const events = await eventsOk(req, b.events);
    if ((await db.select({ id: webhookEndpoints.id }).from(webhookEndpoints).where(eq(webhookEndpoints.tenantId, t))).length >= MAX_ENDPOINTS) throw conflict(`At most ${MAX_ENDPOINTS} webhook endpoints`);
    await assertWithinLimit(db, t, 'maxWebhooks');
    const secret = newSecret();
    const row = await getOne(db.insert(webhookEndpoints).values({ tenantId: t, createdBy: req.auth!.userId, url, description: b.description ?? null, events, secret: seal(secret) }).returning());
    await audit(req, 'webhook.created', 'webhook_endpoint', row.id, { host: hostOf(url), events });
    res.status(201).json({ data: { ...view(row), secret } }); // shown once
  }));
  r.patch('/webhooks/:id', wrap(async (req, res) => {
    const e = await endpointOf(req); const b = epBody.partial().extend({ status: z.enum(['active', 'disabled']).optional() }).parse(req.body);
    const set: Partial<typeof webhookEndpoints.$inferInsert> = {};
    if (b.url !== undefined) set.url = urlOk(b.url);
    if (b.events !== undefined) set.events = await eventsOk(req, b.events);
    if (b.description !== undefined) set.description = b.description ?? null;
    if (b.status === 'active' && e.status !== 'active') Object.assign(set, { status: 'active', failureCount: 0, disabledReason: null });
    if (b.status === 'disabled' && e.status !== 'disabled') Object.assign(set, { status: 'disabled', disabledReason: 'Switched off by the business' });
    if (!Object.keys(set).length) return void res.json({ data: view(e) });
    const row = await getOne(db.update(webhookEndpoints).set(set).where(eq(webhookEndpoints.id, e.id)).returning());
    await audit(req, 'webhook.updated', 'webhook_endpoint', e.id, { host: hostOf(row.url), events: row.events, status: row.status }); res.json({ data: view(row) });
  }));
  r.post('/webhooks/:id/rotate-secret', wrap(async (req, res) => {
    needSecrets(); const e = await endpointOf(req); const secret = newSecret();
    await db.update(webhookEndpoints).set({ secret: seal(secret) }).where(eq(webhookEndpoints.id, e.id));
    await audit(req, 'webhook.secret_rotated', 'webhook_endpoint', e.id, { host: hostOf(e.url) }); res.json({ data: { id: e.id, secret } }); // shown once
  }));
  r.delete('/webhooks/:id', wrap(async (req, res) => {
    const e = await endpointOf(req);
    await withTransaction(db, async (tx) => {
      // deliveries still waiting are closed, not deleted: the log keeps them
      await tx.update(notificationOutbox).set({ status: 'failed', attempts: WEBHOOK_MAX_ATTEMPTS, lastError: 'The endpoint was removed' }).where(and(eq(notificationOutbox.tenantId, e.tenantId), eq(notificationOutbox.channel, WEBHOOK_CHANNEL), eq(notificationOutbox.toAddr, e.id), eq(notificationOutbox.status, 'queued')));
      await tx.delete(webhookEndpoints).where(eq(webhookEndpoints.id, e.id));
    });
    await audit(req, 'webhook.deleted', 'webhook_endpoint', e.id, { host: hostOf(e.url) }); res.json({ data: { ok: true } });
  }));
  /** Sends a `ping` event now and answers with the delivery (status code, error), so the business sees at once whether the receiver works. */
  r.post('/webhooks/:id/test', wrap(async (req, res) => {
    needSecrets(); const e = await endpointOf(req); if (e.status !== 'active') throw conflict('Switch the endpoint on first');
    const id = await enqueueWebhook(db, e.tenantId, e.id, PING_EVENT, { id: randomBytes(16).toString('hex'), type: PING_EVENT, createdAt: new Date().toISOString(), data: { endpointId: e.id } });
    res.json({ data: deliveryView((await deliverNow(db, providers, id))!) });
  }));

  // ---- delivery log ----
  const deliveryView = (d: typeof notificationOutbox.$inferSelect) => ({ id: d.id, endpointId: d.toAddr, event: d.template, status: d.status, attempts: d.attempts, responseStatus: d.responseStatus, lastError: d.lastError, createdAt: d.createdAt, sentAt: d.sentAt });
  r.get('/deliveries', wrap(async (req, res) => {
    const q = z.object({ endpointId: z.string().max(64).optional(), status: z.enum(['queued', 'sent', 'failed', 'no_provider']).optional() }).parse(req.query);
    const rows = await db.select().from(notificationOutbox).where(and(eq(notificationOutbox.tenantId, req.auth!.tenantId), eq(notificationOutbox.channel, WEBHOOK_CHANNEL),
      ...(q.endpointId ? [eq(notificationOutbox.toAddr, q.endpointId)] : []), ...(q.status ? [eq(notificationOutbox.status, q.status)] : []))).orderBy(desc(notificationOutbox.createdAt)).limit(100);
    res.json({ data: rows.map(deliveryView) });
  }));
  /** Sends the same event again as a new delivery (same event id, so a receiver can tell it is a repeat). */
  r.post('/deliveries/:id/redeliver', wrap(async (req, res) => {
    const d = await getOne(db.select().from(notificationOutbox).where(and(eq(notificationOutbox.id, String(req.params.id)), eq(notificationOutbox.tenantId, req.auth!.tenantId), eq(notificationOutbox.channel, WEBHOOK_CHANNEL))));
    if (!d) throw notFound('Delivery not found');
    const e = await getOne(db.select().from(webhookEndpoints).where(and(eq(webhookEndpoints.id, d.toAddr), eq(webhookEndpoints.tenantId, d.tenantId))));
    if (!e) throw notFound('Webhook endpoint not found'); if (e.status !== 'active') throw conflict('Switch the endpoint on first');
    const id = await enqueueWebhook(db, d.tenantId, d.toAddr, d.template, d.payload); await audit(req, 'webhook.redelivered', 'webhook_endpoint', e.id, { event: d.template, from: d.id });
    res.json({ data: deliveryView((await deliverNow(db, providers, id))!) });
  }));
  return r;
}
