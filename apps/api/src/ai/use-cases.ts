import { z } from 'zod';
import { hasPermission } from '@codela/shared';
import { tenantLocalNow } from '../products/framework';
import type { Inner } from './dispatch';
import { createProposal } from './store';
import { ToolRefused, checkData, defineTool, type AiToolDef, type ToolCtx } from './tools';

/**
 * Product use cases of Codela AI (CODELA 2.0 phase 2). Each is one tool whose `applies` names its product and the permission it
 * needs; every read goes through the existing routes as the signed-in user (ctx.dispatch), and the one that writes only suggests.
 * The figures are computed here from those routes' answers (not by the model), so the model only explains them.
 */
const can = (ctx: ToolCtx, perm: string) => hasPermission(ctx.permissions, perm);
const is = (ctx: ToolCtx, slug: string) => ctx.product.slug === slug;
const ok = (r: Inner) => { if (r.status >= 400) throw new ToolRefused(r.status, r.body?.error?.code ?? 'ERROR', r.body?.error?.message ?? 'Refused'); return r.body; };
/** A list through its route, or null when this user may not read it (that part of a summary is then left out, not guessed). */
const listOrNull = async (ctx: ToolCtx, path: string) => { const r = await ctx.dispatch(ctx.req, 'GET', path); return r.status === 403 ? null : ok(r); };
const today = async (ctx: ToolCtx) => (await tenantLocalNow({ db: ctx.db, tenantId: ctx.tenantId, now: new Date() })).date;
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const ID = z.string().trim().min(1).max(64).regex(/^[\w-]+$/, 'not a record id');
type R = { id: string; code: string | null; data: Record<string, unknown> };
type Titles = Record<string, Record<string, string>>;
/** Names of referenced records: from the route's refTitles when it gave them, else read through the record's own route (so a record this user may not read stays unnamed). */
async function namesOf(ctx: ToolCtx, entity: string, ids: unknown[], known?: Titles): Promise<Record<string, string | null>> {
  const def = ctx.product.entities.find((e) => e.key === entity); const out: Record<string, string | null> = {};
  for (const id of [...new Set(ids.filter((x): x is string => typeof x === 'string' && !!x))].slice(0, 40)) {
    if (known?.[entity]?.[id]) { out[id] = known[entity][id]; continue; }
    const r = def ? await ctx.dispatch(ctx.req, 'GET', `/tenant/p/${entity}/${encodeURIComponent(id)}`) : null;
    out[id] = r && r.status < 400 ? String((def!.titleField === '$code' ? r.body.data.code : r.body.data.data[def!.titleField]) ?? r.body.data.code ?? '') || null : null;
  }
  return out;
}

/** Learn: questions for the question bank, written by the model from the teacher's request, saved only when the teacher confirms (one confirmation for the set). */
const learnQuestions = defineTool({
  name: 'propose_bank_questions',
  description: 'Suggest up to 10 multiple-choice questions for the question bank (write them yourself from the teacher\'s topic, in the teacher\'s language). Each has the question text, 2-6 options and the index (0-based) of the correct option. Look up subject / grade level ids with list_records first when the teacher names them. Nothing is saved until the teacher confirms.',
  applies: (ctx) => is(ctx, 'learning') && can(ctx, 'questionBank.create') && ctx.product.entities.some((e) => e.key === 'bankQuestion'),
  schema: () => z.object({
    subjectId: ID.optional(), gradeLevelId: ID.optional(), difficulty: z.enum(['easy', 'medium', 'hard']).optional(),
    questions: z.array(z.object({ text: z.string().trim().min(3).max(2000), options: z.array(z.string().trim().min(1).max(200)).min(2).max(6), correctIndex: z.number().int().min(0).max(5), points: z.number().int().min(1).max(100).optional(), tags: z.string().max(200).optional() }).strict()).min(1).max(10),
  }).strict(),
  async run(ctx, i) {
    const def = ctx.product.entities.find((e) => e.key === 'bankQuestion')!;
    const items = i.questions.map((q, n) => {
      if (q.correctIndex >= q.options.length) throw new ToolRefused(400, 'VALIDATION_ERROR', `Question ${n + 1}: correctIndex must point to one of its options`);
      return checkData(def, { subjectId: i.subjectId, gradeLevelId: i.gradeLevelId, difficulty: i.difficulty, text: q.text, options: q.options.map((text) => ({ text })), correctIndex: q.correctIndex, points: q.points, tags: q.tags }, false);
    });
    const p = await createProposal(ctx.db, { tenantId: ctx.tenantId, userId: ctx.userId, kind: 'create_many', entity: 'bankQuestion', data: { items } });
    ctx.proposals.push({ id: p.id, kind: 'create_many', entity: 'bankQuestion', recordId: null, data: { items } });
    return { proposalId: p.id, questions: items.length, status: 'waiting_for_user_confirmation' };
  },
});

