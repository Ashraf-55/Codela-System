import { tenantLocalNow, type EntityDef, type HookCtx } from '../framework';

// Phase 2 (plan 7.5): instalment schedules and collection, maintenance requests. Additive: nothing existing is renamed or removed.

export const AMENITIES = ['elevator', 'parking', 'garden', 'security', 'pool', 'gym', 'balcony', 'central_ac', 'furnished', 'maid_room', 'storage', 'internet'] as const;

const INST_OPEN = ['pending', 'partial'];
/** The deal or contract an instalment belongs to must still be alive (not cancelled / ended). */
async function owner(ctx: HookCtx, d: Record<string, unknown>) {
  if (!!d.dealId === !!d.contractId) ctx.fail(400, 'VALIDATION_ERROR', 'Provide exactly one of dealId or contractId', ['dealId', 'contractId']);
  const o = await ctx.get(String(d.dealId ?? d.contractId));
  if (!o || o.entityType !== (d.dealId ? 'saleDeal' : 'rentalContract')) ctx.fail(400, 'REFERENCE_NOT_FOUND', 'Unknown deal or contract');
  return o!;
}

export const installment: EntityDef = { key: 'installment', module: 'installments', labelEn: 'Instalment', labelAr: 'قسط', titleField: '$code', subtitleField: 'dueDate', autoCode: 'IN-', noDelete: true,
  filterable: ['status', 'dealId', 'contractId', 'clientId', 'dueDate', 'kind'], defaultSort: { field: 'dueDate', dir: 'asc' }, immutableWhen: { field: 'status', values: ['paid', 'cancelled'] },
  fields: { dealId: { type: 'ref', entity: 'saleDeal' }, contractId: { type: 'ref', entity: 'rentalContract' }, kind: { type: 'enum', values: ['down_payment', 'installment', 'rent'], default: 'installment' },
    seq: { type: 'int', min: 1, max: 1000, default: 1 }, dueDate: { type: 'date', required: true }, amount: { type: 'money', min: 1, required: true },
    status: { type: 'enum', values: ['pending', 'partial', 'paid', 'cancelled'], default: 'pending' }, note: { type: 'string', max: 200 },
    paidAmount: { type: 'money', readonly: true }, clientId: { type: 'ref', entity: 'client', readonly: true } },
  beforeSave: async (ctx, { action, data, existing }) => {
    if (action === 'create') {
      const o = await owner(ctx, data); if (['cancelled', 'ended', 'terminated'].includes(String(o.data.status))) ctx.fail(409, 'NOT_AVAILABLE', 'This deal or contract is closed');
      if (String(data.status ?? 'pending') !== 'pending') ctx.fail(409, 'INVALID_TRANSITION', 'New instalments start as pending');
      return { ...data, status: 'pending', paidAmount: 0, clientId: o.data.clientId };
    }
    if (data.dealId !== existing!.data.dealId || data.contractId !== existing!.data.contractId) ctx.fail(409, 'IMMUTABLE', 'An instalment cannot move to another deal or contract');
    if (data.status !== existing!.data.status) {
      if (data.status !== 'cancelled' || existing!.data.status !== 'pending') ctx.fail(409, 'INVALID_TRANSITION', 'An instalment can only be cancelled while nothing has been paid on it');
    } else if (existing!.data.status === 'partial' && Number(data.amount) !== Number(existing!.data.amount)) ctx.fail(409, 'IMMUTABLE', 'The amount cannot change after a part payment');
    else if (Number(data.amount) < Number(existing!.data.paidAmount ?? 0)) ctx.fail(400, 'VALIDATION_ERROR', 'The amount cannot be less than what is already paid', 'amount');
  } };

