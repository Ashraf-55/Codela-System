import type { Request, RequestHandler, Router } from 'express';
import { z } from 'zod';
import type { Db } from '@codela/db';
import { HttpError, notFound } from './errors';
import { assertWritable } from './entitlements';
import { notifyTenant } from './notify';
import { productOf } from './products/routes';
import { createRecord, getRecord, listRecords, updateRecord } from './products/store';
import { tenantLocalNow, type RecordRow } from './products/framework';
import { mapSeq } from './async-seq';

/**
 * The Business side of the client portal (plan 7.7): the client's projects with their stages and deliverables, content waiting for approval,
 * contracts, quotations, invoices and the conversation with the company. The client is the `customer` whose e-mail equals the signed-in
 * account's (exactly like `/portal/my`). Every decision goes through the SAME entity hooks the dashboard uses, so transitions, frozen
 * contracts and project rules cannot be bypassed. Someone else's id answers like a missing one. Internal notes and costs are never returned.
 */
export interface BusinessPortalDeps { auth: RequestHandler; who: (req: Request) => Promise<{ tenantId: string; email: string }> }

const decision = z.object({ decision: z.enum(['approve', 'changes']), note: z.string().trim().max(2000).optional() });
const pick = (r: RecordRow, fields: string[]) => ({ id: r.id, code: r.code, createdAt: r.createdAt, ...Object.fromEntries(fields.filter((f) => r.data[f] !== undefined).map((f) => [f, r.data[f]])) });

