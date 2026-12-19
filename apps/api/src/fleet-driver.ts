import express, { type Request, type Router } from 'express';
import { createHash, randomBytes } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { files, memberships, roles, rolePermissions, users, type Db, getOne, withTransaction } from '@codela/db';
import { z } from 'zod';
import { HttpError, badRequest, conflict, notFound } from './errors';
import { assertWithinLimit, assertWritable } from './entitlements';
import { requirePermission } from './auth';
import { detectFile } from './file-validation';
import { sendStored, storageFor } from './uploads';
import { productOf } from './products/routes';
import { createRecord, getRecord, listRecords, makeHookCtx, updateRecord } from './products/store';
import { suggest } from './products/defs/fleet-dispatch';
import { applyRoute, branchesOverview, forecastDemand, planBranch } from './products/defs/fleet-or';

/**
 * Driver portal API (fleet). A driver is a normal login whose role has ONLY the `driver.use` permission, so no generic dashboard/API module is reachable;
 * every route here resolves the driver record from the session and only ever touches shipments assigned to THAT driver.
 * Delivery rules stay in the shipment hooks (transitions, COD collection booked on delivery); this layer adds ownership, proof of delivery and cash reconciliation.
 */
export interface FleetDriverDeps { uploadDir: string; hashPassword: (p: string) => Promise<string>; assertWithinLimit: (db: Db, tenantId: string, key: 'maxEmployees') => Promise<void>; audit: (action: string, tenantId: string, actorId: string, entity: string, id: string) => Promise<unknown>; isUnique: (e: unknown) => boolean }
const DRIVER_TARGETS = ['picked_up', 'out_for_delivery', 'delivered', 'failed_attempt'] as const;
const TERMINAL = ['delivered', 'returned', 'cancelled'];
const PROOF_MAX = 5 * 1024 * 1024;
const statusBody = z.object({ status: z.enum(DRIVER_TARGETS), reason: z.string().trim().min(3).max(300).optional(), recipientName: z.string().trim().min(2).max(120).optional(), note: z.string().trim().max(500).optional(), collected: z.number().int().min(0).optional(),
  // optional GPS point of the driver at the moment of the update (sent only when the driver allowed location access)
  lat: z.number().min(-90).max(90).optional(), lng: z.number().min(-180).max(180).optional() }).refine((v) => (v.lat === undefined) === (v.lng === undefined), 'lat and lng go together');
const accountBody = z.object({ driverId: z.string().min(1).max(64), email: z.string().trim().toLowerCase().email().max(200), name: z.string().trim().min(1).max(120).optional(), password: z.string().min(10).max(200) });