/** Business: what is late now (tasks past due and not done, live projects past their end date, issued invoices past due) and the company figures. */
const businessOverdue = defineTool({
  name: 'business_overdue_summary',
  description: 'What is overdue in the business right now: tasks past their due date and not done, live projects past their end date, unpaid invoices past their due date, plus the current company figures when the user may see them. Use it for "what is late / overdue", project status and follow-up questions.',
  applies: (ctx) => is(ctx, 'business') && (can(ctx, 'tasks.read') || can(ctx, 'projects.read') || can(ctx, 'invoices.read')),
  schema: () => z.object({}).strict(),
  async run(ctx) {
    const d = await today(ctx); const yesterday = addDays(d, -1);
    const tasks = await listOrNull(ctx, `/tenant/p/task?dueDate_to=${yesterday}&pageSize=100&sort=dueDate&dir=asc`);
    const projects = await listOrNull(ctx, `/tenant/p/project?endDate_to=${yesterday}&pageSize=100`);
    const invoices = await listOrNull(ctx, '/tenant/p/invoice?pageSize=100');
    const insights = can(ctx, 'reports.read') ? await listOrNull(ctx, '/tenant/business/insights') : null;
    const late = tasks ? (tasks.data as R[]).filter((t) => t.data.status !== 'done') : null;
    const lateInv = invoices ? (invoices.data as R[]).filter((x) => ['issued', 'partially_paid'].includes(String(x.data.status)) && x.data.dueDate && String(x.data.dueDate) < d) : null;
    const emp = await namesOf(ctx, 'employee', late?.map((t) => t.data.assigneeId) ?? [], tasks?.meta?.refTitles);
    const prj = await namesOf(ctx, 'project', late?.map((t) => t.data.projectId) ?? [], tasks?.meta?.refTitles);
    const cus = await namesOf(ctx, 'customer', lateInv?.map((x) => x.data.customerId) ?? [], invoices?.meta?.refTitles);
    const name = (m: Record<string, string | null>, id: unknown) => (id ? m[String(id)] ?? null : null);
    const days = (from: unknown) => Math.round((Date.parse(`${d}T00:00:00Z`) - Date.parse(`${String(from)}T00:00:00Z`)) / 86_400_000);
    return {
      today: d, currency: ctx.currency,
      overdueTasks: late ? late.map((t) => ({ id: t.id, code: t.code, title: t.data.title, dueDate: t.data.dueDate, daysLate: days(t.data.dueDate), status: t.data.status, priority: t.data.priority, assignee: name(emp, t.data.assigneeId), project: name(prj, t.data.projectId) })) : 'not permitted',
      lateProjects: projects ? (projects.data as R[]).filter((x) => ['planning', 'active', 'on_hold'].includes(String(x.data.status))).map((x) => ({ id: x.id, code: x.code, name: x.data.name, endDate: x.data.endDate, daysLate: days(x.data.endDate), status: x.data.status, progressPct: x.data.progress ?? null })) : 'not permitted',
      overdueInvoices: lateInv ? lateInv.map((x) => ({ id: x.id, code: x.code, customer: name(cus, x.data.customerId), dueDate: x.data.dueDate, daysLate: days(x.data.dueDate), outstanding: Number(x.data.total ?? 0) - Number(x.data.paidAmount ?? 0) })) : 'not permitted',
      companyNow: insights?.data?.now ?? (can(ctx, 'reports.read') ? null : 'not permitted'),
      note: 'Money in minor units. Lists hold at most the first 100 of each kind.',
    };
  },
});