export function businessPortalRoutes(r: Router, db: Db, d: BusinessPortalDeps) {
  const page = { page: 1, pageSize: 100, params: {} as Record<string, string> };
  async function mine(req: Request) {
    const { tenantId, email } = await d.who(req); const product = await productOf(db, tenantId);
    if (product.slug !== 'business') throw notFound('Not available');
    const def = (k: string) => product.entities.find((e) => e.key === k)!;
    const customer = (await listRecords(db, tenantId, def('customer'), { forced: { email }, ...page, pageSize: 1 })).rows[0];
    if (!customer) throw notFound('No customer record for this account');
    const rows = async (entity: string, forced: Record<string, unknown>, size = 100) => (await listRecords(db, tenantId, def(entity), { forced, ...page, pageSize: size, sort: 'createdAt', dir: 'desc' })).rows;
    return { tenantId, def, customer, rows, ctx: { db, tenantId, userId: null, product } };
  }
  type Mine = Awaited<ReturnType<typeof mine>>;
  /** A record of the client's own, or 404. Deliverables belong to the client through their project. */
  async function own(m: Mine, id: string, entity: string) {
    const x = await getRecord(db, m.tenantId, id); if (!x || x.entityType !== entity) throw notFound('Not found');
    const owner = entity === 'deliverable' ? (await getRecord(db, m.tenantId, String(x.data.projectId)))?.data.customerId : x.data.customerId;
    if (owner !== m.customer.id) throw notFound('Not found'); return x;
  }
  const tell = async (m: Mine, title: string, body: string) => await notifyTenant(db, m.tenantId, 'portal', title, body);

  r.get('/portal/business', d.auth, async (req, res, next) => {
    try {
      const m = await mine(req); const projects = (await m.rows('project', { customerId: m.customer.id })).filter((p) => p.data.status !== 'cancelled');
      const out = await mapSeq(projects, async (p) => ({ ...pick(p, ['name', 'status', 'progress', 'startDate', 'endDate', 'taskCount', 'doneCount', 'invoiced', 'collected']),
        stages: (await m.rows('projectStage', { projectId: p.id })).sort((a, b) => Number(a.data.position ?? 0) - Number(b.data.position ?? 0)).map((s) => pick(s, ['name', 'status', 'dueDate'])),
        deliverables: (await m.rows('deliverable', { projectId: p.id })).filter((x) => x.data.status !== 'draft').map((x) => pick(x, ['title', 'status', 'fileUrl', 'clientNote', 'decidedAt', 'stageId'])) })); // drafts are internal
      res.json({ data: {
        customer: { id: m.customer.id, code: m.customer.code, name: m.customer.data.name },
        projects: out,
        content: (await m.rows('contentItem', { customerId: m.customer.id }, 200)).filter((x) => ['client_review', 'approved', 'published'].includes(String(x.data.status))).map((x) => pick(x, ['title', 'platform', 'format', 'publishDate', 'publishTime', 'status', 'finalUrl', 'caption', 'clientNote'])),
        contracts: (await m.rows('contract', { customerId: m.customer.id })).filter((x) => x.data.status !== 'draft').map((x) => pick(x, ['title', 'value', 'billing', 'status', 'startDate', 'endDate', 'terms', 'signedBy', 'signedAt', 'projectId'])),
        quotations: (await m.rows('quotation', { customerId: m.customer.id })).filter((x) => x.data.status !== 'draft').map((x) => pick(x, ['title', 'status', 'validUntil', 'lines', 'subtotal', 'discount', 'tax', 'total'])),
        invoices: (await m.rows('invoice', { customerId: m.customer.id })).filter((x) => !['draft', 'cancelled'].includes(String(x.data.status))).map((x) => pick(x, ['status', 'total', 'paidAmount', 'dueDate', 'projectId', 'items'])),
        messages: (await m.rows('clientMessage', { customerId: m.customer.id }, 50)).map((x) => pick(x, ['body', 'direction', 'projectId'])),
      } });
    } catch (e) { next(e); }
  });

  r.post('/portal/business/deliverables/:id', d.auth, async (req, res, next) => {
    try {
      const m = await mine(req); await assertWritable(db, m.tenantId); const b = decision.parse(req.body); const x = await own(m, String(req.params.id), 'deliverable');
      if (x.data.status !== 'submitted') throw new HttpError(409, 'NOT_WAITING', 'This item is not waiting for your decision');
      if (b.decision === 'changes' && !b.note) throw new HttpError(400, 'VALIDATION_ERROR', 'Tell us what to change');
      const rec = await updateRecord(m.ctx, m.def('deliverable'), x.id, { status: b.decision === 'approve' ? 'approved' : 'rejected', clientNote: b.note ?? null });
      await tell(m, b.decision === 'approve' ? `Client approved ${rec.data.title}` : `Client asked for changes: ${rec.data.title}`, b.note ?? '');
      res.json({ data: pick(rec, ['title', 'status', 'clientNote', 'decidedAt']) });
    } catch (e) { next(e); }
  });

  r.post('/portal/business/content/:id', d.auth, async (req, res, next) => {
    try {
      const m = await mine(req); await assertWritable(db, m.tenantId); const b = decision.parse(req.body); const x = await own(m, String(req.params.id), 'contentItem');
      if (x.data.status !== 'client_review') throw new HttpError(409, 'NOT_WAITING', 'This item is not waiting for your decision');
      if (b.decision === 'changes' && !b.note) throw new HttpError(400, 'VALIDATION_ERROR', 'Tell us what to change');
      const rec = await updateRecord(m.ctx, m.def('contentItem'), x.id, { status: b.decision === 'approve' ? 'approved' : 'in_progress', clientNote: b.note ?? null });
      await tell(m, b.decision === 'approve' ? `Client approved ${rec.code}` : `Client asked for changes on ${rec.code}`, b.note ?? String(rec.data.title));
      res.json({ data: pick(rec, ['title', 'status', 'clientNote']) });
    } catch (e) { next(e); }
  });

  r.post('/portal/business/contracts/:id/sign', d.auth, async (req, res, next) => {
    try {
      const m = await mine(req); await assertWritable(db, m.tenantId); const b = z.object({ name: z.string().trim().min(3).max(120), agree: z.literal(true) }).parse(req.body); const x = await own(m, String(req.params.id), 'contract');
      if (x.data.status !== 'sent') throw new HttpError(409, 'NOT_WAITING', 'This contract is not waiting for your signature');
      const rec = await updateRecord(m.ctx, m.def('contract'), x.id, { status: 'signed', signedBy: b.name });
      await tell(m, `Contract ${rec.code} signed by the client`, b.name);
      res.json({ data: pick(rec, ['title', 'status', 'signedBy', 'signedAt']) });
    } catch (e) { next(e); }
  });

  r.post('/portal/business/quotations/:id', d.auth, async (req, res, next) => {
    try {
      const m = await mine(req); await assertWritable(db, m.tenantId); const b = z.object({ decision: z.enum(['accept', 'reject']) }).parse(req.body); const x = await own(m, String(req.params.id), 'quotation');
      if (x.data.status !== 'sent') throw new HttpError(409, 'NOT_WAITING', 'This quotation is not waiting for your decision');
      if (x.data.validUntil && String(x.data.validUntil) < (await tenantLocalNow({ db, tenantId: m.tenantId, now: new Date() })).date) /* the business's day, not UTC (audit M-8) */ throw new HttpError(409, 'QUOTE_EXPIRED', 'This quotation has expired; ask us for a new one');
      const rec = await updateRecord(m.ctx, m.def('quotation'), x.id, { status: b.decision === 'accept' ? 'accepted' : 'rejected' }); // accepting wins the linked deal (quotation hook)
      if (b.decision === 'reject') await tell(m, `Client rejected quotation ${rec.code}`, String(rec.data.title));
      res.json({ data: pick(rec, ['title', 'status', 'total']) });
    } catch (e) { next(e); }
  });

  r.post('/portal/business/messages', d.auth, async (req, res, next) => {
    try {
      const m = await mine(req); await assertWritable(db, m.tenantId); const b = z.object({ body: z.string().trim().min(1).max(3000), projectId: z.string().max(64).optional() }).parse(req.body);
      if (b.projectId) await own(m, b.projectId, 'project');
      const rec = await createRecord(m.ctx, m.def('clientMessage'), { customerId: m.customer.id, projectId: b.projectId, body: b.body }); // no user => direction "in"
      await tell(m, `New message from ${m.customer.data.name}`, b.body.slice(0, 200));
      res.status(201).json({ data: pick(rec, ['body', 'direction', 'projectId']) });
    } catch (e) { next(e); }
  });
}
