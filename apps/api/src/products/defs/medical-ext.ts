import { applyBasisPoints } from '@codela/shared';
import { tenantLocalNow, type EntityDef, type HookCtx, type RecordRow } from '../framework';

// Phase 1 (plan 7.1): treatment cases, appointment types, doctor note templates, insurance and the dental module.
// Everything here is additive: no existing entity is renamed, merged or deleted.

const sensitive = { sensitive: true as const };
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => String(a + i));
/** FDI two-digit tooth numbers: permanent teeth 11-48, baby teeth 51-85. */
export const FDI_ADULT = [...range(11, 18), ...range(21, 28), ...range(31, 38), ...range(41, 48)];
export const FDI_CHILD = [...range(51, 55), ...range(61, 65), ...range(71, 75), ...range(81, 85)];
export const FDI_ALL = new Set([...FDI_ADULT, ...FDI_CHILD]);
export const TOOTH_CONDITIONS = ['healthy', 'caries', 'filling', 'crown', 'root_canal', 'extracted', 'implant', 'missing'] as const;
export const TOOTH_SURFACES = ['occlusal', 'mesial', 'distal', 'buccal', 'lingual'] as const;

const checkTooth = (ctx: HookCtx, tooth: unknown) => { if (tooth !== undefined && tooth !== null && !FDI_ALL.has(String(tooth))) ctx.fail(400, 'VALIDATION_ERROR', 'Unknown tooth number (use the standard two-digit numbering)', 'tooth'); };

/** A record that points at a case must point at an OPEN case of the same patient. Only checked when the link is new or changed. */
export async function checkCase(ctx: HookCtx, data: Record<string, unknown>, existing?: { data: Record<string, unknown> }) {
  if (!data.caseId || existing?.data.caseId === data.caseId) return;
  const c = await ctx.get(String(data.caseId));
  if (!c || c.entityType !== 'treatmentCase') ctx.fail(400, 'REFERENCE_NOT_FOUND', 'Unknown case');
  if (data.patientId && c!.data.patientId !== data.patientId) ctx.fail(409, 'CASE_PATIENT_MISMATCH', 'This case belongs to another patient');
  if (c!.data.status === 'closed') ctx.fail(409, 'CASE_CLOSED', 'This case is closed. Reopen it first');
}

/* ---- Treatment cases: one place that gathers visits, notes and invoices of one problem (can be closed and reopened) ---- */
export const treatmentCase: EntityDef = { key: 'treatmentCase', module: 'cases', labelEn: 'Treatment case', labelAr: 'حالة علاجية', titleField: 'title', subtitleField: '$code', autoCode: 'CS-', ...sensitive,
  searchFields: ['title'], filterable: ['patientId', 'doctorId', 'status'], defaultSort: { field: 'createdAt', dir: 'desc' },
  fields: { patientId: { type: 'ref', entity: 'patient', required: true }, title: { type: 'string', required: true, max: 160 }, doctorId: { type: 'ref', entity: 'doctor' },
    status: { type: 'enum', values: ['open', 'closed'], default: 'open' }, closeNote: { type: 'text', max: 1000 },
    openedOn: { type: 'date', readonly: true }, closedAt: { type: 'datetime', readonly: true }, reopenedAt: { type: 'datetime', readonly: true } },
  beforeSave: async (ctx, { action, data, existing }) => {
    const st = String(data.status ?? 'open');
    if (action === 'create') { if (st !== 'open') ctx.fail(409, 'INVALID_TRANSITION', 'New cases start open'); return { ...data, status: 'open', openedOn: (await tenantLocalNow(ctx)).date }; }
    if (existing!.data.patientId !== data.patientId) ctx.fail(409, 'IMMUTABLE', 'A case cannot be moved to another patient');
    if (existing!.data.status === st) return;
    if (st === 'closed') return { ...data, closedAt: ctx.now.toISOString() };
    const { closedAt: _c, ...rest } = data; void _c; return { ...rest, reopenedAt: ctx.now.toISOString() };
  } };

