import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { webhookEndpoints, type Db } from '@codela/db';
import { hasPermission } from '@codela/shared';
import { activeRole } from '../access';
import { enqueueWebhook } from '../outbox';
import type { EntityDef, ProductDef, RecordRow } from '../products/framework';

/*
 * Webhook events are the record changes every product already makes through products/store.ts (the one place records are
 * created, updated and deleted, next to the audit row): `<entity>.created`, `<entity>.updated`, `<entity>.deleted`, and
 * `<entity>.status_changed` when the status moves. No product declares events of its own, so the catalogue is the product's
 * entities. An endpoint only ever receives events of modules its creator may read, checked at the time of the change.
 */
export const RECORD_ACTIONS = ['created', 'updated', 'deleted', 'status_changed'] as const;
export type RecordAction = (typeof RECORD_ACTIONS)[number];
export const PING_EVENT = 'ping';

/** Every event a business of this product can subscribe to, limited to the modules `permissions` can read. */
export function eventCatalog(p: ProductDef, permissions: readonly string[]) {
  return p.entities.filter((e) => hasPermission(permissions, `${e.module}.read`))
    .map((e) => ({ entity: e.key, module: e.module, labelAr: e.labelAr, labelEn: e.labelEn, events: RECORD_ACTIONS.filter((a) => a !== 'status_changed' || 'status' in e.fields).map((a) => `${e.key}.${a}`) }));
}
/** Whether an endpoint's subscription list covers this event: exact type, `<entity>.*`, or `*`. */
export const subscribed = (events: readonly string[], type: string) => events.includes('*') || events.includes(type) || events.includes(`${type.split('.')[0]}.*`);

/** The record as a receiver sees it: no sensitive field, and for a sensitive entity (patients' files...) only its id, code and status. */
export function eventData(def: EntityDef, rec: RecordRow) {
  const fields = def.sensitive ? {} : Object.fromEntries(Object.entries(rec.data).filter(([k]) => def.fields[k] && !def.fields[k]!.sensitive));
  return { entity: def.key, id: rec.id, code: rec.code, ...(typeof rec.data.status === 'string' ? { status: rec.data.status } : {}), fields, createdAt: rec.createdAt, updatedAt: rec.updatedAt };
}

/**
 * Queues the webhook deliveries for one record change, inside the change's own transaction (so a rolled-back change sends nothing).
 * Costs one indexed read when the business has no active endpoint.
 */
export async function emitRecordEvent(db: Db, tenantId: string, def: EntityDef, action: 'created' | 'updated' | 'deleted', rec: RecordRow, previous?: RecordRow) {
  const eps = await db.select({ id: webhookEndpoints.id, events: webhookEndpoints.events, createdBy: webhookEndpoints.createdBy }).from(webhookEndpoints)
    .where(and(eq(webhookEndpoints.tenantId, tenantId), eq(webhookEndpoints.status, 'active')));
  if (!eps.length) return;
  const types: string[] = [`${def.key}.${action}`];
  const prevStatus = previous?.data.status; const status = rec.data.status;
  if (action === 'updated' && previous && typeof status === 'string' && status !== prevStatus) types.push(`${def.key}.status_changed`);
  const perms = new Map<string, string[]>(); const can = async (userId: string) => { if (!perms.has(userId)) perms.set(userId, (await activeRole(db, userId, tenantId))?.permissions ?? []); return hasPermission(perms.get(userId)!, `${def.module}.read`); };
  const data = eventData(def, rec);
  for (const type of types) {
    const body = { id: randomUUID(), type, createdAt: new Date().toISOString(), data: type.endsWith('.status_changed') ? { ...data, previousStatus: prevStatus ?? null } : data };
    for (const ep of eps) if (subscribed(ep.events, type) && await can(ep.createdBy)) await enqueueWebhook(db, tenantId, ep.id, type, body);
  }
}
