import { Router, type Request } from 'express';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { hasPermission } from '@codela/shared';
import { auditLogs, platformSettings, type Db } from '@codela/db';
import { HttpError, forbidden, notFound } from './errors';
import { productOf } from './products/routes';
import { makeHookCtx } from './products/store';
import type { HookCtx, RecordRow } from './products/framework';
import { buildEtaDocument } from './products/shared/eta';

/* Egyptian e-invoicing (ETA) for Auto: build and check the document, then send it with the company's own credentials.
 * - The client secret is typed once by the owner and kept encrypted (AES-256-GCM) with SECRETS_KEY from the server's environment;
 *   it is never sent back. Without SECRETS_KEY nothing is stored and the answer says so (501).
 * - Production documents (v1.0) must be signed with the company's e-signature token: ETA_SIGNER_URL points at the signing service
 *   that holds it (it receives the document and returns it signed). The pre-production test system accepts v0.9 without a signature.
 * - Every send is one etaSubmission row and one audit row. Nothing here is faked: without credentials the answer is 501, not "sent". */
const HOSTS = { preprod: { id: 'https://id.preprod.eta.gov.eg', api: 'https://api.preprod.invoicing.eta.gov.eg' }, prod: { id: 'https://id.eta.gov.eg', api: 'https://api.invoicing.eta.gov.eg' } } as const;
const refBody = z.object({ entity: z.enum(['sale', 'saleReturn', 'invoice']), id: z.string().min(1).max(64) });
const secretKey = () => { const k = process.env.SECRETS_KEY; return k && k.length >= 16 ? createHash('sha256').update(k).digest() : null; };
const settingKey = (tenantId: string) => `eta-secret:${tenantId}`; // never listed by the platform settings API (it only serves its own fixed keys)

