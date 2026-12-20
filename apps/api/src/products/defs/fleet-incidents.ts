import { notifications } from '@codela/db';
import { latinDigits, productSetting, type EntityDef, type HookCtx, type ProductSetting } from '../framework';
import { enqueue, type Channel } from '../../outbox';

/*
 * Exceptions (plan 7.8 "إدارة الاستثناءات بتصعيد"): a late shipment, a lost or damaged parcel or a cash difference becomes an incident
 * with the department in charge, a deadline from Settings and a notice to the team. The hourly job (fleet-incidents.ts) opens the
 * late-delivery ones by itself and escalates any incident still open after its deadline. Closing one needs the written resolution.
 */
const G = { groupAr: 'الحوادث والتصعيد', groupEn: 'Incidents & escalation' };
const h = (labelAr: string, labelEn: string, d: number): ProductSetting => ({ ...G, labelAr, labelEn, hintAr: 'بعد المهلة دي الحادثة بتتصعّد لوحدها', hintEn: 'After this the incident is escalated automatically', min: 1, max: 720, default: d });
export const INCIDENT_SETTINGS: Record<string, ProductSetting> = {
  incidentDelayHours: h('مهلة حل التأخير (ساعات)', 'Hours to solve a delay', 24), incidentDamageHours: h('مهلة حل التلف (ساعات)', 'Hours to solve a damage', 24),
  incidentLossHours: h('مهلة حل الفقد (ساعات)', 'Hours to solve a loss', 4), incidentCodHours: h('مهلة حل فرق التحصيل (ساعات)', 'Hours to solve a cash difference', 4),
};
const DEPT: Record<string, string> = { delay: 'operations', lost: 'operations', damaged: 'operations', cod_mismatch: 'finance', complaint: 'customer_service', other: 'customer_service' };
const HOURS: Record<string, string> = { delay: 'incidentDelayHours', lost: 'incidentLossHours', damaged: 'incidentDamageHours', cod_mismatch: 'incidentCodHours', complaint: 'incidentDelayHours', other: 'incidentDelayHours' };
const OPEN = ['open', 'in_progress'];
const I_NEXT: Record<string, string[]> = { open: ['in_progress', 'resolved'], in_progress: ['resolved'] };

/** Who else hears about team events outside the app: a manager's e-mail, an operations phone for SMS or WhatsApp. Each recipient picks the events. */
export const alertRecipient: EntityDef = { key: 'alertRecipient', module: 'incidents', labelEn: 'Alert recipient', labelAr: 'مستلم التنبيهات', titleField: 'name', subtitleField: 'channel', filterable: ['channel', 'active'],
  fields: { name: { type: 'string', required: true, max: 120 }, channel: { type: 'enum', values: ['email', 'sms', 'whatsapp'], required: true }, address: { type: 'string', required: true, max: 200, contactOf: 'channel' },
    onIncident: { type: 'bool', default: true }, onEscalation: { type: 'bool', default: true }, onSettlement: { type: 'bool', default: false }, active: { type: 'bool', default: true } },
  beforeSave: (ctx, { data }) => {
    const a = String(data.address ?? '').trim();
    if (data.channel === 'email') { if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a)) ctx.fail(400, 'VALIDATION_ERROR', 'Enter a valid e-mail address', 'address'); return { ...data, address: a.toLowerCase() }; }
    const ph = latinDigits(a).replace(/[\s\-().]/g, ''); if (!/^\+?\d{7,15}$/.test(ph)) ctx.fail(400, 'VALIDATION_ERROR', 'Enter a valid mobile number', 'address'); return { ...data, address: ph }; // same rule as every phone field
  } };
