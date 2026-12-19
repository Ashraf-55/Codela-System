import { Router, type Request } from 'express';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { auditLogs, files, notificationOutbox, type Db, withTransaction } from '@codela/db';
import { hasPermission } from '@codela/shared';
import { HttpError, forbidden, notFound } from './errors';
import { productOf } from './products/routes';
import { repoFor } from './products/repo';
import { createRecord, getRecord, makeHookCtx, publicRow, updateRecord } from './products/store';
import { tenantLocalNow, type EntityDef, type ProductDef, type RecordRow } from './products/framework';
import { normPhone } from './parties';
import { forEachSeq, mapSeq, flatMapSeq } from './async-seq';

// Phase 1 (plan 7.1): the screens that need more than one record at a time. Every route checks the same module permissions the generic
// API checks, on the server, and only works for a clinic (product "medical"). Nothing here bypasses validation or hooks.
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const REASON_START = ['scheduled', 'confirmed'];

export function medicalRouter(db: Db) {
  const r = Router();
  const can = (req: Request, perm: string) => hasPermission(req.auth!.permissions, perm);
  const need = (req: Request, perm: string) => { if (!can(req, perm)) throw forbidden(); };
  const clinic = async (req: Request): Promise<ProductDef> => { const p = await productOf(db, req.auth!.tenantId); if (p.slug !== 'medical') throw notFound('Route not found'); return p; };
  const def = (p: ProductDef, key: string): EntityDef => p.entities.find((e) => e.key === key)!;
  const cx = (req: Request, p: ProductDef, d: Db = db) => ({ db: d, tenantId: req.auth!.tenantId, userId: req.auth!.userId, product: p });
  const tz = async (req: Request) => await tenantLocalNow({ db, tenantId: req.auth!.tenantId, now: new Date() });
  const recordOf = async (req: Request, id: unknown, type: string): Promise<RecordRow> => { const x = await getRecord(db, req.auth!.tenantId, String(id)); if (!x || x.entityType !== type) throw notFound(`${type} not found`); return x; };
  const wrap = (h: (req: Request, res: import('express').Response) => unknown | Promise<unknown>) => async (req: Request, res: import('express').Response, next: import('express').NextFunction) => { try { await h(req, res); } catch (e) { next(e); } };
  const nameOf = async (m: Map<string, RecordRow | undefined>, req: Request, id: unknown) => { const k = String(id ?? ''); if (!k) return undefined; if (!m.has(k)) m.set(k, await getRecord(db, req.auth!.tenantId, k)); return m.get(k); };
  const priceOf = (t: RecordRow | undefined, svc: RecordRow | undefined, doc: RecordRow | undefined) => Number(t?.data.price ?? svc?.data.price ?? doc?.data.consultationFee ?? 0);

  /* ---- reception "today": who is booked, waiting, with the doctor, done ---- */
  r.get('/today', wrap(async (req, res) => {
    const p = await clinic(req); need(req, 'appointments.read');
    const date = typeof req.query.date === 'string' && DATE.test(req.query.date) ? req.query.date : (await tz(req)).date;
    const params: Record<string, string> = { date }; if (typeof req.query.doctorId === 'string') params.doctorId = req.query.doctorId;
    const rows = await repoFor(db, req.auth!.tenantId).each(def(p, 'appointment'), { params }, 400);
    const cache = new Map<string, RecordRow | undefined>(); const nowMs = Date.now();
    const items = await mapSeq(rows, async (a) => {
      const pt = await nameOf(cache, req, a.data.patientId); const dr = await nameOf(cache, req, a.data.doctorId); const ty = await nameOf(cache, req, a.data.appointmentTypeId);
      const since = typeof a.data.arrivedAt === 'string' ? Date.parse(a.data.arrivedAt) : NaN;
      return { id: a.id, code: a.code, status: a.data.status, startTime: a.data.startTime, durationMin: a.data.durationMin, patientId: a.data.patientId, patientName: pt?.data.name ?? null,
        patientPhone: can(req, 'patients.read') ? pt?.data.phone ?? null : null, doctorId: a.data.doctorId, doctorName: dr?.data.name ?? null, typeName: ty?.data.name ?? null, typeColor: ty?.data.color ?? null,
        arrivedAt: a.data.arrivedAt ?? null, startedAt: a.data.startedAt ?? null, waitingMin: a.data.status === 'arrived' && !Number.isNaN(since) ? Math.max(0, Math.round((nowMs - since) / 60_000)) : null, caseId: a.data.caseId ?? null };
    });
    const by = (f: (s: string) => boolean) => items.filter((i) => f(String(i.status)));
    const time = (a: { startTime?: unknown }, b: { startTime?: unknown }) => String(a.startTime).localeCompare(String(b.startTime));
    const columns = { booked: by((s) => REASON_START.includes(s)).sort(time), waiting: by((s) => s === 'arrived').sort((a, b) => String(a.arrivedAt).localeCompare(String(b.arrivedAt))),
      inProgress: by((s) => s === 'in_progress').sort(time), done: by((s) => s === 'completed').sort(time), closed: by((s) => ['cancelled', 'no_show'].includes(s)).sort(time) };
    res.json({ data: { date, columns, counts: Object.fromEntries(Object.entries(columns).map(([k, v]) => [k, v.length])), capped: rows.length >= 400 } });
  }));

  /* ---- doctor: open the visit with one press (arrived -> in progress), get the linked note template ---- */
  r.post('/appointments/:id/start-visit', wrap(async (req, res) => {
    const p = await clinic(req); need(req, 'appointments.update'); const a0 = await recordOf(req, req.params.id, 'appointment'); const c = cx(req, p);
    const out = await withTransaction(db, async (tx) => {
      const t = tx as unknown as Db; const k = cx(req, p, t); let a = a0;
      const st = String(a.data.status);
      if (!['scheduled', 'confirmed', 'arrived', 'in_progress'].includes(st)) throw new HttpError(409, 'INVALID_TRANSITION', 'This appointment cannot be started');
      if (REASON_START.includes(st)) a = await updateRecord(k, def(p, 'appointment'), a.id, { status: 'arrived' });
      if (a.data.status === 'arrived') a = await updateRecord(k, def(p, 'appointment'), a.id, { status: 'in_progress' });
      return a;
    });
    const hk = makeHookCtx(c, db);
    const rec = can(req, 'records.read') ? (await hk.find('medicalRecord', { appointmentId: out.id }))[0] : undefined;
    const type = out.data.appointmentTypeId ? await hk.get(String(out.data.appointmentTypeId)) : undefined;
    const tpl = type?.data.noteTemplateId && can(req, 'noteTemplates.read') ? await hk.get(String(type.data.noteTemplateId)) : undefined;
    res.json({ data: { appointment: publicRow(out), patientId: out.data.patientId, record: rec ? { id: rec.id, status: rec.data.status } : null, template: tpl ? { id: tpl.id, name: tpl.data.name, sections: tpl.data.sections } : null } });
  }));

  /* ---- reception: an invoice straight from the appointment (one per appointment; pay it in parts or in full afterwards) ---- */
  r.post('/appointments/:id/invoice', wrap(async (req, res) => {
    const p = await clinic(req); need(req, 'invoices.create'); need(req, 'appointments.read'); const a = await recordOf(req, req.params.id, 'appointment');
    if (['cancelled', 'no_show'].includes(String(a.data.status))) throw new HttpError(409, 'NOT_BILLABLE', 'A cancelled or missed appointment cannot be invoiced');
    const out = await withTransaction(db, async (tx) => {
      const t = tx as unknown as Db; const hk = makeHookCtx(cx(req, p, t), t);
      const existing = (await hk.find('invoice', { appointmentId: a.id })).find((i) => i.data.status !== 'cancelled');
      if (existing) return { created: false, invoice: existing };
      const svc = a.data.serviceId ? await hk.get(String(a.data.serviceId)) : undefined; const doc = await hk.get(String(a.data.doctorId)); const ty = a.data.appointmentTypeId ? await hk.get(String(a.data.appointmentTypeId)) : undefined;
      const price = priceOf(ty, svc, doc);
      if (!(price > 0)) throw new HttpError(409, 'NO_PRICE', 'This appointment has no price. Create the invoice and enter the amount');
      const desc = String(svc?.data.name ?? ty?.data.name ?? `Consultation — ${doc?.data.name ?? ''}`).trim();
      const invoice = await createRecord(cx(req, p, t), def(p, 'invoice'), { patientId: a.data.patientId, appointmentId: a.id, ...(a.data.caseId ? { caseId: a.data.caseId } : {}), lines: [{ desc, qty: 1, unitPrice: price }] });
      return { created: true, invoice };
    });
    res.status(out.created ? 201 : 200).json({ data: { created: out.created, invoice: publicRow(out.invoice) } });
  }));

  /* ---- repeating appointments (every N days, up to 52) — all or nothing ---- */
  const recurring = z.object({ patientId: z.string().min(1), doctorId: z.string().min(1), startDate: z.string().regex(DATE), startTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    everyDays: z.number().int().min(1).max(90).default(7), count: z.number().int().min(2).max(52), appointmentTypeId: z.string().optional(), serviceId: z.string().optional(), caseId: z.string().optional(), notes: z.string().max(500).optional() });
  r.post('/appointments/recurring', wrap(async (req, res) => {
    const p = await clinic(req); need(req, 'appointments.create'); const b = recurring.parse(req.body);
    const made = await withTransaction(db, async (tx) => { const k = cx(req, p, tx as unknown as Db); const out: RecordRow[] = [];
      for (let i = 0; i < b.count; i++) {
        try { out.push(await createRecord(k, def(p, 'appointment'), { patientId: b.patientId, doctorId: b.doctorId, date: addDays(b.startDate, i * b.everyDays), startTime: b.startTime, ...(b.appointmentTypeId ? { appointmentTypeId: b.appointmentTypeId } : {}),
          ...(b.serviceId ? { serviceId: b.serviceId } : {}), ...(b.caseId ? { caseId: b.caseId } : {}), ...(b.notes ? { notes: b.notes } : {}) })); }
        catch (e) { if (e instanceof HttpError) { e.message = `${e.message} (${addDays(b.startDate, i * b.everyDays)})`; } throw e; }
      }
      return out; });
    res.status(201).json({ data: made.map(publicRow) });
  }));

  /* ---- one inbox: inquiries and booking requests together ---- */
  r.get('/inbox', wrap(async (req, res) => {
    const p = await clinic(req); const kindQ = String(req.query.kind ?? 'all'); const scope = String(req.query.scope ?? 'open'); const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
    const wantInq = can(req, 'inquiries.read') && kindQ !== 'booking'; const wantBook = can(req, 'appointmentRequests.read') && kindQ !== 'inquiry';
    if (!can(req, 'inquiries.read') && !can(req, 'appointmentRequests.read')) throw forbidden();
    const repo = repoFor(db, req.auth!.tenantId); type Item = { kind: 'inquiry' | 'booking'; id: string; createdAt: string; status: string; name: unknown; phone: unknown; email?: unknown; message?: unknown; doctorId?: unknown; serviceId?: unknown; preferredDate?: unknown; preferredTime?: unknown };
    const pull = async (entity: string, kind: Item['kind'], statuses: string[]) => await flatMapSeq(statuses, async (s) => { const q = await repo.list(def(p, entity), { page: 1, pageSize: limit, params: s ? { status: s } : {} });
      return q.rows.map((x): Item => ({ kind, id: x.id, createdAt: x.createdAt, status: String(x.data.status), name: x.data.name, phone: x.data.phone, email: x.data.email, message: x.data.message, doctorId: x.data.doctorId, serviceId: x.data.serviceId, preferredDate: x.data.preferredDate, preferredTime: x.data.preferredTime })); });
    const items = [...(wantInq ? await pull('inquiry', 'inquiry', scope === 'open' ? ['new'] : scope === 'done' ? ['handled'] : ['']) : []),
      ...(wantBook ? await pull('appointmentRequest', 'booking', scope === 'open' ? ['new'] : scope === 'done' ? ['converted', 'rejected'] : ['']) : [])].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const cache = new Map<string, RecordRow | undefined>();
    res.json({ data: await mapSeq(items.slice(0, limit), async (i) => ({ ...i, doctorName: (await nameOf(cache, req, i.doctorId))?.data.name ?? null, serviceName: (await nameOf(cache, req, i.serviceId))?.data.name ?? null })), meta: { hasMore: items.length > limit } });
  }));
  const convert = z.object({ doctorId: z.string().optional(), serviceId: z.string().optional(), appointmentTypeId: z.string().optional(), date: z.string().regex(DATE).optional(), startTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional() });
  r.post('/inbox/booking/:id/convert', wrap(async (req, res) => {
    const p = await clinic(req); need(req, 'appointmentRequests.update'); need(req, 'appointments.create'); const b = convert.parse(req.body ?? {}); const rq = await recordOf(req, req.params.id, 'appointmentRequest');
    const out = await withTransaction(db, async (tx) => {
      const t = tx as unknown as Db; const k = cx(req, p, t); const hk = makeHookCtx(k, t);
      const cur = (await getRecord(t, req.auth!.tenantId, rq.id))!; if (cur.data.status !== 'new') throw new HttpError(409, 'ALREADY_HANDLED', 'This request was already handled');
      const doctorId = b.doctorId ?? (cur.data.doctorId as string | undefined); const date = b.date ?? (cur.data.preferredDate as string | undefined); const startTime = b.startTime ?? (cur.data.preferredTime as string | undefined);
      if (!doctorId || !date || !startTime) throw new HttpError(400, 'VALIDATION_ERROR', 'Choose the doctor, the date and the time');
      const phone = normPhone(String(cur.data.phone ?? '')) ?? String(cur.data.phone); let patient = (await hk.find('patient', { phone }))[0]; const isNew = !patient;
      if (!patient) { need(req, 'patients.create'); patient = await createRecord(k, def(p, 'patient'), { name: cur.data.name, phone }); }
      const serviceId = b.serviceId ?? (cur.data.serviceId as string | undefined);
      const appointment = await createRecord(k, def(p, 'appointment'), { patientId: patient.id, doctorId, date, startTime, ...(serviceId ? { serviceId } : {}), ...(b.appointmentTypeId ? { appointmentTypeId: b.appointmentTypeId } : {}), ...(cur.data.message ? { notes: String(cur.data.message).slice(0, 500) } : {}) });
      await updateRecord(k, def(p, 'appointmentRequest'), rq.id, { status: 'converted' });
      return { appointment, patientId: patient.id, newPatient: isNew };
    });
    res.status(201).json({ data: { appointment: publicRow(out.appointment), patientId: out.patientId, newPatient: out.newPatient } });
  }));

  /* ---- patient file: every tab of one patient, only the sections this user may read ---- */
  r.get('/patients/:id/file', wrap(async (req, res) => {
    const p = await clinic(req); need(req, 'patients.read'); const pt = await recordOf(req, req.params.id, 'patient'); const repo = repoFor(db, req.auth!.tenantId); const t = req.auth!.tenantId;
    const section = async (entity: string, perm: string, limit = 50) => (can(req, perm) ? (await repo.list(def(p, entity), { page: 1, pageSize: limit, params: { patientId: pt.id } })).rows.map(publicRow) : undefined);
    const today = (await tz(req)).date; const visits = await section('appointment', 'appointments.read', 100);
    const invoices = await section('invoice', 'invoices.read');
    let payments: unknown[] | undefined;
    if (invoices && can(req, 'payments.read') && invoices.length) {
      const ids = invoices.map((i) => i.id);
      payments = (await repo.paymentsForInvoices(ids)).map((x) => ({ id: x.id, code: x.code, data: x.data, createdAt: x.createdAt }));
    }
    const docs = can(req, 'patients.read') ? await db.select({ id: files.id, name: files.originalName, mime: files.mime, size: files.size, createdAt: files.createdAt }).from(files).where(and(eq(files.tenantId, t), eq(files.entityType, 'patient'), eq(files.entityId, pt.id))).limit(50) : [];
    const email = typeof pt.data.email === 'string' ? pt.data.email : null;
    const messages = email && can(req, 'patients.update') ? await db.select({ id: notificationOutbox.id, channel: notificationOutbox.channel, template: notificationOutbox.template, status: notificationOutbox.status, createdAt: notificationOutbox.createdAt })
      .from(notificationOutbox).where(and(eq(notificationOutbox.tenantId, t), eq(notificationOutbox.toAddr, email))).orderBy(sql`created_at desc`).limit(50) : [];
    const active = (visits ?? []).filter((v) => !['cancelled', 'no_show', 'completed'].includes(String(v.data.status)));
    const next = active.filter((v) => String(v.data.date) >= today).sort((a, b) => `${a.data.date}${a.data.startTime}`.localeCompare(`${b.data.date}${b.data.startTime}`))[0] ?? null;
    const last = (visits ?? []).filter((v) => v.data.status === 'completed').sort((a, b) => String(b.data.date).localeCompare(String(a.data.date)))[0] ?? null;
    const cases = await section('treatmentCase', 'cases.read');
    const company = pt.data.insuranceCompanyId && can(req, 'insurance.read') ? await getRecord(db, t, String(pt.data.insuranceCompanyId)) : undefined;
    if (can(req, 'records.read')) await db.insert(auditLogs).values({ tenantId: t, actorId: req.auth!.userId, action: 'patient.file_viewed', entity: 'patient', entityId: pt.id });
    res.json({ data: { patient: publicRow(pt), overview: { nextAppointment: next, lastVisit: last, openCases: (cases ?? []).filter((c) => c.data.status === 'open').length, insuranceCompany: company?.data.name ?? null, policyNo: pt.data.policyNo ?? null,
      outstanding: invoices ? invoices.filter((i) => ['issued', 'partially_paid'].includes(String(i.data.status))).reduce((a, i) => a + Number(i.data.total) - Number(i.data.paidAmount ?? 0), 0) : null },
      history: await section('medicalHistory', 'records.read'), visits, notes: await section('medicalRecord', 'records.read'), cases, invoices, payments, documents: docs, messages,
      orders: { prescriptions: await section('prescription', 'prescriptions.read'), labs: await section('labRequest', 'labs.read'), imaging: await section('imagingRequest', 'imaging.read') },
      dental: { plans: await section('dentalPlan', 'dentalPlans.read'), labOrders: await section('dentalLabOrder', 'dentalLab.read') } } });
  }));

  /* ---- dental chart: current state of each tooth + the history ---- */
  r.get('/dental/chart/:patientId', wrap(async (req, res) => {
    const p = await clinic(req); need(req, 'dentalChart.read'); await recordOf(req, req.params.patientId, 'patient'); void p;
    const history = (await repoFor(db, req.auth!.tenantId).toothHistory(String(req.params.patientId))).map((x): Record<string, unknown> => ({ id: x.id, createdAt: x.createdAt, ...x.data })); const teeth: Record<string, unknown> = {};
    for (const h of history) teeth[String(h.tooth)] = h; // later entries replace earlier ones
    res.json({ data: { teeth, history: history.slice(-200).reverse() } });
  }));

  /* ---- ready-made note templates and the dental starter set (idempotent, created inactive/zero-priced where a price is unknown) ---- */
  const TEMPLATES: { name: string; kind: string; sections: string[] }[] = [
    { name: 'باطنة (Internal medicine)', kind: 'internal', sections: ['التاريخ المرضي المختصر', 'الفحص الإكلينيكي', 'الخطة والعلاج'] },
    { name: 'عظام (Orthopedic)', kind: 'orthopedic', sections: ['مكان الألم', 'الفحص الحركي', 'نتيجة الأشعة', 'الخطة والعلاج'] },
    { name: 'علاج طبيعي (Physiotherapy)', kind: 'physio', sections: ['تقييم الحركة', 'الجلسة المنفذة', 'التمارين الموصى بها', 'الجلسة القادمة'] },
    { name: 'متابعة (Follow-up)', kind: 'followup', sections: ['تطور الحالة', 'نتائج التحاليل والأشعة', 'تعديل العلاج', 'موعد المتابعة'] },
    { name: 'أسنان (Dental)', kind: 'dental', sections: ['فحص الفم والأسنان', 'الإجراء المنفذ', 'الخطة القادمة'] },
  ];
  const seedTemplates = async (req: Request, p: ProductDef, only?: string) => { const hk = makeHookCtx(cx(req, p), db); const have = new Set((await hk.find('noteTemplate', {})).map((x) => String(x.data.name))); let n = 0;
    for (const t of TEMPLATES.filter((x) => !only || x.kind === only)) if (!have.has(t.name)) { await createRecord(cx(req, p), def(p, 'noteTemplate'), { name: t.name, kind: t.kind, sections: t.sections.map((title) => ({ title })) }); n++; } return n; };
  r.post('/note-templates/defaults', wrap(async (req, res) => { const p = await clinic(req); need(req, 'noteTemplates.create'); res.status(201).json({ data: { created: await withTransaction(db, async (tx) => { void tx; return await seedTemplates(req, p); }) } }); }));
  const DENTAL_SERVICES: [string, number][] = [['حشو (Filling)', 45], ['خلع (Extraction)', 30], ['تنظيف (Cleaning)', 30], ['تبييض (Whitening)', 60], ['تقويم (Orthodontics)', 45], ['زراعة (Implant)', 90]];
  r.post('/dental/enable', wrap(async (req, res) => {
    const p = await clinic(req); need(req, 'services.create'); need(req, 'specialties.create');
    const out = await withTransaction(db, async (tx) => { const t = tx as unknown as Db; const k = cx(req, p, t); const hk = makeHookCtx(k, t);
      const SPEC = 'طب الأسنان (Dentistry)'; const spec = (await hk.find('specialty', {})).find((s) => s.data.name === SPEC) ?? await createRecord(k, def(p, 'specialty'), { name: SPEC });
      const have = new Set((await hk.find('service', {})).map((s) => String(s.data.name))); let services = 0;
      // price 0 and inactive: the owner sets the real price, then switches the service on; until then it is not shown on the website
      for (const [name, min] of DENTAL_SERVICES) if (!have.has(name)) { await createRecord(k, def(p, 'service'), { name, specialtyId: spec.id, price: 0, durationMin: min, active: false }); services++; }
      let templates = 0; if (can(req, 'noteTemplates.create')) templates = await seedTemplates(req, p, 'dental'); return { specialtyId: spec.id, services, templates }; });
    res.status(201).json({ data: out });
  }));

  /* ---- dental: book the plan's sessions as real appointments, all or nothing ---- */
  const sessions = z.object({ startDate: z.string().regex(DATE), startTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), everyDays: z.number().int().min(1).max(90).default(7), durationMin: z.number().int().min(5).max(480).default(30) });
  r.post('/dental/plans/:id/schedule-sessions', wrap(async (req, res) => {
    const p = await clinic(req); need(req, 'dentalPlans.update'); need(req, 'appointments.create'); const b = sessions.parse(req.body); const plan = await recordOf(req, req.params.id, 'dentalPlan');
    if (!['approved', 'in_progress'].includes(String(plan.data.status))) throw new HttpError(409, 'PLAN_NOT_APPROVED', 'The plan must be approved before a procedure starts');
    const made = await withTransaction(db, async (tx) => { const t = tx as unknown as Db; const k = cx(req, p, t); const hk = makeHookCtx(k, t);
      const nums = [...new Set((await hk.find('dentalProcedure', { planId: plan.id })).filter((x) => x.data.status !== 'cancelled').map((x) => Number(x.data.sessionNo ?? 1)))].sort((a, c) => a - c);
      const done = new Set((await hk.find('dentalSession', { planId: plan.id })).map((s) => Number(s.data.sessionNo))); const out: { sessionNo: number; date: string; appointmentId: string }[] = [];
      await forEachSeq(nums.filter((n) => !done.has(n)), async (n, i) => { const date = addDays(b.startDate, i * b.everyDays);
        const appt = await createRecord(k, def(p, 'appointment'), { patientId: plan.data.patientId, doctorId: plan.data.doctorId, date, startTime: b.startTime, durationMin: b.durationMin, ...(plan.data.caseId ? { caseId: plan.data.caseId } : {}), notes: `${plan.data.title} — #${n}` });
        await createRecord(k, def(p, 'dentalSession'), { planId: plan.id, sessionNo: n, appointmentId: appt.id, date }); out.push({ sessionNo: n, date, appointmentId: appt.id }); });
      return out; });
    res.status(201).json({ data: made });
  }));

  /* ---- reports overview: visits, doctor activity, absence, cancellations, income, unpaid invoices, patients without follow-up ---- */
  r.get('/reports/overview', wrap(async (req, res) => {
    const p = await clinic(req); need(req, 'appointments.read'); void p; const t = req.auth!.tenantId; const now = await tz(req);
    const from = typeof req.query.from === 'string' && DATE.test(req.query.from) ? req.query.from : `${now.date.slice(0, 8)}01`; const to = typeof req.query.to === 'string' && DATE.test(req.query.to) ? req.query.to : now.date;
    if (from > to) throw new HttpError(400, 'VALIDATION_ERROR', 'The start date must not be after the end date');
    if ((Date.parse(to) - Date.parse(from)) / 86_400_000 > 400) throw new HttpError(400, 'VALIDATION_ERROR', 'Choose a period of at most 400 days');
    const followDays = Math.min(365, Math.max(7, Number(req.query.followUpDays) || 90));
    const repo = repoFor(db, t); const grp = await repo.appointmentCounts(from, to);
    const total = (s?: string) => grp.filter((g) => !s || g.status === s).reduce((a, g) => a + g.n, 0); const cache = new Map<string, RecordRow | undefined>();
    const doctors = (await mapSeq([...new Set(grp.map((g) => g.doctorId))], async (id) => { const row = (s?: string) => grp.filter((g) => g.doctorId === id && (!s || g.status === s)).reduce((a, g) => a + g.n, 0);
      return { doctorId: id, name: (await nameOf(cache, req, id))?.data.name ?? null, appointments: row(), visits: row('completed'), noShow: row('no_show'), cancelled: row('cancelled') }; })).sort((a, b) => b.visits - a.visits);
    const noShow = total('no_show'); const lastDay = addDays(to, 1);
    const data: Record<string, unknown> = { from, to, appointments: total(), visits: total('completed'), noShow, cancelled: total('cancelled'), noShowRatePct: total() ? Math.round((noShow / total()) * 1000) / 10 : 0, doctors };
    if (can(req, 'patients.read')) {
      data.newPatients = await repo.newRecordsBetween('patient', from, lastDay);
      const cutoff = addDays(now.date, -followDays);
      data.followUpDays = followDays;
      data.patientsWithoutFollowUp = await mapSeq((await repo.patientsWithoutFollowUp(cutoff, now.date)), async (x) => ({ patientId: x.pid, name: (await nameOf(cache, req, x.pid))?.data.name ?? null, phone: (await nameOf(cache, req, x.pid))?.data.phone ?? null, lastVisit: x.lastDate }));
    }
    if (can(req, 'payments.read')) data.revenue = await repo.paymentsTotalBetween(from, lastDay);
    if (can(req, 'invoices.read')) data.unpaid = await repo.unpaidInvoices();
    res.json({ data });
  }));

  return r;
}
