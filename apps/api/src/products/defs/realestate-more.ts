import { tenantLocalNow, type EntityDef, type HookCtx, type RecordRow } from '../framework';
import { addMonths, splitAmount } from '../shared/estate-math';
import { forEachSeq } from '../../async-seq';

// Real estate, the rest of plan 7.5: developers, project phases and buildings, a timed hold on a unit, price quotes with a payment plan,
// the office's expenses (one cash-out ledger with collections), and monthly sales targets. Additive: nothing existing is renamed or removed.

export const developer: EntityDef = { key: 'developer', module: 'projects', labelEn: 'Developer', labelAr: 'مطوّر عقاري', titleField: 'name', searchFields: ['name', 'phone', 'email'],
  fields: { name: { type: 'string', required: true, unique: true, max: 160 }, phone: { type: 'phone' }, email: { type: 'email' }, website: { type: 'url' }, logoUrl: { type: 'url' }, about: { type: 'text', max: 2000 } },
  public: { fields: ['name', 'website', 'logoUrl', 'about'], title: ['المطورون', 'Developers'] } };

const PHASE = ['planning', 'under_construction', 'ready', 'delivered'];
export const projectPhase: EntityDef = { key: 'projectPhase', module: 'projects', labelEn: 'Project phase', labelAr: 'مرحلة مشروع', titleField: 'name', subtitleField: 'projectId', filterable: ['projectId', 'status'], defaultSort: { field: 'deliveryDate', dir: 'asc' },
  fields: { projectId: { type: 'ref', entity: 'project', required: true, essential: true }, name: { type: 'string', required: true, max: 120 }, deliveryDate: { type: 'date' }, status: { type: 'enum', values: PHASE, default: 'planning' } }, };

export const building: EntityDef = { key: 'building', module: 'projects', labelEn: 'Building', labelAr: 'مبنى', titleField: 'name', subtitleField: 'projectId', filterable: ['projectId', 'phaseId'],
  fields: { projectId: { type: 'ref', entity: 'project', required: true, essential: true }, phaseId: { type: 'ref', entity: 'projectPhase', essential: true }, name: { type: 'string', required: true, max: 120 }, floors: { type: 'int', min: 1, max: 200 } },
  beforeSave: async (ctx, { data }) => { if (data.phaseId && (await ctx.get(String(data.phaseId)))?.data.projectId !== data.projectId) ctx.fail(400, 'VALIDATION_ERROR', 'This phase belongs to another project', 'phaseId'); }, };

/* ---- a unit held for a client for a few hours or days; it is released by itself when the time is up ---- */
const nowIso = (ctx: HookCtx) => ctx.now.toISOString();
/** Ends every hold on this property whose time is up (and frees the property if nothing else holds it). Called before any availability check; a sweeper does the same every few minutes. */
export async function releaseExpiredHolds(ctx: HookCtx, propertyId: string) {
  for (const h of await ctx.find('unitHold', { propertyId, status: 'active' })) if (String(h.data.expiresAt) <= nowIso(ctx)) {
    await ctx.patch(h.id, { status: 'expired' }); const p = await ctx.get(propertyId); if (p?.data.status === 'held') await ctx.patch(propertyId, { status: 'available' });
  }
}
/** The active hold on a property for this client (or lead), if any. */
export const holdFor = async (ctx: HookCtx, propertyId: string, clientId: unknown): Promise<RecordRow | undefined> =>
  (await ctx.find('unitHold', { propertyId, status: 'active' })).find((h) => !!clientId && h.data.clientId === clientId && String(h.data.expiresAt) > nowIso(ctx));