/* ---- Appointment types: colour, length, price, linked service and linked note template ---- */
export const appointmentType: EntityDef = { key: 'appointmentType', module: 'appointmentTypes', labelEn: 'Appointment type', labelAr: 'نوع موعد', titleField: 'name', searchFields: ['name'], filterable: ['active'],
  fields: { name: { type: 'string', required: true, unique: true, max: 80 }, color: { type: 'string', max: 9 }, durationMin: { type: 'int', min: 5, max: 480, default: 30 }, price: { type: 'money' },
    serviceId: { type: 'ref', entity: 'service' }, noteTemplateId: { type: 'ref', entity: 'noteTemplate' }, groupCapacity: { type: 'int', min: 1, max: 50, default: 1 }, active: { type: 'bool', default: true } },
  beforeSave: (ctx, { data }) => { if (data.color !== undefined && !/^#[0-9a-fA-F]{6}$/.test(String(data.color))) ctx.fail(400, 'VALIDATION_ERROR', 'color must look like #1a9e8f', 'color'); } };

/* ---- Doctor note templates: sections the doctor fills in, linked to appointment types ---- */
export const noteTemplate: EntityDef = { key: 'noteTemplate', module: 'noteTemplates', labelEn: 'Note template', labelAr: 'قالب ملاحظات', titleField: 'name', searchFields: ['name'], filterable: ['kind', 'active'],
  fields: { name: { type: 'string', required: true, unique: true, max: 80 }, kind: { type: 'enum', values: ['general', 'internal', 'orthopedic', 'physio', 'followup', 'dental'], default: 'general' },
    sections: { type: 'lines', required: true, max: 30, fields: { title: { type: 'string', required: true, max: 80 }, hint: { type: 'string', max: 200 } } }, active: { type: 'bool', default: true } } };

/* ---- Insurance: companies, coverage %, claims with an approval status ---- */
export const insuranceCompany: EntityDef = { key: 'insuranceCompany', module: 'insurance', labelEn: 'Insurance company', labelAr: 'شركة تأمين', titleField: 'name', searchFields: ['name'], filterable: ['active'],
  fields: { name: { type: 'string', required: true, unique: true, max: 120 }, coverageBp: { type: 'int', min: 0, max: 10000, default: 0 }, phone: { type: 'phone' }, notes: { type: 'text', max: 1000 }, active: { type: 'bool', default: true } },
  public: { fields: ['name'], filter: { active: true } } }; // the site lists accepted companies by name only (never the coverage rate)

const CLAIM_NEXT: Record<string, string[]> = { pending: ['approved', 'rejected'], approved: ['paid', 'rejected'], rejected: ['pending'], paid: [] };
export const insuranceClaim: EntityDef = { key: 'insuranceClaim', module: 'insuranceClaims', labelEn: 'Insurance claim', labelAr: 'مطالبة تأمين', titleField: '$code', subtitleField: 'status', autoCode: 'CLM-', ...sensitive, noDelete: true,
  filterable: ['status', 'companyId', 'patientId', 'invoiceId'], defaultSort: { field: 'createdAt', dir: 'desc' }, immutableWhen: { field: 'status', values: ['paid'] },
  approvals: { field: 'status', values: ['approved', 'rejected', 'paid'] },
  fields: { invoiceId: { type: 'ref', entity: 'invoice', required: true }, companyId: { type: 'ref', entity: 'insuranceCompany', required: true }, policyNo: { type: 'string', max: 40 },
    claimedAmount: { type: 'money' }, approvedAmount: { type: 'money' }, approvalNo: { type: 'string', max: 40 }, reviewNote: { type: 'text', max: 1000 },
    status: { type: 'enum', values: ['pending', 'approved', 'rejected', 'paid'], default: 'pending' },
    patientId: { type: 'ref', entity: 'patient', readonly: true }, companyName: { type: 'string', readonly: true }, coverageBpAtClaim: { type: 'int', readonly: true }, paymentId: { type: 'ref', entity: 'payment', readonly: true } },
  beforeSave: async (ctx, { action, data, existing }) => {
    const st = String(data.status ?? 'pending');
    if (action === 'create') {
      const inv = (await ctx.get(String(data.invoiceId)))!; const co = (await ctx.get(String(data.companyId)))!;
      if (!['issued', 'partially_paid', 'paid'].includes(String(inv.data.status))) ctx.fail(409, 'INVOICE_NOT_CLAIMABLE', 'Insurance claims can only be filed on issued invoices');
      if (co.data.active === false) ctx.fail(409, 'NOT_AVAILABLE', 'This insurance company is not active');
      if ((await ctx.find('insuranceClaim', { invoiceId: inv.id })).some((c) => c.data.status !== 'rejected')) ctx.fail(409, 'CLAIM_EXISTS', 'This invoice already has an insurance claim');
      if (st !== 'pending') ctx.fail(409, 'INVALID_TRANSITION', 'New insurance claims start as pending');
      const bp = Number(co.data.coverageBp ?? 0); const total = Number(inv.data.total);
      const claimed = data.claimedAmount !== undefined ? Number(data.claimedAmount) : applyBasisPoints(total, bp);
      if (claimed <= 0) ctx.fail(400, 'VALIDATION_ERROR', 'The claimed amount must be greater than zero', 'claimedAmount');
      if (claimed > total) ctx.fail(400, 'VALIDATION_ERROR', 'The claimed amount cannot exceed the invoice total', 'claimedAmount');
      const { approvedAmount: _a, ...rest } = data; void _a; // an approval amount only exists after an approval decision
      return { ...rest, status: 'pending', claimedAmount: claimed, patientId: inv.data.patientId, companyName: co.data.name, coverageBpAtClaim: bp };
    }
    for (const k of ['invoiceId', 'companyId', 'claimedAmount'] as const) if (data[k] !== existing!.data[k]) ctx.fail(409, 'IMMUTABLE', 'The invoice, the company and the claimed amount of a claim cannot change');
    if (existing!.data.status === st) return;
    if (!CLAIM_NEXT[String(existing!.data.status)]?.includes(st)) ctx.fail(409, 'INVALID_TRANSITION', `Cannot change insurance claim from ${existing!.data.status} to ${st}`);
    if (st === 'approved') {
      const a = Number(data.approvedAmount ?? 0);
      if (!(a > 0) || a > Number(data.claimedAmount)) ctx.fail(400, 'VALIDATION_ERROR', 'approvedAmount must be more than zero and not more than the claimed amount', 'approvedAmount');
    }
    if (st === 'rejected' && !String(data.reviewNote ?? '').trim()) ctx.fail(400, 'VALIDATION_ERROR', 'A reason is required to reject a claim', 'reviewNote');
    if (st === 'pending') { const { approvedAmount: _x, approvalNo: _y, ...rest } = data; void [_x, _y]; return rest; } // resubmitted after a rejection
  },
  // Paid -> the real payment is recorded once, on the invoice, with method "insurance" (the payment hook guards the outstanding balance).
  afterSave: async (ctx, { record, previous }) => {
    if (record.data.status !== 'paid' || !previous || previous.data.status === 'paid' || record.data.paymentId) return;
    const pay = await ctx.createFull('payment', { invoiceId: record.data.invoiceId, amount: record.data.approvedAmount, method: 'insurance' });
    await ctx.patch(record.id, { paymentId: pay.id });
  } };

/* ---- Dental: chart (append-only history per tooth), treatment plan with procedures, sessions, lab orders ---- */
const TOOTH_FIELD = { type: 'string' as const, max: 2 };
export const toothRecord: EntityDef = { key: 'toothRecord', module: 'dentalChart', labelEn: 'Tooth status', labelAr: 'حالة سن', titleField: 'tooth', subtitleField: 'condition', ...sensitive, noUpdate: true, noDelete: true,
  filterable: ['patientId', 'tooth', 'condition'], defaultSort: { field: 'createdAt', dir: 'desc' },
  fields: { patientId: { type: 'ref', entity: 'patient', required: true }, tooth: { ...TOOTH_FIELD, required: true }, condition: { type: 'enum', values: TOOTH_CONDITIONS, required: true },
    surfaces: { type: 'lines', max: 5, fields: { surface: { type: 'enum', values: TOOTH_SURFACES, required: true } } }, changedOn: { type: 'date' }, note: { type: 'text', max: 500 }, doctorId: { type: 'ref', entity: 'doctor' } },
  // The chart is a history: a change is a NEW entry (the latest entry of a tooth is its current state). A wrong entry is corrected by a newer one, never edited or deleted.
  beforeSave: async (ctx, { data }) => { checkTooth(ctx, data.tooth); return { ...data, changedOn: data.changedOn ?? (await tenantLocalNow(ctx)).date }; } };

const PLAN_NEXT: Record<string, string[]> = { proposed: ['approved', 'cancelled'], approved: ['in_progress', 'cancelled'], in_progress: ['completed', 'cancelled'], completed: [], cancelled: [] };
export const dentalPlan: EntityDef = { key: 'dentalPlan', module: 'dentalPlans', labelEn: 'Dental treatment plan', labelAr: 'خطة علاج أسنان', titleField: 'title', subtitleField: '$code', autoCode: 'DP-', ...sensitive, noDelete: true,
  searchFields: ['title'], filterable: ['patientId', 'doctorId', 'status'], defaultSort: { field: 'createdAt', dir: 'desc' }, immutableWhen: { field: 'status', values: ['completed', 'cancelled'] },
  fields: { patientId: { type: 'ref', entity: 'patient', required: true }, doctorId: { type: 'ref', entity: 'doctor', required: true }, title: { type: 'string', required: true, max: 160 }, caseId: { type: 'ref', entity: 'treatmentCase' },
    status: { type: 'enum', values: ['proposed', 'approved', 'in_progress', 'completed', 'cancelled'], default: 'proposed' }, notes: { type: 'text', max: 2000 },
    estimate: { type: 'money', readonly: true }, doneAmount: { type: 'money', readonly: true }, approvedAt: { type: 'datetime', readonly: true } },
  beforeSave: async (ctx, { action, data, existing }) => {
    await checkCase(ctx, data, existing);
    if (action === 'create') { if (String(data.status ?? 'proposed') !== 'proposed') ctx.fail(409, 'INVALID_TRANSITION', 'New plans start as proposed'); return { ...data, status: 'proposed', estimate: 0, doneAmount: 0 }; }
    if (existing!.data.patientId !== data.patientId) ctx.fail(409, 'IMMUTABLE', 'A plan cannot be moved to another patient');
    const st = String(data.status); if (st === existing!.data.status) return;
    if (!PLAN_NEXT[String(existing!.data.status)]?.includes(st)) ctx.fail(409, 'INVALID_TRANSITION', `Cannot change dental plan from ${existing!.data.status} to ${st}`);
    if (st === 'approved') {
      if (!(await ctx.find('dentalProcedure', { planId: existing!.id })).some((p) => p.data.status !== 'cancelled')) ctx.fail(409, 'PLAN_EMPTY', 'Add at least one procedure before approving the plan');
      return { ...data, approvedAt: ctx.now.toISOString() };
    }
    if (st === 'completed' && (await ctx.find('dentalProcedure', { planId: existing!.id })).some((p) => !['completed', 'cancelled'].includes(String(p.data.status)))) ctx.fail(409, 'PLAN_HAS_OPEN_PROCEDURES', 'Finish or cancel every procedure first');
  },
  afterSave: async (ctx, { record, previous }) => {
    if (record.data.status === 'approved' && previous?.data.status === 'proposed') for (const p of await ctx.find('dentalProcedure', { planId: record.id })) if (p.data.status === 'proposed') await ctx.patch(p.id, { status: 'approved' });
    if (record.data.status === 'cancelled' && previous && previous.data.status !== 'cancelled') for (const p of await ctx.find('dentalProcedure', { planId: record.id })) if (!['completed', 'cancelled'].includes(String(p.data.status))) await ctx.patch(p.id, { status: 'cancelled' });
  } };

const PROC_NEXT: Record<string, string[]> = { proposed: ['approved', 'cancelled'], approved: ['in_progress', 'completed', 'cancelled'], in_progress: ['completed', 'cancelled'], completed: [], cancelled: [] };
const planOf = async (ctx: HookCtx, id: unknown): Promise<RecordRow> => { const p = await ctx.get(String(id)); if (!p || p.entityType !== 'dentalPlan') ctx.fail(400, 'REFERENCE_NOT_FOUND', 'Unknown plan'); return p!; };

/** Totals shown on the plan: what is planned (not cancelled) and what is already done. Plan status follows its procedures. */
async function refreshPlan(ctx: HookCtx, planId: string) {
  const plan = (await ctx.get(planId))!; const live = (await ctx.find('dentalProcedure', { planId })).filter((p) => p.data.status !== 'cancelled');
  const sum = (rows: RecordRow[]) => rows.reduce((a, p) => a + Number(p.data.price ?? 0), 0);
  const patch: Record<string, unknown> = { estimate: sum(live), doneAmount: sum(live.filter((p) => p.data.status === 'completed')) };
  if (['approved', 'in_progress'].includes(String(plan.data.status)) && live.length) {
    if (live.every((p) => p.data.status === 'completed')) patch.status = 'completed';
    else if (live.some((p) => ['in_progress', 'completed'].includes(String(p.data.status)))) patch.status = 'in_progress';
  }
  await ctx.patch(planId, patch);
}

export const dentalProcedure: EntityDef = { key: 'dentalProcedure', module: 'dentalPlans', labelEn: 'Dental procedure', labelAr: 'إجراء أسنان', titleField: 'name', subtitleField: 'tooth', ...sensitive, noDelete: true,
  searchFields: ['name'], filterable: ['planId', 'patientId', 'status', 'tooth'], defaultSort: { field: 'position', dir: 'asc' }, immutableWhen: { field: 'status', values: ['completed', 'cancelled'] },
  fields: { planId: { type: 'ref', entity: 'dentalPlan', required: true }, tooth: { ...TOOTH_FIELD }, serviceId: { type: 'ref', entity: 'service' }, name: { type: 'string', max: 160 }, price: { type: 'money' },
    position: { type: 'int', min: 0, max: 9999, default: 100 }, sessionNo: { type: 'int', min: 1, max: 200, default: 1 }, notes: { type: 'text', max: 1000 },
    status: { type: 'enum', values: ['proposed', 'approved', 'in_progress', 'completed', 'cancelled'], default: 'proposed' },
    patientId: { type: 'ref', entity: 'patient', readonly: true }, invoiceId: { type: 'ref', entity: 'invoice', readonly: true }, completedAt: { type: 'datetime', readonly: true } },
  beforeSave: async (ctx, { action, data, existing }) => {
    checkTooth(ctx, data.tooth);
    const plan = await planOf(ctx, data.planId);
    if (action === 'create') {
      if (!['proposed', 'approved', 'in_progress'].includes(String(plan.data.status))) ctx.fail(409, 'PLAN_CLOSED', 'This plan is finished or cancelled; start a new plan');
      const svc = data.serviceId ? await ctx.get(String(data.serviceId)) : undefined;
      const name = String(data.name ?? svc?.data.name ?? '').trim(); if (!name) ctx.fail(400, 'VALIDATION_ERROR', 'Choose a service or type the procedure name', 'name');
      if (data.price === undefined && svc?.data.price === undefined) ctx.fail(400, 'VALIDATION_ERROR', 'Enter the price or choose a service that has one', 'price');
      // name and price are copied now: later changes to the service never rewrite an existing plan (plan 3.x, rule 7)
      return { ...data, name, price: Number(data.price ?? svc!.data.price), patientId: plan.data.patientId, status: plan.data.status === 'proposed' ? 'proposed' : 'approved' };
    }
    if (data.planId !== existing!.data.planId) ctx.fail(409, 'IMMUTABLE', 'A procedure cannot move to another plan');
    const st = String(data.status); if (st === existing!.data.status) return;
    if (!PROC_NEXT[String(existing!.data.status)]?.includes(st)) ctx.fail(409, 'INVALID_TRANSITION', `Cannot change dental procedure from ${existing!.data.status} to ${st}`);
    if (['in_progress', 'completed'].includes(st) && !['approved', 'in_progress'].includes(String(plan.data.status))) ctx.fail(409, 'PLAN_NOT_APPROVED', 'The plan must be approved before a procedure starts');
    if (st === 'completed') return { ...data, completedAt: ctx.now.toISOString() };
  },
  afterSave: async (ctx, { action, record, previous }) => {
    const planId = String(record.data.planId);
    if (record.data.status === 'completed' && previous && previous.data.status !== 'completed') {
      // finished work is billed automatically: one line on the plan's draft invoice (created if none is open). Runs once, because "completed" is final.
      const price = Number(record.data.price ?? 0); const plan = (await ctx.get(planId))!;
      if (price > 0) {
        const line = { desc: `${record.data.name}${record.data.tooth ? ` (${record.data.tooth})` : ''}`, qty: 1, unitPrice: price };
        const draft = (await ctx.find('invoice', { dentalPlanId: planId })).find((i) => i.data.status === 'draft');
        let invId: string;
        if (draft) {
          const lines = [...(draft.data.lines as unknown[]), line] as { qty?: number; unitPrice: number }[];
          const subtotal = lines.reduce((a, l) => a + (l.qty ?? 1) * l.unitPrice, 0); const discount = Number(draft.data.discount ?? 0);
          const tax = applyBasisPoints(subtotal - discount, Number(draft.data.taxBp ?? 0));
          await ctx.patch(draft.id, { lines, subtotal, tax, total: subtotal - discount + tax }); invId = draft.id;
        } else invId = (await ctx.createFull('invoice', { patientId: plan.data.patientId, dentalPlanId: planId, ...(plan.data.caseId ? { caseId: plan.data.caseId } : {}), lines: [line] })).id;
        await ctx.patch(record.id, { invoiceId: invId });
      }
    }
    if (action === 'create' || previous?.data.status !== record.data.status || previous?.data.price !== record.data.price) await refreshPlan(ctx, planId);
  } };

export const dentalSession: EntityDef = { key: 'dentalSession', module: 'dentalPlans', labelEn: 'Dental session', labelAr: 'جلسة أسنان', titleField: 'sessionNo', subtitleField: 'date', ...sensitive, noDelete: true,
  filterable: ['planId', 'patientId', 'status'], defaultSort: { field: 'sessionNo', dir: 'asc' },
  fields: { planId: { type: 'ref', entity: 'dentalPlan', required: true, unique: true }, sessionNo: { type: 'int', min: 1, max: 200, required: true, unique: true }, appointmentId: { type: 'ref', entity: 'appointment' }, date: { type: 'date' },
    status: { type: 'enum', values: ['planned', 'done', 'cancelled'], default: 'planned' }, notes: { type: 'text', max: 2000 }, patientId: { type: 'ref', entity: 'patient', readonly: true } },
  beforeSave: async (ctx, { action, data, existing }) => {
    const plan = await planOf(ctx, data.planId);
    if (action === 'update' && (data.planId !== existing!.data.planId || data.sessionNo !== existing!.data.sessionNo)) ctx.fail(409, 'IMMUTABLE', 'The plan and the session number cannot change');
    if (data.appointmentId) { const a = await ctx.get(String(data.appointmentId)); if (a?.data.patientId !== plan.data.patientId) ctx.fail(409, 'APPOINTMENT_PATIENT_MISMATCH', 'This appointment belongs to another patient'); }
    return { ...data, patientId: plan.data.patientId };
  } };

const LAB_NEXT: Record<string, string[]> = { draft: ['sent', 'cancelled'], sent: ['received', 'cancelled'], received: ['fitted', 'cancelled'], fitted: [], cancelled: [] };
export const dentalLabOrder: EntityDef = { key: 'dentalLabOrder', module: 'dentalLab', labelEn: 'Dental lab order', labelAr: 'طلب معمل أسنان', titleField: '$code', subtitleField: 'workType', autoCode: 'DL-', ...sensitive, noDelete: true,
  searchFields: ['labName', 'workType'], filterable: ['patientId', 'status', 'planId'], defaultSort: { field: 'dueDate', dir: 'asc' }, immutableWhen: { field: 'status', values: ['fitted', 'cancelled'] },
  fields: { patientId: { type: 'ref', entity: 'patient', required: true }, doctorId: { type: 'ref', entity: 'doctor', required: true }, planId: { type: 'ref', entity: 'dentalPlan' }, tooth: { ...TOOTH_FIELD },
    workType: { type: 'enum', values: ['crown', 'bridge', 'denture', 'veneer', 'implant_abutment', 'retainer', 'other'], required: true }, labName: { type: 'string', required: true, max: 120 }, shade: { type: 'string', max: 20 },
    sentOn: { type: 'date' }, dueDate: { type: 'date', required: true }, cost: { type: 'money' }, notes: { type: 'text', max: 1000 }, status: { type: 'enum', values: ['draft', 'sent', 'received', 'fitted', 'cancelled'], default: 'draft' } },
  beforeSave: async (ctx, { action, data, existing }) => {
    checkTooth(ctx, data.tooth);
    if (data.planId) { const p = await planOf(ctx, data.planId); if (p.data.patientId !== data.patientId) ctx.fail(409, 'PLAN_PATIENT_MISMATCH', 'This plan belongs to another patient'); }
    const st = String(data.status ?? 'draft');
    if (action === 'create') { if (st !== 'draft') ctx.fail(409, 'INVALID_TRANSITION', 'New lab orders start as draft'); return; }
    if (existing!.data.status === st) return;
    if (!LAB_NEXT[String(existing!.data.status)]?.includes(st)) ctx.fail(409, 'INVALID_TRANSITION', `Cannot change dental lab order from ${existing!.data.status} to ${st}`);
    if (st === 'sent') return { ...data, sentOn: data.sentOn ?? (await tenantLocalNow(ctx)).date };
  } };

export const MEDICAL_EXT_ENTITIES: EntityDef[] = [treatmentCase, appointmentType, noteTemplate, insuranceCompany, insuranceClaim, toothRecord, dentalPlan, dentalProcedure, dentalSession, dentalLabOrder];