export const installmentPayment: EntityDef = { key: 'installmentPayment', module: 'installments', labelEn: 'Instalment payment', labelAr: 'دفعة قسط', titleField: '$code', subtitleField: 'method', autoCode: 'IP-', noUpdate: true, noDelete: true,
  filterable: ['installmentId', 'method', 'paidOn'], defaultSort: { field: 'createdAt', dir: 'desc' },
  fields: { installmentId: { type: 'ref', entity: 'installment', required: true }, amount: { type: 'money', min: 1, required: true },
    method: { type: 'enum', values: ['cash', 'bank_transfer', 'cheque', 'card', 'instapay'], default: 'cash' }, paidOn: { type: 'date' }, note: { type: 'string', max: 200 } },
  // A collection is a ledger line: it is never edited or deleted (a mistake is corrected by the office, not rewritten). The instalment total moves in the same transaction.
  beforeSave: async (ctx, { data }) => {
    const i = (await ctx.get(String(data.installmentId)))!; if (!INST_OPEN.includes(String(i.data.status))) ctx.fail(409, 'NOT_PAYABLE', 'This instalment is already paid or cancelled');
    const left = Number(i.data.amount) - Number(i.data.paidAmount ?? 0); if (Number(data.amount) > left) ctx.fail(409, 'OVERPAYMENT', 'The payment is more than the remaining amount of the instalment');
    return { ...data, paidOn: data.paidOn ?? (await tenantLocalNow(ctx)).date };
  },
  afterSave: async (ctx, { record }) => {
    const i = (await ctx.get(String(record.data.installmentId)))!; const paid = Number(i.data.paidAmount ?? 0) + Number(record.data.amount);
    await ctx.patch(i.id, { paidAmount: paid, status: paid >= Number(i.data.amount) ? 'paid' : 'partial' });
  } };

const MT_NEXT: Record<string, string[]> = { open: ['assigned', 'closed'], assigned: ['in_progress', 'open', 'closed'], in_progress: ['done'], done: ['closed', 'in_progress'], closed: [] };
export const maintenanceRequest: EntityDef = { key: 'maintenanceRequest', module: 'maintenance', labelEn: 'Maintenance request', labelAr: 'طلب صيانة', titleField: 'title', subtitleField: '$code', autoCode: 'MT-', noDelete: true,
  searchFields: ['title'], filterable: ['status', 'priority', 'propertyId', 'unitId', 'clientId'], defaultSort: { field: 'createdAt', dir: 'desc' }, immutableWhen: { field: 'status', values: ['closed'] },
  fields: { propertyId: { type: 'ref', entity: 'property' }, unitId: { type: 'ref', entity: 'unit' }, clientId: { type: 'ref', entity: 'client' }, title: { type: 'string', required: true, max: 160 }, description: { type: 'text', max: 2000 },
    priority: { type: 'enum', values: ['low', 'normal', 'high', 'urgent'], default: 'normal' }, status: { type: 'enum', values: ['open', 'assigned', 'in_progress', 'done', 'closed'], default: 'open' },
    technician: { type: 'string', max: 120 }, cost: { type: 'money' }, reportedOn: { type: 'date' }, completedAt: { type: 'datetime', readonly: true } },
  beforeSave: async (ctx, { action, data, existing }) => {
    if (!!data.propertyId === !!data.unitId) ctx.fail(400, 'VALIDATION_ERROR', 'Provide exactly one of propertyId or unitId', ['propertyId', 'unitId']);
    const st = String(data.status ?? 'open');
    if (action === 'create') { if (st !== 'open') ctx.fail(409, 'INVALID_TRANSITION', 'New maintenance requests start open'); return { ...data, reportedOn: data.reportedOn ?? (await tenantLocalNow(ctx)).date }; }
    if (data.propertyId !== existing!.data.propertyId || data.unitId !== existing!.data.unitId) ctx.fail(409, 'IMMUTABLE', 'The property of a request cannot change');
    if (st === existing!.data.status) return;
    if (!MT_NEXT[String(existing!.data.status)]?.includes(st)) ctx.fail(409, 'INVALID_TRANSITION', `Cannot change maintenance request from ${existing!.data.status} to ${st}`);
    if (['assigned', 'in_progress', 'done'].includes(st) && !String(data.technician ?? '').trim()) ctx.fail(400, 'VALIDATION_ERROR', 'Assign a technician first', 'technician');
    if (st === 'done') return { ...data, completedAt: ctx.now.toISOString() };
  },
  afterSave: async (ctx, { record, previous }) => { // the repair's cost is an office expense, written once when the work is done
    if (record.data.status === 'done' && previous?.data.status !== 'done' && Number(record.data.cost) > 0 && !(await ctx.find('expense', { maintenanceId: record.id })).length)
      await ctx.createFull('expense', { category: 'maintenance', amount: record.data.cost, maintenanceId: record.id, propertyId: record.data.propertyId, paidTo: record.data.technician, note: record.code });
  } };

export const REALESTATE_EXT_ENTITIES: EntityDef[] = [installment, installmentPayment, maintenanceRequest];