/** A property a client may buy now: available, or held for this same client. */
export async function buyable(ctx: HookCtx, propertyId: string, clientId: unknown): Promise<RecordRow> {
  await releaseExpiredHolds(ctx, propertyId); const p = await ctx.get(propertyId);
  if (!p || p.entityType !== 'property') ctx.fail(400, 'REFERENCE_NOT_FOUND', 'Unknown property');
  if (p!.data.purpose !== 'sale') ctx.fail(409, 'NOT_AVAILABLE', 'This property is not for sale');
  if (p!.data.status === 'held' && await holdFor(ctx, p!.id, clientId)) return p!;
  if (p!.data.status !== 'available') ctx.fail(409, 'NOT_AVAILABLE', p!.data.status === 'held' ? 'This unit is held for another client' : 'This property/unit is not available for sale');
  return p!;
}
export const unitHold: EntityDef = { key: 'unitHold', module: 'holds', labelEn: 'Unit hold', labelAr: 'حجز مؤقت', titleField: '$code', subtitleField: 'expiresAt', autoCode: 'HD-', noDelete: true,
  filterable: ['propertyId', 'clientId', 'status'], defaultSort: { field: 'createdAt', dir: 'desc' }, flow: { active: ['released'] }, immutableWhen: { field: 'status', values: ['released', 'expired', 'converted'] },
  fields: { propertyId: { type: 'ref', entity: 'property', required: true }, clientId: { type: 'ref', entity: 'client', required: true }, hours: { type: 'int', min: 1, max: 336, default: 48 },
    expiresAt: { type: 'datetime', readonly: true }, status: { type: 'enum', values: ['active', 'released', 'expired', 'converted'], default: 'active' }, note: { type: 'string', max: 200 } },
  beforeSave: async (ctx, { action, data, existing }) => {
    if (action === 'create') {
      await releaseExpiredHolds(ctx, String(data.propertyId)); const p = await ctx.get(String(data.propertyId));
      if (!p || p.data.status !== 'available') ctx.fail(409, 'NOT_AVAILABLE', p?.data.status === 'held' ? 'This unit is held for another client' : 'Only an available unit can be held');
      return { ...data, status: 'active', expiresAt: new Date(ctx.now.getTime() + Number(data.hours ?? 48) * 3_600_000).toISOString() };
    }
    if (data.propertyId !== existing!.data.propertyId || data.clientId !== existing!.data.clientId || Number(data.hours) !== Number(existing!.data.hours)) ctx.fail(409, 'IMMUTABLE', 'A hold cannot be changed; release it and make a new one');
  },
  afterSave: async (ctx, { action, record, previous }) => {
    if (action === 'create') await ctx.patch(String(record.data.propertyId), { status: 'held' });
    else if (record.data.status === 'released' && previous?.data.status === 'active') { const p = await ctx.get(String(record.data.propertyId)); if (p?.data.status === 'held') await ctx.patch(p.id, { status: 'available' }); }
  } };