/** Estate: the available listings that fit a client's (or a lead's) stated requirements, through the listings route with its filters. */
const estateMatch = defineTool({
  name: 'estate_match_listings',
  description: 'Find available listings (resale and project units) that match a client\'s requirements (purpose, type, location, budget range, minimum bedrooms) or a lead\'s budget and wanted property. Give clientId or leadId (find them with search or list_records).',
  applies: (ctx) => is(ctx, 'realestate') && can(ctx, 'properties.read') && (can(ctx, 'clients.read') || can(ctx, 'leads.read')),
  schema: () => z.object({ clientId: ID.optional(), leadId: ID.optional() }).strict().refine((x) => !!x.clientId !== !!x.leadId, 'give either clientId or leadId'),
  async run(ctx, i) {
    const f: Record<string, string> = { status: 'available' }; let who: Record<string, unknown>;
    if (i.clientId) {
      const c = ok(await ctx.dispatch(ctx.req, 'GET', `/tenant/p/client/${encodeURIComponent(i.clientId)}`)).data.data as Record<string, unknown>;
      who = { client: c.name, purpose: c.wantsPurpose ?? null, budgetMin: c.budgetMin ?? null, budgetMax: c.budgetMax ?? null, minBedrooms: c.minBedrooms ?? null, requirements: c.requirements ?? null };
      if (c.wantsPurpose) f.purpose = String(c.wantsPurpose); if (c.preferredTypeId) f.typeId = String(c.preferredTypeId); if (c.preferredLocationId) f.locationId = String(c.preferredLocationId);
      if (c.budgetMin != null) f.price_from = String(c.budgetMin); if (c.budgetMax != null) f.price_to = String(c.budgetMax); if (c.minBedrooms != null) f.bedrooms_from = String(c.minBedrooms);
    } else {
      const l = ok(await ctx.dispatch(ctx.req, 'GET', `/tenant/p/lead/${encodeURIComponent(i.leadId!)}`)).data.data as Record<string, unknown>;
      who = { lead: l.name, budget: l.budget ?? null, wantedListing: l.propertyId ?? null, notes: l.notes ?? null };
      if (l.budget != null) f.price_to = String(l.budget);
      if (l.propertyId) {
        const w = await ctx.dispatch(ctx.req, 'GET', `/tenant/p/property/${encodeURIComponent(String(l.propertyId))}`); const wd = w.status < 400 ? (w.body.data.data as Record<string, unknown>) : null;
        if (wd?.purpose) f.purpose = String(wd.purpose); if (wd?.typeId) f.typeId = String(wd.typeId); if (wd?.locationId) f.locationId = String(wd.locationId);
      }
    }
    const res = ok(await ctx.dispatch(ctx.req, 'GET', `/tenant/p/property?${new URLSearchParams({ ...f, pageSize: '20', sort: 'price', dir: 'asc' })}`));
    const rows = res.data as R[]; const t = res.meta?.refTitles as Titles | undefined;
    const typ = await namesOf(ctx, 'propertyType', rows.map((x) => x.data.typeId), t), loc = await namesOf(ctx, 'location', rows.map((x) => x.data.locationId), t), prj = await namesOf(ctx, 'project', rows.map((x) => x.data.projectId), t);
    return { criteria: who, filters: f, total: res.meta?.total ?? res.data.length, currency: ctx.currency,
      matches: rows.map((x) => ({ id: x.id, code: x.code, title: x.data.title, purpose: x.data.purpose, price: x.data.price, area: x.data.area ?? null, bedrooms: x.data.bedrooms ?? null, type: typ[String(x.data.typeId)] ?? null, location: loc[String(x.data.locationId)] ?? null, project: prj[String(x.data.projectId)] ?? null })) };
  },
});