const FLAG: Record<string, string> = { incident: 'onIncident', incident_escalated: 'onEscalation', settlement: 'onSettlement' };
/** Tells the whole team in the app (bilingual title, like the other automatic notices), and sends the same alert to every recipient who chose this kind of event. */
export const teamNotice = async (ctx: HookCtx, type: string, title: string, body = '') => {
  await ctx.db.insert(notifications).values({ tenantId: ctx.tenantId, userId: null, type, title, body });
  const flag = FLAG[type]; if (!flag) return;
  for (const r of await ctx.find('alertRecipient', { active: true })) if (r.data[flag] === true) await enqueue(ctx.db, ctx.tenantId, r.data.channel as Channel, String(r.data.address), 'team_alert', { title, body });
};

export const incident: EntityDef = { key: 'incident', module: 'incidents', labelEn: 'Incident', labelAr: 'حادثة', titleField: '$code', subtitleField: 'type', autoCode: 'IN-', noDelete: true,
  searchFields: ['description'], filterable: ['status', 'type', 'department', 'escalated', 'source', 'shipmentId', 'driverId'],
  immutableWhen: { field: 'status', values: ['resolved'] }, flow: I_NEXT,
  fields: { shipmentId: { type: 'ref', entity: 'shipment', essential: true }, type: { type: 'enum', values: ['delay', 'lost', 'damaged', 'cod_mismatch', 'complaint', 'other'], required: true },
    department: { type: 'enum', values: ['operations', 'finance', 'customer_service'] }, status: { type: 'enum', values: ['open', 'in_progress', 'resolved'], default: 'open' },
    escalated: { type: 'bool', readonly: true }, // listed with the status: what a supervisor scans for
    description: { type: 'text', essential: true }, amount: { type: 'money' }, resolution: { type: 'text' },
    source: { type: 'enum', values: ['manual', 'auto', 'driver'], readonly: true }, driverId: { type: 'ref', entity: 'driver', readonly: true }, dueAt: { type: 'datetime', readonly: true }, escalatedAt: { type: 'datetime', readonly: true }, resolvedAt: { type: 'datetime', readonly: true }, resolutionMinutes: { type: 'int', readonly: true } },
  beforeSave: async (ctx, { action, data, existing }) => {
    if (action === 'create') {
      const s = data.shipmentId ? await ctx.get(String(data.shipmentId)) : undefined;
      if (s && (await ctx.find('incident', { shipmentId: s.id, type: data.type })).some((i) => OPEN.includes(String(i.data.status)))) ctx.fail(409, 'INCIDENT_OPEN', 'This shipment already has an open incident of this type');
      const hours = await productSetting(ctx, INCIDENT_SETTINGS, HOURS[String(data.type)]);
      return { ...data, department: data.department ?? DEPT[String(data.type)], status: 'open', source: 'manual', escalated: false, driverId: s?.data.driverId ?? null, dueAt: new Date(ctx.now.getTime() + hours * 3_600_000).toISOString() };
    }
    const out: Record<string, unknown> = { ...existing!.data, ...data, shipmentId: existing!.data.shipmentId, type: existing!.data.type };
    const prev = String(existing!.data.status), next = String(out.status);
    if (next !== prev) {
      if (!I_NEXT[prev]?.includes(next)) ctx.fail(409, 'INVALID_TRANSITION', `Cannot change incident from ${prev} to ${next}`);
      if (next === 'resolved') {
        if (!String(out.resolution ?? '').trim()) ctx.fail(400, 'VALIDATION_ERROR', 'Write how the incident was resolved', 'resolution');
        out.resolvedAt = ctx.now.toISOString(); out.resolutionMinutes = Math.max(0, Math.round((ctx.now.getTime() - Date.parse(String(existing!.createdAt))) / 60_000));
      }
    }
    return out;
  },
  afterSave: async (ctx, { action, record }) => {
    if (action !== 'create') return;
    const s = record.data.shipmentId ? await ctx.get(String(record.data.shipmentId)) : undefined; const on = s ? ` — ${s.code}` : '';
    await teamNotice(ctx, 'incident', `حادثة جديدة ${record.code}${on} / New incident ${record.code}${on}`, String(record.data.description ?? ''));
  } };