/* ---- price quote: list price, discount, down payment and instalments; accepting it opens the deal and its schedule ---- */
const QUOTE_PRICING = ['propertyId', 'clientId', 'discount', 'downPayment', 'installmentsCount', 'everyMonths', 'firstDueDate'];
export const priceQuote: EntityDef = { key: 'priceQuote', module: 'quotes', labelEn: 'Price quote', labelAr: 'عرض سعر', titleField: '$code', subtitleField: 'clientId', autoCode: 'QT-', noDelete: true,
  filterable: ['propertyId', 'clientId', 'brokerId', 'status'], defaultSort: { field: 'createdAt', dir: 'desc' }, immutableWhen: { field: 'status', values: ['accepted', 'rejected', 'expired'] },
  flow: { draft: ['sent', 'rejected'], sent: ['accepted', 'rejected', 'expired'] }, approvals: { field: 'status', values: ['accepted'] }, // accepting opens the deal: the sales manager (approve) does it
  fields: { propertyId: { type: 'ref', entity: 'property', required: true }, clientId: { type: 'ref', entity: 'client', required: true }, brokerId: { type: 'ref', entity: 'broker', essential: true },
    listPrice: { type: 'money', readonly: true }, discount: { type: 'money', default: 0 }, netPrice: { type: 'money', readonly: true },
    downPayment: { type: 'money', default: 0, essential: true }, installmentsCount: { type: 'int', min: 0, max: 240, default: 0, essential: true }, everyMonths: { type: 'int', min: 1, max: 12, default: 1 },
    firstDueDate: { type: 'date' }, installmentAmount: { type: 'money', readonly: true }, validUntil: { type: 'date' },
    status: { type: 'enum', values: ['draft', 'sent', 'accepted', 'rejected', 'expired'], default: 'draft' }, dealId: { type: 'ref', entity: 'saleDeal', readonly: true }, notes: { type: 'text', max: 1000 } },
  beforeSave: async (ctx, { action, data, existing }) => {
    const today = (await tenantLocalNow(ctx)).date; const st = String(data.status ?? 'draft');
    if (action === 'update' && existing!.data.status !== 'draft' && QUOTE_PRICING.some((k) => String(data[k] ?? '') !== String(existing!.data[k] ?? ''))) ctx.fail(409, 'QUOTE_LOCKED', 'A sent quote cannot be changed; make a new one');
    const p = action === 'create' || st === 'accepted' ? await buyable(ctx, String(data.propertyId), data.clientId) : (await ctx.get(String(data.propertyId)))!;
    const list = action === 'create' ? Number(p.data.price ?? 0) : Number(existing!.data.listPrice ?? 0); const discount = Number(data.discount ?? 0);
    if (discount < 0 || discount >= list) ctx.fail(400, 'VALIDATION_ERROR', 'The discount must be less than the price', 'discount');
    const net = list - discount; const down = Number(data.downPayment ?? 0); const n = Number(data.installmentsCount ?? 0);
    if (down < 0 || down > net) ctx.fail(400, 'VALIDATION_ERROR', 'The down payment cannot be more than the price', 'downPayment');
    if (down < net && n === 0) ctx.fail(400, 'VALIDATION_ERROR', 'Enter the number of instalments, or make the down payment the full price', 'installmentsCount');
    if (st === 'accepted' && existing?.data.status !== 'accepted') {
      if (!data.brokerId) ctx.fail(400, 'VALIDATION_ERROR', 'Choose the broker before accepting the quote', 'brokerId');
      if (data.validUntil && String(data.validUntil) < today) ctx.fail(409, 'QUOTE_EXPIRED', 'This quote is past its validity date; make a new one');
    }
    return { ...data, listPrice: list, netPrice: net, installmentAmount: n > 0 ? Math.floor((net - down) / n) : 0, validUntil: data.validUntil ?? (action === 'create' ? addDaysIso(today, 7) : existing!.data.validUntil) };
  },
  afterSave: async (ctx, { record, previous }) => {
    if (record.data.status !== 'accepted' || previous?.data.status === 'accepted') return;
    const d = record.data; const deal = await ctx.createFull('saleDeal', { propertyId: d.propertyId, clientId: d.clientId, brokerId: d.brokerId, price: d.netPrice, notes: `${record.code}` });
    const first = String(d.firstDueDate ?? (await tenantLocalNow(ctx)).date); const down = Number(d.downPayment ?? 0); const n = Number(d.installmentsCount ?? 0); const every = Number(d.everyMonths ?? 1);
    const rows: { kind: string; dueDate: string; amount: number }[] = [];
    if (down > 0) rows.push({ kind: 'down_payment', dueDate: first, amount: down });
    if (n > 0) splitAmount(Number(d.netPrice) - down, n).forEach((amount, i) => rows.push({ kind: 'installment', dueDate: addMonths(first, (down > 0 ? i + 1 : i) * every), amount }));
    await forEachSeq(rows, async (x, i) => await ctx.createFull('installment', { dealId: deal.id, kind: x.kind, seq: i + 1, dueDate: x.dueDate, amount: x.amount }));
    await ctx.patch(record.id, { dealId: deal.id });
  } };