/** Restaurant: how much of each ingredient to buy for the next days, from actual use over a past period (the usage report) and stock now. */
const restaurantForecast = defineTool({
  name: 'restaurant_purchase_forecast',
  description: 'Purchase forecast for ingredients: average daily use over the last lookbackDays (from the theoretical-vs-actual usage report), stock now and reorder level, and the quantity to buy to cover the next `days`. Quantities are in each ingredient\'s own unit; cost in minor units.',
  applies: (ctx) => is(ctx, 'restaurant') && can(ctx, 'stock.read') && can(ctx, 'ingredients.read'),
  schema: () => z.object({ days: z.number().int().min(1).max(30).optional(), lookbackDays: z.number().int().min(7).max(90).optional() }).strict(),
  async run(ctx, i) {
    const days = i.days ?? 7, back = i.lookbackDays ?? 28; const d = await today(ctx); const to = addDays(d, -1); const from = addDays(d, -back);
    const usage = ok(await ctx.dispatch(ctx.req, 'GET', `/tenant/restaurant/usage?from=${from}&to=${to}`)).data as { rows: { ingredientId: string; actual: number }[] };
    const used = new Map(usage.rows.map((r) => [r.ingredientId, Math.max(0, Number(r.actual))]));
    const ings = ok(await ctx.dispatch(ctx.req, 'GET', '/tenant/p/ingredient?pageSize=100&sort=name&dir=asc')).data as R[];
    const rows = ings.map((g) => {
      const avg = (used.get(g.id) ?? 0) / back; const stock = Number(g.data.stock ?? 0); const reorder = Number(g.data.reorderLevel ?? 0);
      const need = Math.ceil(avg * days); const buy = Math.max(0, need + reorder - stock);
      return { ingredientId: g.id, name: g.data.name, unit: g.data.unit, avgDailyUse: Math.round(avg * 100) / 100, stock, reorderLevel: reorder || null, neededForPeriod: need, toBuy: buy, estimatedCost: buy * Number(g.data.unitCost ?? 0), daysOfStockLeft: avg > 0 ? Math.floor(stock / avg) : null };
    }).sort((a, b) => b.toBuy - a.toBuy || String(a.name).localeCompare(String(b.name)));
    return { forDays: days, basedOn: { from, to, days: back }, currency: ctx.currency, totalEstimatedCost: rows.reduce((a, r) => a + r.estimatedCost, 0), rows: rows.filter((r) => r.toBuy > 0 || r.avgDailyUse > 0).slice(0, 60), note: 'Only ingredients with use or a purchase need are listed (first 100 ingredients).' };
  },
});

