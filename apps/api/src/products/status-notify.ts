import type { EntityDef, HookCtx, ProductDef, RecordRow } from './framework';
import { enqueue } from '../outbox';
import { toE164 } from '../phone';

/** Customer messages sent when a record reaches a status. Pure configuration: which entity/field, who to tell, which statuses. Medical appointments and e-commerce orders have their own dedicated hooks. */
interface Rule { entity: string; field?: string; statuses: string[]; viaRef?: string; phoneField?: string; emailField?: string }
const RULES: Record<string, Rule[]> = {
  booking: [{ entity: 'appointment', statuses: ['confirmed', 'cancelled', 'completed'], viaRef: 'customerId' }],
  automotive: [{ entity: 'workOrder', statuses: ['ready', 'delivered'], viaRef: 'customerId' }],
  fleet: [{ entity: 'shipment', statuses: ['out_for_delivery', 'delivered', 'failed_attempt'], phoneField: 'recipientPhone' },
    { entity: 'shipment', statuses: ['delivered', 'failed_attempt', 'returned'], viaRef: 'senderId' }], // the merchant who sent it hears how it ended
  restaurant: [{ entity: 'order', statuses: ['ready', 'out_for_delivery'], phoneField: 'customerPhone' }],
};

/** Tells the person a record is about where it stands now: e-mail when they have one, else SMS to their phone. The one way a record event
 *  messages a customer (the rules below and the businesses' own automation rules). Returns the channel used, or null when there is no address. */
export async function messageAboutRecord(ctx: HookCtx, record: RecordRow, person: Record<string, unknown>, opts: { status: string; template?: string; phoneField?: string; emailField?: string; title?: unknown }): Promise<'email' | 'sms' | null> {
  const email = typeof person[opts.emailField ?? 'email'] === 'string' ? String(person[opts.emailField ?? 'email']) : '';
  const phone = toE164(String(person[opts.phoneField ?? 'phone'] ?? ''));
  const payload = { code: record.code, name: person.name ?? person.customerName ?? '', status: opts.status, date: record.data.date, time: record.data.startTime, ...(opts.title ? { title: opts.title } : {}) };
  const template = opts.template ?? 'status_update';
  if (email) { await enqueue(ctx.db, ctx.tenantId, 'email', email, template, payload); return 'email'; }
  if (phone) { await enqueue(ctx.db, ctx.tenantId, 'sms', phone, template, payload); return 'sms'; }
  return null;
}

async function notify(ctx: HookCtx, rule: Rule, record: RecordRow, previous?: RecordRow) {
  const status = String(record.data[rule.field ?? 'status'] ?? '');
  if (!previous || previous.data[rule.field ?? 'status'] === status || !rule.statuses.includes(status)) return;
  const person = rule.viaRef ? (await ctx.get(String(record.data[rule.viaRef])))?.data : record.data;
  if (!person) return;
  await messageAboutRecord(ctx, record, person, { status, phoneField: rule.phoneField, emailField: rule.emailField, template: rule.entity === 'appointment' && status === 'confirmed' ? 'appointment_confirmed' : 'status_update' });
}

/** Returns the product with the status-notification hooks composed onto its entities' own afterSave hooks. */
export function withStatusNotifications(p: ProductDef): ProductDef {
  const rules = RULES[p.slug]; if (!rules) return p;
  const entities = p.entities.map((e): EntityDef => {
    const mine = rules.filter((r) => r.entity === e.key); if (!mine.length) return e;
    return { ...e, afterSave: async (ctx, op) => { await e.afterSave?.(ctx, op); if (op.action === 'update') for (const rule of mine) await notify(ctx, rule, op.record, op.previous); } };
  });
  return { ...p, entities };
}