const addDaysIso = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/* ---- the office's expenses: never edited or deleted; a mistake is cancelled by a reversing entry ---- */
export const EXPENSE_CATS = ['marketing', 'salaries', 'office_rent', 'utilities', 'maintenance', 'commission', 'legal', 'other'];
export const estateExpense: EntityDef = { key: 'expense', module: 'expenses', labelEn: 'Expense', labelAr: 'مصروف', titleField: '$code', subtitleField: 'category', autoCode: 'EX-', noUpdate: true, noDelete: true,
  searchFields: ['paidTo', 'note'], filterable: ['category', 'method', 'date', 'propertyId'], defaultSort: { field: 'date', dir: 'desc' },
  fields: { date: { type: 'date', essential: true }, category: { type: 'enum', values: EXPENSE_CATS, essential: true }, amount: { type: 'money', essential: true, min: -1_000_000_000_00, max: 1_000_000_000_00 }, // both required, except on a reversing entry (copied from the original): checked below
    method: { type: 'enum', values: ['cash', 'bank_transfer', 'cheque', 'card', 'instapay'], default: 'cash' }, paidTo: { type: 'string', max: 160 }, propertyId: { type: 'ref', entity: 'property' },
    note: { type: 'string', max: 300 }, reversesId: { type: 'ref', entity: 'expense' }, maintenanceId: { type: 'ref', entity: 'maintenanceRequest', readonly: true }, commissionId: { type: 'ref', entity: 'commission', readonly: true } },
  beforeSave: async (ctx, { data }) => {
    const date = data.date ?? (await tenantLocalNow(ctx)).date;
    if (data.reversesId) {
      const o = await ctx.get(String(data.reversesId)); if (!o || o.entityType !== 'expense' || o.data.reversesId) ctx.fail(400, 'REFERENCE_NOT_FOUND', 'Choose the expense to cancel');
      if ((await ctx.find('expense', { reversesId: o!.id })).length) ctx.fail(409, 'ALREADY_REVERSED', 'This expense was already cancelled');
      return { ...data, date, category: o!.data.category, amount: -Number(o!.data.amount), propertyId: o!.data.propertyId, note: data.note ?? `${o!.code}` };
    }
    if (!data.category) ctx.fail(400, 'VALIDATION_ERROR', 'Choose the expense category', 'category');
    if (!(Number(data.amount) > 0)) ctx.fail(400, 'VALIDATION_ERROR', 'The amount must be more than zero', 'amount');
    return { ...data, date };
  } };

/* ---- monthly sales target per broker; the achievement is worked out from completed deals (/tenant/realestate/targets) ---- */
export const salesTarget: EntityDef = { key: 'salesTarget', module: 'brokers', labelEn: 'Sales target', labelAr: 'تارجت المبيعات', titleField: 'month', subtitleField: 'brokerId', filterable: ['brokerId', 'month'], defaultSort: { field: 'month', dir: 'desc' },
  fields: { brokerId: { type: 'ref', entity: 'broker', required: true }, month: { type: 'string', required: true, max: 7 }, target: { type: 'money', required: true, min: 1 }, dealsTarget: { type: 'int', min: 0, max: 1000 }, note: { type: 'string', max: 200 } },
  beforeSave: async (ctx, { data, existing }) => {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(data.month))) ctx.fail(400, 'VALIDATION_ERROR', 'The month is written as YYYY-MM', 'month');
    if ((await ctx.find('salesTarget', { brokerId: String(data.brokerId), month: String(data.month) })).some((x) => x.id !== existing?.id)) ctx.fail(409, 'DUPLICATE', 'This broker already has a target for this month');
  } };

export const REALESTATE_MORE_ENTITIES: EntityDef[] = [developer, projectPhase, building, unitHold, priceQuote, estateExpense, salesTarget];