/** Medical: everything recorded for one visit (the doctor writes nothing new here). Offered only after the clinic's explicit consent to send medical data. */
const medicalVisit = defineTool({
  name: 'medical_visit_details',
  description: 'All that was recorded for one visit (appointment): complaint, diagnosis, treatment and notes, prescriptions and the visit details, to write a short visit summary. Never add facts that are not in the record.',
  applies: (ctx) => is(ctx, 'medical') && ctx.medicalConsent && can(ctx, 'appointments.read') && can(ctx, 'records.read'),
  schema: () => z.object({ appointmentId: ID }).strict(),
  async run(ctx, i) {
    const a = ok(await ctx.dispatch(ctx.req, 'GET', `/tenant/p/appointment/${encodeURIComponent(i.appointmentId)}`));
    const ap = a.data.data as Record<string, unknown>; const patientId = String(ap.patientId ?? '');
    const doc = await namesOf(ctx, 'doctor', [ap.doctorId], a.meta?.refTitles), pat = await namesOf(ctx, 'patient', [patientId], a.meta?.refTitles);
    const recs = ok(await ctx.dispatch(ctx.req, 'GET', `/tenant/p/medicalRecord?patientId=${encodeURIComponent(patientId)}&visitDate=${encodeURIComponent(String(ap.date ?? ''))}&pageSize=20`));
    const notes = (recs.data as R[]).filter((r) => !r.data.appointmentId || r.data.appointmentId === i.appointmentId);
    const rx = can(ctx, 'prescriptions.read') && notes.length ? await listOrNull(ctx, `/tenant/p/prescription?patientId=${encodeURIComponent(patientId)}&pageSize=50`) : null;
    const ids = new Set(notes.map((n) => n.id));
    return {
      visit: { id: a.data.id, date: ap.date, time: ap.startTime ?? null, status: ap.status, doctor: doc[String(ap.doctorId)] ?? null, patient: pat[patientId] ?? null },
      notes: notes.map((n) => ({ code: n.code, complaint: n.data.complaint, diagnosis: n.data.diagnosis ?? null, treatment: n.data.treatment ?? null, notes: n.data.notes ?? null, sections: n.data.sections ?? [], status: n.data.status })),
      prescriptions: rx ? (rx.data as R[]).filter((p) => ids.has(String(p.data.recordId))).map((p) => ({ code: p.code, items: p.data.items, notes: p.data.notes ?? null })) : [],
    };
  },
});

/** Business sales: the open pipeline by stage, deals past their expected close date, the biggest open deals and what was won or lost in the last 90 days. */
const businessPipeline = defineTool({
  name: 'business_sales_pipeline',
  description: 'The sales pipeline right now: open deals by stage (count, value, probability-weighted value), open deals whose expected close date has passed, the biggest open deals, and the deals won or lost in the last 90 days. Use it for questions about sales, forecasts and which deals need attention.',
  applies: (ctx) => is(ctx, 'business') && can(ctx, 'deals.read'),
  schema: () => z.object({}).strict(),
  async run(ctx) {
    const d = await today(ctx); const since = addDays(d, -90);
    const res = ok(await ctx.dispatch(ctx.req, 'GET', '/tenant/p/deal?pageSize=100&sort=value&dir=desc'));
    const rows = res.data as R[]; const open = rows.filter((x) => !['won', 'lost'].includes(String(x.data.stage)));
    const byStage: Record<string, { count: number; value: number; weighted: number }> = {};
    for (const x of open) { const s = (byStage[String(x.data.stage)] ??= { count: 0, value: 0, weighted: 0 }); s.count++; s.value += Number(x.data.value ?? 0); s.weighted += Number(x.data.weightedValue ?? 0); }
    const late = open.filter((x) => x.data.expectedClose && String(x.data.expectedClose) < d);
    const shown = [...new Map([...late, ...open.slice(0, 10)].map((x) => [x.id, x])).values()].slice(0, 20);
    const cus = await namesOf(ctx, 'customer', shown.map((x) => x.data.customerId), res.meta?.refTitles);
    const brief = (x: R) => ({ id: x.id, code: x.code, title: x.data.title, customer: cus[String(x.data.customerId)] ?? null, stage: x.data.stage, value: Number(x.data.value ?? 0), expectedClose: x.data.expectedClose ?? null });
    const closed = rows.filter((x) => ['won', 'lost'].includes(String(x.data.stage)) && x.data.closedAt && String(x.data.closedAt).slice(0, 10) >= since);
    const sum = (stage: string) => closed.filter((x) => x.data.stage === stage).reduce((n, x) => n + Number(x.data.value ?? 0), 0);
    return { today: d, currency: ctx.currency, openDeals: open.length, byStage,
      pastExpectedClose: late.map(brief), biggestOpen: open.slice(0, 10).map(brief),
      last90Days: { won: closed.filter((x) => x.data.stage === 'won').length, wonValue: sum('won'), lost: closed.filter((x) => x.data.stage === 'lost').length, lostValue: sum('lost') },
      note: `Money in minor units. Based on the ${rows.length} biggest deals (at most 100 of ${res.meta?.total ?? rows.length}).` };
  },
});