export function fleetDriverRoutes(r: Router, db: Db, d: FleetDriverDeps) {
  const fleetOnly = async (tenantId: string) => { const p = await productOf(db, tenantId); if (p.slug !== 'fleet') throw notFound('Not available'); return p; };
  async function driverOf(req: Request) {
    const a = req.auth!; const p = await fleetOnly(a.tenantId); const def = (k: string) => p.entities.find((e) => e.key === k)!;
    const drv = (await listRecords(db, a.tenantId, def('driver'), { forced: { userId: a.userId }, page: 1, pageSize: 1, params: {} })).rows[0];
    if (!drv || drv.data.active === false) throw new HttpError(403, 'NO_DRIVER_PROFILE', 'This account is not linked to an active driver');
    return { a, p, def, drv, ctx: { db, tenantId: a.tenantId, userId: a.userId, product: p } };
  }
  const own = async (x: Awaited<ReturnType<typeof driverOf>>, id: string) => { const s = await getRecord(db, x.a.tenantId, id); if (!s || s.entityType !== 'shipment' || s.data.driverId !== x.drv.id) throw notFound('Shipment not found'); return s; };
  const view = (s: { id: string; code?: string | null; data: Record<string, unknown>; createdAt: string }) => ({ id: s.id, code: s.code, status: s.data.status, recipientName: s.data.recipientName, recipientPhone: s.data.recipientPhone, recipientAddress: s.data.recipientAddress, recipientCity: s.data.recipientCity,
    description: s.data.description ?? '', notes: s.data.notes ?? '', codAmount: Number(s.data.codAmount ?? 0), attempts: Number(s.data.attempts ?? 0), failureReason: s.data.failureReason ?? '', deliveredAt: s.data.deliveredAt ?? null, onRoute: !!s.data.nextLineId, proofName: s.data.proofName ?? '', hasProof: !!s.data.proofFileId, collectedAmount: s.data.collectedAmount ?? null, routeSeq: s.data.routeSeq ?? null, windowFrom: s.data.windowFrom ?? null, windowTo: s.data.windowTo ?? null, createdAt: s.createdAt });

  r.get('/tenant/driver/me', requirePermission('driver.use'), async (req, res, next) => {
    try { const x = await driverOf(req); const all = (await listRecords(db, x.a.tenantId, x.def('shipment'), { forced: { driverId: x.drv.id }, page: 1, pageSize: 500, params: {} })).rows;
      res.json({ data: { statusLabels: x.def('shipment').fields.status.valueLabels ?? {}, id: x.drv.id, name: x.drv.data.name, phone: x.drv.data.phone ?? '', active: all.filter((s) => !TERMINAL.includes(String(s.data.status))).length, delivered: all.filter((s) => s.data.status === 'delivered').length, cashPending: all.filter((s) => s.data.status === 'delivered').reduce((n, s) => n + Number(s.data.codAmount ?? 0), 0) } }); } catch (e) { next(e); }
  });
  r.get('/tenant/driver/shipments', requirePermission('driver.use'), async (req, res, next) => {
    try {
      const x = await driverOf(req); const scope = req.query.scope === 'history' ? 'history' : 'active';
      const rows = (await listRecords(db, x.a.tenantId, x.def('shipment'), { forced: { driverId: x.drv.id }, page: 1, pageSize: 500, sort: 'createdAt', dir: 'desc', params: {} })).rows.filter((s) => (scope === 'history') === TERMINAL.includes(String(s.data.status)));
      if (scope === 'active') rows.sort((p, q) => Number(p.data.routeSeq ?? 1e9) - Number(q.data.routeSeq ?? 1e9)); // in the order of the planned route
      res.json({ data: rows.slice(0, 100).map(view) });
    } catch (e) { next(e); }
  });
  r.post('/tenant/driver/shipments/:id/status', requirePermission('driver.use'), async (req, res, next) => {
    try {
      const x = await driverOf(req); await assertWritable(db, x.a.tenantId); const b = statusBody.parse(req.body); const s = await own(x, String(req.params.id));
      if (b.status === 'failed_attempt' && !b.reason) throw badRequest('A reason is required for a failed delivery');
      if (b.status === 'delivered') {
        if (!b.recipientName) throw badRequest('Enter the name of the person who received the shipment');
        const cod = Number(s.data.codAmount ?? 0); if ((b.collected ?? 0) !== cod) throw new HttpError(409, 'COD_MISMATCH', cod > 0 ? `Collect exactly the COD amount (${cod}); report any difference to the dispatcher instead of delivering` : 'This shipment has no cash to collect');
      }
      const sdef = x.def('shipment'); const upd = await updateRecord(x.ctx, sdef, s.id, { status: b.status, ...(b.status === 'failed_attempt' ? { failureReason: b.reason } : {}) });
      if (b.lat !== undefined && b.lng !== undefined) { const h = makeHookCtx(x.ctx, db), at = new Date().toISOString(); await h.patch(s.id, { lastLocation: `${b.lat.toFixed(5)},${b.lng.toFixed(5)}`, lastLocationAt: at }); await h.patch(x.drv.id, { lastLat: b.lat.toFixed(5), lastLng: b.lng.toFixed(5), lastSeenAt: at }); } // the driver's position also feeds dispatch by distance
      if (b.status === 'delivered') await makeHookCtx(x.ctx, db).patch(s.id, { proofName: b.recipientName, proofNote: b.note || undefined, collectedAmount: b.collected ?? 0 });
      res.json({ data: view((await getRecord(db, x.a.tenantId, upd.id))!) });
    } catch (e) { next(e); }
  });
  // the driver reports a problem on one of their shipments (lost, damaged, cash difference, complaint): it becomes an incident for the team
  const problemBody = z.object({ type: z.enum(['lost', 'damaged', 'cod_mismatch', 'complaint', 'other']), note: z.string().trim().min(3).max(500), amount: z.number().int().min(0).max(1_000_000_000).optional() });
  r.post('/tenant/driver/shipments/:id/incident', requirePermission('driver.use'), async (req, res, next) => {
    try {
      const x = await driverOf(req); await assertWritable(db, x.a.tenantId); const b = problemBody.parse(req.body); const s = await own(x, String(req.params.id));
      const inc = await createRecord(x.ctx, x.def('incident'), { shipmentId: s.id, type: b.type, description: b.note, ...(b.amount !== undefined ? { amount: b.amount } : {}) }, { system: true });
      await makeHookCtx(x.ctx, db).patch(inc.id, { source: 'driver' }); res.status(201).json({ data: { code: inc.code } });
    } catch (e) { next(e); }
  });
  r.put('/tenant/driver/shipments/:id/proof', requirePermission('driver.use'), express.raw({ type: () => true, limit: PROOF_MAX }), async (req, res, next) => {
    let target: { tenantId: string; key: string } | undefined;
    try {
      const x = await driverOf(req); await assertWritable(db, x.a.tenantId); const s = await own(x, String(req.params.id));
      if (!['out_for_delivery', 'delivered', 'failed_attempt'].includes(String(s.data.status))) throw new HttpError(409, 'NOT_OUT_FOR_DELIVERY', 'Proof can be added once the shipment is out for delivery');
      const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0); if (!buf.length) throw badRequest('A photo is required');
      const det = detectFile(buf, 'proof'); if (!det || det.kind !== 'image') throw new HttpError(415, 'UNSUPPORTED_FILE_TYPE', 'The proof must be a PNG, JPG or WEBP photo');
      const key = `${randomBytes(16).toString('hex')}.${det.ext}`; await storageFor(d.uploadDir).write(x.a.tenantId, key, buf); target = { tenantId: x.a.tenantId, key };
      const f = await getOne(db.insert(files).values({ tenantId: x.a.tenantId, ownerUserId: x.a.userId, purpose: 'proof', originalName: 'proof', mime: det.mime, size: buf.length, sha256: createHash('sha256').update(buf).digest('hex'), storageKey: key, visibility: 'private', entityType: 'shipment', entityId: s.id }).returning());
      const old = s.data.proofFileId ? await getOne(db.select().from(files).where(and(eq(files.id, String(s.data.proofFileId)), eq(files.tenantId, x.a.tenantId), eq(files.purpose, 'proof')))) : undefined;
      await makeHookCtx(x.ctx, db).patch(s.id, { proofFileId: f.id });
      if (old) { await db.delete(files).where(eq(files.id, old.id)); await storageFor(d.uploadDir).remove(x.a.tenantId, old.storageKey).catch(() => undefined); }
      res.status(201).json({ data: { ok: true } });
    } catch (e) { if (target) await storageFor(d.uploadDir).remove(target.tenantId, target.key).catch(() => undefined); next(e); }
  });

  // ---- staff side: review the proof photo, and create driver logins ----
  r.get('/tenant/fleet/shipments/:id/proof', requirePermission('shipments.read'), async (req, res, next) => {
    try {
      const a = req.auth!; await fleetOnly(a.tenantId); const s = await getRecord(db, a.tenantId, String(req.params.id)); if (!s || s.entityType !== 'shipment' || !s.data.proofFileId) throw notFound('Proof not found');
      const f = await getOne(db.select().from(files).where(and(eq(files.id, String(s.data.proofFileId)), eq(files.tenantId, a.tenantId), eq(files.purpose, 'proof')))); if (!f) throw notFound('Proof not found');
      await d.audit('shipment.proof_viewed', a.tenantId, a.userId, 'shipment', s.id); await sendStored(res, d.uploadDir, f, 'inline', 'private, no-store');
    } catch (e) { next(e); }
  });
  /** A web shipping request becomes a shipment (plan 7.8: one contact, one request): the sender is found by phone or added as a customer, and the shipment form opens filled from the request. */
  r.post('/tenant/fleet/shipping-requests/:id/convert', requirePermission('shipments.create'), async (req, res, next) => {
    try {
      const a = req.auth!; const p = await fleetOnly(a.tenantId); await assertWritable(db, a.tenantId); const rq = await getRecord(db, a.tenantId, String(req.params.id));
      if (!rq || rq.entityType !== 'shippingRequest') throw notFound('Shipping request not found'); if (rq.data.status !== 'new') throw conflict('This shipping request was already converted or rejected');
      const c = makeHookCtx({ db, tenantId: a.tenantId, userId: a.userId, product: p }, db); const phone = String(rq.data.phone);
      const found = (await c.find('customer', { phone }))[0]; const cust = p.entities.find((e) => e.key === 'customer')!;
      const customerId = found?.id ?? (await createRecord({ db, tenantId: a.tenantId, userId: a.userId, product: p }, cust, { name: rq.data.name, phone, address: rq.data.pickupAddress })).id;
      res.json({ data: { customerId, prefill: { requestId: rq.id, senderId: customerId, recipientAddress: rq.data.dropAddress, weightGrams: rq.data.weightGrams, serviceType: rq.data.serviceType, description: rq.data.description } } });
    } catch (e) { next(e); }
  });
  // smart dispatch (plan 8.3): the system suggests a driver per waiting shipment with a score and a reason; the dispatcher approves or changes each one
  r.get('/tenant/fleet/dispatch/suggest', requirePermission('dispatch.create'), async (req, res, next) => {
    try {
      const a = req.auth!; const p = await fleetOnly(a.tenantId); const c = makeHookCtx({ db, tenantId: a.tenantId, userId: a.userId, product: p }, db);
      const t0 = performance.now(); const out = await suggest(c); res.json({ data: { ...out, ms: Math.round(performance.now() - t0) } });
    } catch (e) { next(e); }
  });
  const applyBody = z.object({ items: z.array(z.object({ shipmentId: z.string().min(1).max(64), driverId: z.string().min(1).max(64) })).min(1).max(200) });
  r.post('/tenant/fleet/dispatch/apply', requirePermission('dispatch.create'), async (req, res, next) => {
    try {
      const a = req.auth!; const p = await fleetOnly(a.tenantId); await assertWritable(db, a.tenantId); const { items } = applyBody.parse(req.body); const def = p.entities.find((e) => e.key === 'assignment')!;
      // each one on its own: a shipment someone else just assigned is reported, the rest still go through
      const done: string[] = []; const failed: { shipmentId: string; error: string }[] = [];
      for (const it of items) {
        try { await assertWithinLimit(db, a.tenantId, 'maxRecords'); await createRecord({ db, tenantId: a.tenantId, userId: a.userId, product: p }, def, it); done.push(it.shipmentId); } // its own transaction, all the assignment rules apply
        catch (e) { if (e instanceof HttpError) failed.push({ shipmentId: it.shipmentId, error: e.message }); else throw e; }
      }
      await d.audit('fleet.dispatch.applied', a.tenantId, a.userId, 'assignment', String(done.length));
      res.json({ data: { assigned: done.length, failed } });
    } catch (e) { next(e); }
  });
  // route planning (fleet-or.ts): today's routes for one branch, applying a route, and the demand forecast
  const orCtx = async (req: Request) => { const a = req.auth!; const p = await fleetOnly(a.tenantId); return { a, p, c: makeHookCtx({ db, tenantId: a.tenantId, userId: a.userId, product: p }, db) }; };
  r.get('/tenant/fleet/or/branches', requirePermission('dispatch.create'), async (req, res, next) => {
    try { res.json({ data: await branchesOverview((await orCtx(req)).c) }); } catch (e) { next(e); }
  });
  r.get('/tenant/fleet/or/plan', requirePermission('dispatch.create'), async (req, res, next) => {
    try { const { c } = await orCtx(req); const branchId = z.string().min(1).max(64).parse(req.query.branchId); res.json({ data: await planBranch(c, branchId) }); } catch (e) { next(e); }
  });
  const routeBody = z.object({ branchId: z.string().min(1).max(64), driverId: z.string().min(1).max(64), shipmentIds: z.array(z.string().min(1).max(64)).min(1).max(200) });
  r.post('/tenant/fleet/or/apply', requirePermission('dispatch.create'), async (req, res, next) => {
    try {
      const { a, p } = await orCtx(req); await assertWritable(db, a.tenantId); const b = routeBody.parse(req.body); await assertWithinLimit(db, a.tenantId, 'maxRecords');
      const out = await withTransaction(db, async (tx) => await applyRoute(makeHookCtx({ db: tx as unknown as Db, tenantId: a.tenantId, userId: a.userId, product: p }, tx as unknown as Db), b.branchId, b.driverId, b.shipmentIds));
      if (out.route) await d.audit('fleet.route.applied', a.tenantId, a.userId, 'deliveryRoute', out.route.id);
      res.status(out.route ? 201 : 409).json({ data: out });
    } catch (e) { next(e); }
  });
  r.get('/tenant/fleet/or/forecast', requirePermission('shipments.read'), async (req, res, next) => {
    try { const { c } = await orCtx(req); const q = z.object({ days: z.coerce.number().int().min(1).max(28).default(7), branchId: z.string().min(1).max(64).optional() }).parse(req.query); res.json({ data: await forecastDemand(c, q.days, q.branchId) }); } catch (e) { next(e); }
  });
  r.post('/tenant/fleet/driver-accounts', requirePermission('employees.manage'), async (req, res, next) => {
    try {
      const a = req.auth!; const p = await fleetOnly(a.tenantId); const b = accountBody.parse(req.body);
      const drv = await getRecord(db, a.tenantId, b.driverId); if (!drv || drv.entityType !== 'driver') throw notFound('Driver not found');
      if (drv.data.userId) throw conflict('This driver already has a login');
      await d.assertWithinLimit(db, a.tenantId, 'maxEmployees'); const hash = await d.hashPassword(b.password);
      const user = await withTransaction(db, async (tx) => {
        let role = await getOne(tx.select().from(roles).where(and(eq(roles.tenantId, a.tenantId), eq(roles.name, 'driver'))));
        if (!role) { role = await getOne(tx.insert(roles).values({ tenantId: a.tenantId, name: 'driver', isSystem: true }).returning()); await tx.insert(rolePermissions).values({ roleId: role.id, permission: 'driver.use' }); }
        const u = await getOne(tx.insert(users).values({ email: b.email, passwordHash: hash, name: b.name ?? String(drv.data.name) }).returning());
        await tx.insert(memberships).values({ userId: u.id, tenantId: a.tenantId, roleId: role.id }); return u;
      });
      await makeHookCtx({ db, tenantId: a.tenantId, userId: a.userId, product: p }, db).patch(drv.id, { userId: user.id });
      await d.audit('driver.account_created', a.tenantId, a.userId, 'user', user.id);
      res.status(201).json({ data: { userId: user.id, email: user.email, driverId: drv.id } });
    } catch (e) { next(d.isUnique(e) ? conflict('Email already registered') : e); }
  });
}
