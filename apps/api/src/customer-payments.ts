import express, { Router, type RequestHandler } from 'express';
import { createHash, randomBytes } from 'node:crypto';
import { and, count, eq, isNull } from 'drizzle-orm';
import { auditLogs, files, type Db, getOne } from '@codela/db';
import { HttpError, badRequest, notFound } from './errors';
import { assertWritable } from './entitlements';
import { requirePermission } from './auth';
import { detectFile } from './file-validation';
import { sendStored, storageFor } from './uploads';
import { productOf } from './products/routes';
import { getRecord } from './products/store';
import { PAYABLE } from './products/customer-payments';

const RECEIPT_MAX_BYTES = 5 * 1024 * 1024;
const MAX_UNATTACHED_PER_TENANT = 30; // receipts uploaded but never submitted: bounds abuse of the public upload

/** Public: a customer uploads the receipt of a transfer BEFORE submitting the payment request (which references the returned id). Host decides the tenant. */
export function customerPaymentPublicRouter(db: Db, o: { uploadDir: string; limiter: RequestHandler; resolveTenant: (host: string) => Promise<{ id: string } | undefined> }) {
  const r = Router();
  r.put('/customer-payment/receipt', o.limiter, express.raw({ type: () => true, limit: RECEIPT_MAX_BYTES }), async (req, res, next) => {
    let target: { tenantId: string; key: string } | undefined;
    try {
      const t = await o.resolveTenant(req.hostname.toLowerCase()); if (!t) throw notFound('Site not found');
      await assertWritable(db, t.id);
      if (!PAYABLE[(await productOf(db, t.id)).slug]) throw notFound('Not available');
      const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0); if (buf.length === 0) throw badRequest('A receipt file is required');
      let name = 'receipt'; try { name = decodeURIComponent(String(req.get('x-file-name') ?? 'receipt')); } catch { /* keep default */ }
      const d = detectFile(buf, name); if (!d || !(d.kind === 'image' || d.mime === 'application/pdf')) throw new HttpError(415, 'UNSUPPORTED_FILE_TYPE', 'The receipt must be a PNG, JPG, WEBP or PDF file');
      const open = (await getOne(db.select({ n: count() }).from(files).where(and(eq(files.tenantId, t.id), eq(files.purpose, 'receipt'), isNull(files.entityId)))))?.n ?? 0;
      if (open >= MAX_UNATTACHED_PER_TENANT) throw new HttpError(429, 'TOO_MANY_UPLOADS', 'Too many receipts are waiting to be attached; try again later');
      const key = `${randomBytes(16).toString('hex')}.${d.ext}`;
      await storageFor(o.uploadDir).write(t.id, key, buf); target = { tenantId: t.id, key };
      const f = await getOne(db.insert(files).values({ tenantId: t.id, ownerUserId: null, purpose: 'receipt', originalName: name.replace(/[^\p{L}\p{N}._-]+/gu, '_').slice(0, 80) || 'receipt', mime: d.mime, size: buf.length, sha256: createHash('sha256').update(buf).digest('hex'), storageKey: key, visibility: 'private' }).returning());
      res.status(201).json({ data: { receiptId: f.id } });
    } catch (e) { if (target) await storageFor(o.uploadDir).remove(target.tenantId, target.key).catch(() => undefined); next(e); }
  });
  return r;
}

/** Staff: view the receipt of a payment request of THEIR tenant (needs payments.read; every view is audited; never reachable through the generic file routes). */
export function customerPaymentTenantRouter(db: Db, o: { uploadDir: string }) {
  const r = Router();
  r.get('/tenant/customer-payments/:id/receipt', requirePermission('payments.read'), async (req, res, next) => {
    try {
      const a = req.auth!; const rec = await getRecord(db, a.tenantId, String(req.params.id));
      if (!rec || rec.entityType !== 'paymentRequest' || !rec.data.receiptFileId) throw notFound('Receipt not found');
      const f = await getOne(db.select().from(files).where(and(eq(files.id, String(rec.data.receiptFileId)), eq(files.tenantId, a.tenantId), eq(files.purpose, 'receipt')))); if (!f) throw notFound('Receipt not found');
      await db.insert(auditLogs).values({ action: 'customer_payment.receipt_viewed', tenantId: a.tenantId, actorId: a.userId, entity: 'paymentRequest', entityId: rec.id });
      await sendStored(res, o.uploadDir, f, 'inline', 'private, no-store');
    } catch (e) { next(e); }
  });
  return r;
}