/** Business HR: leave requests waiting for a decision, who is away now and who leaves in the next 14 days. The reason text is left out. */
const businessLeaves = defineTool({
  name: 'business_leave_overview',
  description: 'Leave requests: the ones waiting for a decision, the employees who are on approved leave today and the approved leaves that start in the next 14 days. Use it for who is away, who is about to be, and which requests need an answer.',
  applies: (ctx) => is(ctx, 'business') && can(ctx, 'leaves.read'),
  schema: () => z.object({}).strict(),
  async run(ctx) {
    const d = await today(ctx); const soon = addDays(d, 14);
    const res = ok(await ctx.dispatch(ctx.req, 'GET', '/tenant/p/leaveRequest?pageSize=100&sort=fromDate&dir=desc'));
    const rows = res.data as R[]; const emp = await namesOf(ctx, 'employee', rows.map((x) => x.data.employeeId), res.meta?.refTitles);
    const brief = (x: R) => ({ id: x.id, code: x.code, employee: emp[String(x.data.employeeId)] ?? null, type: x.data.type, fromDate: x.data.fromDate, toDate: x.data.toDate, days: x.data.days });
    const approved = rows.filter((x) => x.data.status === 'approved');
    return { today: d,
      pending: rows.filter((x) => x.data.status === 'pending').map(brief),
      onLeaveToday: approved.filter((x) => String(x.data.fromDate) <= d && String(x.data.toDate) >= d).map(brief),
      startingWithin14Days: approved.filter((x) => String(x.data.fromDate) > d && String(x.data.fromDate) <= soon).map(brief),
      note: `Based on the latest ${rows.length} leave requests (at most 100 of ${res.meta?.total ?? rows.length}); the reason of a request is not included.` };
  },
});

/** Auto: active spare parts at or under their reorder level, lowest stock first, with the supplier to order from. */
const autoLowStock = defineTool({
  name: 'auto_low_stock',
  description: 'Spare parts that are at or below their reorder level right now (active parts that have a reorder level), the most short first, with the shortage and the usual supplier. Use it to answer what to order for the workshop.',
  applies: (ctx) => is(ctx, 'automotive') && can(ctx, 'parts.read'),
  schema: () => z.object({}).strict(),
  async run(ctx) {
    const res = ok(await ctx.dispatch(ctx.req, 'GET', '/tenant/p/sparePart?active=true&pageSize=100&sort=stock&dir=asc'));
    const low = (res.data as R[]).filter((x) => Number(x.data.reorderLevel ?? 0) > 0 && Number(x.data.stock ?? 0) <= Number(x.data.reorderLevel));
    const sup = await namesOf(ctx, 'supplier', low.map((x) => x.data.supplierId), res.meta?.refTitles);
    return { currency: ctx.currency, total: low.length,
      parts: low.map((x) => ({ id: x.id, sku: x.data.sku, name: x.data.name, stock: Number(x.data.stock ?? 0), reorderLevel: Number(x.data.reorderLevel), shortage: Number(x.data.reorderLevel) - Number(x.data.stock ?? 0), supplier: x.data.supplierId ? sup[String(x.data.supplierId)] ?? null : null })),
      note: 'Looked at the 100 active parts with the lowest stock; shortage = reorder level minus stock.' };
  },
});

export const USE_CASE_TOOLS: AiToolDef[] = [learnQuestions, businessOverdue, estateMatch, restaurantForecast, medicalVisit, autoLowStock, businessPipeline, businessLeaves];