function seal(plain: string) { const key = secretKey()!; const iv = randomBytes(12); const c = createCipheriv('aes-256-gcm', key, iv); const data = Buffer.concat([c.update(plain, 'utf8'), c.final()]); return { iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') }; }
function open(v: { iv: string; tag: string; data: string }) { const key = secretKey(); if (!key) return null; try { const d = createDecipheriv('aes-256-gcm', key, Buffer.from(v.iv, 'base64')); d.setAuthTag(Buffer.from(v.tag, 'base64')); return Buffer.concat([d.update(Buffer.from(v.data, 'base64')), d.final()]).toString('utf8'); } catch { return null; } }

export function etaRouter(db: Db) {
  const r = Router();
  const need = (req: Request, perm: string) => { if (!hasPermission(req.auth!.permissions, perm)) throw forbidden(); };
  const shop = (req: Request) => { const p = productOf(db, req.auth!.tenantId); if (!p.entities.some((e) => e.key === 'etaProfile')) throw notFound('Route not found'); return p; };
  const ctxOf = (req: Request, d: Db): HookCtx => makeHookCtx({ db: d, tenantId: req.auth!.tenantId, userId: req.auth!.userId, product: shop(req) }, d);
  const profileOf = (ctx: HookCtx) => ctx.find('etaProfile', {})[0] as RecordRow | undefined;
  const secretOf = (tenantId: string) => { const v = db.select().from(platformSettings).where(eq(platformSettings.key, settingKey(tenantId))).get()?.value as { iv: string; tag: string; data: string } | undefined; return v ? open(v) : null; };
  const sourceOf = (ctx: HookCtx, entity: string, id: string) => { const s = ctx.get(id); if (!s || s.entityType !== entity) throw notFound('Document not found'); return s; };
  const versionOf = (profile: RecordRow | undefined) => (profile?.data.environment === 'prod' || process.env.ETA_SIGNER_URL ? '1.0' : '0.9') as '1.0' | '0.9';

  /** What is ready: the registration, the stored secret, the signing service, and the server key that protects the secret. */
  r.get('/status', (req, res, next) => { try {
    need(req, 'eInvoice.read'); const ctx = ctxOf(req, db); const p = profileOf(ctx); const env = (p?.data.environment ?? 'preprod') as 'preprod' | 'prod';
    const hasSecret = !!db.select({ k: platformSettings.key }).from(platformSettings).where(eq(platformSettings.key, settingKey(req.auth!.tenantId))).get();
    res.json({ data: { profile: !!p, profileId: p?.id ?? null, environment: env, clientId: !!p?.data.clientId, secret: hasSecret, secretsKey: !!secretKey(), signer: !!process.env.ETA_SIGNER_URL, ready: !!p && !!p.data.clientId && hasSecret && !!secretKey() && (env === 'preprod' || !!process.env.ETA_SIGNER_URL) } });
  } catch (e) { next(e); } });

  /** The owner stores the client secret from the ETA portal. It is encrypted at rest and never returned. */
  r.put('/credentials', (req, res, next) => { try {
    need(req, 'tenant.settings'); shop(req); const b = z.object({ clientSecret: z.string().trim().min(8).max(200) }).parse(req.body);
    if (!secretKey()) throw new HttpError(501, 'NOT_CONFIGURED', 'The server has no SECRETS_KEY, so the secret cannot be stored safely');
    const value = seal(b.clientSecret) as unknown as Record<string, unknown>; const key = settingKey(req.auth!.tenantId);
    db.transaction((tx) => { const d = tx as unknown as Db; d.insert(platformSettings).values({ key, value }).onConflictDoUpdate({ target: platformSettings.key, set: { value } }).run();
      d.insert(auditLogs).values({ action: 'eta.credentials_saved', tenantId: req.auth!.tenantId, actorId: req.auth!.userId, entity: 'etaProfile', entityId: null, meta: {} }).run(); });
    res.json({ data: { saved: true } });
  } catch (e) { next(e); } });

  /** The document exactly as it would be sent, with every reason the Tax Authority would refuse it. */
  r.get('/document', (req, res, next) => { try {
    need(req, 'eInvoice.read'); const b = refBody.parse(req.query); const ctx = ctxOf(req, db); const p = profileOf(ctx);
    const built = buildEtaDocument(ctx, p, b.entity, sourceOf(ctx, b.entity, b.id), versionOf(p)); res.json({ data: built });
  } catch (e) { next(e); } });

  /** Sends one document: token, signature (production), submission. The answer and the row record what the Tax Authority said. */
  r.post('/submit', async (req, res, next) => { try {
    need(req, 'eInvoice.create'); const b = refBody.parse(req.body); const tenantId = req.auth!.tenantId; const ctx = ctxOf(req, db); const p = profileOf(ctx); const src = sourceOf(ctx, b.entity, b.id);
    if (ctx.find('etaSubmission', { refId: src.id }).some((x) => ['submitted', 'valid'].includes(String(x.data.status)))) throw new HttpError(409, 'ALREADY_SENT', 'This document was already sent to the Tax Authority');
    const built = buildEtaDocument(ctx, p, b.entity, src, versionOf(p));
    if (built.issues.length) { const e = new HttpError(422, 'ETA_INVALID', 'The document is not ready for the Tax Authority'); e.fieldCodes = Object.fromEntries(built.issues.map((i) => [i.field, 'ETA_INVALID'])); e.fieldMessages = Object.fromEntries(built.issues.map((i) => [i.field, { ar: i.ar, en: i.en }])); throw e; }
    const env = (p!.data.environment ?? 'preprod') as 'preprod' | 'prod'; const secret = secretOf(tenantId);
    if (!p!.data.clientId || !secret) throw new HttpError(501, 'NOT_CONFIGURED', 'Enter the client ID and secret from the e-invoice portal first');
    if (env === 'prod' && !process.env.ETA_SIGNER_URL) throw new HttpError(501, 'NOT_CONFIGURED', 'Production documents need the e-signature service (ETA_SIGNER_URL)');
    const call = async (url: string, init: RequestInit) => { try { return await fetch(url, { ...init, signal: AbortSignal.timeout(30_000) }); } catch { throw new HttpError(502, 'ETA_UNREACHABLE', 'The Tax Authority could not be reached; try again later'); } };
    const tok = await call(`${HOSTS[env].id}/connect/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'client_credentials', client_id: String(p!.data.clientId), client_secret: secret }) });
    if (!tok.ok) throw new HttpError(502, 'ETA_AUTH_FAILED', 'The Tax Authority refused the client ID or secret');
    const token = String(((await tok.json()) as { access_token?: string }).access_token ?? '');
    let doc = built.document;
    if (built.document.documentTypeVersion === '1.0') {
      const s = await call(String(process.env.ETA_SIGNER_URL), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ document: doc }) });
      if (!s.ok) throw new HttpError(502, 'ETA_SIGN_FAILED', 'The e-signature service did not sign the document');
      doc = ((await s.json()) as { document?: Record<string, unknown> }).document ?? doc; if (!Array.isArray(doc.signatures) || !doc.signatures.length) throw new HttpError(502, 'ETA_SIGN_FAILED', 'The e-signature service did not sign the document');
    }
    const sub = await call(`${HOSTS[env].api}/api/v1.0/documentsubmissions`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ documents: [doc] }) });
    const out = (await sub.json().catch(() => ({}))) as { submissionId?: string; acceptedDocuments?: { uuid: string; internalId: string }[]; rejectedDocuments?: { internalId: string; error?: { message?: string; details?: { message?: string }[] } }[] };
    if (!sub.ok && !out.rejectedDocuments) throw new HttpError(502, 'ETA_FAILED', `The Tax Authority answered ${sub.status}`);
    const ok = out.acceptedDocuments?.find((d) => d.internalId === built.internalId); const bad = out.rejectedDocuments?.find((d) => d.internalId === built.internalId);
    const error = bad ? [bad.error?.message, ...(bad.error?.details ?? []).map((x) => x.message)].filter(Boolean).join(' — ') : undefined;
    const row = db.transaction((tx) => { const d = tx as unknown as Db; const c = makeHookCtx({ db: d, tenantId, userId: req.auth!.userId, product: shop(req) }, d);
      const created = c.create('etaSubmission', { refEntity: b.entity, refId: src.id, internalId: built.internalId, docType: built.docType, total: built.total, status: ok ? 'submitted' : 'rejected', submissionId: out.submissionId ?? '', uuid: ok?.uuid ?? '', ...(error ? { error } : {}), submittedAt: new Date().toISOString() });
      d.insert(auditLogs).values({ action: ok ? 'eta.submitted' : 'eta.rejected', tenantId, actorId: req.auth!.userId, entity: b.entity, entityId: src.id, meta: { submissionId: out.submissionId ?? null, uuid: ok?.uuid ?? null } }).run(); return created; });
    res.status(ok ? 201 : 422).json({ data: row });
  } catch (e) { next(e); } });

  /** Asks the Tax Authority whether a sent document was validated. */
  r.post('/refresh/:id', async (req, res, next) => { try {
    need(req, 'eInvoice.read'); const tenantId = req.auth!.tenantId; const ctx = ctxOf(req, db); const s = ctx.get(String(req.params.id)); if (!s || s.entityType !== 'etaSubmission' || !s.data.uuid) throw notFound('Submission not found');
    const p = profileOf(ctx); const env = (p?.data.environment ?? 'preprod') as 'preprod' | 'prod'; const secret = secretOf(tenantId); if (!p?.data.clientId || !secret) throw new HttpError(501, 'NOT_CONFIGURED', 'Enter the client ID and secret from the e-invoice portal first');
    const tok = await fetch(`${HOSTS[env].id}/connect/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'client_credentials', client_id: String(p.data.clientId), client_secret: secret }), signal: AbortSignal.timeout(30_000) }).catch(() => null);
    if (!tok?.ok) throw new HttpError(502, 'ETA_AUTH_FAILED', 'The Tax Authority refused the client ID or secret');
    const token = String(((await tok.json()) as { access_token?: string }).access_token ?? '');
    const doc = await fetch(`${HOSTS[env].api}/api/v1.0/documents/${encodeURIComponent(String(s.data.uuid))}/details`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) }).catch(() => null);
    if (!doc?.ok) throw new HttpError(502, 'ETA_FAILED', 'The Tax Authority could not be reached; try again later');
    const st = String(((await doc.json()) as { status?: string }).status ?? '').toLowerCase(); const status = st === 'valid' ? 'valid' : st === 'invalid' ? 'invalid' : 'submitted';
    db.transaction((tx) => { const d = tx as unknown as Db; makeHookCtx({ db: d, tenantId, userId: req.auth!.userId, product: shop(req) }, d).patch(s.id, { status }); });
    res.json({ data: { id: s.id, status } });
  } catch (e) { next(e); } });
  return r;
}
