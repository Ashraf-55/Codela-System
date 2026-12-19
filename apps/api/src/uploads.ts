import express, { Router } from 'express';
import { createHash, randomBytes } from 'node:crypto';
import { copyFileSync, mkdirSync, renameSync, rmSync, writeFileSync, createReadStream, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import path from 'node:path';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { files, auditLogs, records, type Db, rawGet, getOne } from '@codela/db';
import { HttpError, badRequest, forbidden, notFound } from './errors';
import { assertWritable, getEntitlements } from './entitlements';
import { requirePermission } from './auth';
import { MAX_UPLOAD_BYTES, MAX_VIDEO_BYTES, PURPOSES, RULES, detectVideoHead, validateUpload, sanitizeName, type Purpose } from './file-validation';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createWriteStream, statSync } from 'node:fs';
import { hasPermission } from '@codela/shared';
import { productOf } from './products/routes';
import { deleteObject, getObject, putObject, S3Error, s3ConfigFromEnv, type S3Config } from './s3';
import { filterSeq } from './async-seq';

/** Which permission may upload each purpose (staff side). Reading a private file needs customers.read; logos need tenant.settings. */
const RECORD_PURPOSES: string[] = ['document', 'medical'];
const UPLOAD_PERMISSION: Record<Purpose, string> = { logo: 'tenant.settings', site: 'tenant.settings', avatar: 'customers.update', product: 'customers.update', document: 'customers.update', medical: 'customers.update', education: 'customers.update', video: 'customers.update' };
const SAFE_KEY = /^[a-f0-9]{32}\.(png|jpg|gif|webp|pdf|docx|xlsx|pptx|txt|csv|mp4|webm)$/;

/** Attachments inherit the access rules of the record they belong to (e.g. a front-desk user who cannot read medical records cannot read their attachments). */
const entityAllows = async (db: Db, perms: string[], tenantId: string, entityType: string | null, action: 'read' | 'update' | 'attach'): Promise<boolean> => {
  if (!entityType) return true;
  const def = (await productOf(db, tenantId)).entities.find((e) => e.key === entityType); if (!def) return false;
  // attaching to a history-only record (a tooth entry, never edited) needs the right to add such records; anything else needs the right to edit it
  return hasPermission(perms, `${def.module}.${action === 'attach' ? (def.noUpdate ? 'create' : 'update') : action}`);
};

export const storedBytes = async (db: Db, tenantId: string) => (await rawGet(db, sql`select coalesce(sum(size),0) as n from files where tenant_id = ${tenantId}`) as { n: number }).n;

/** Range of a byte-range request for a video (lets <video> seek and resume): null = whole file, 'bad' = not satisfiable. */
function videoRange(res: express.Response, f: typeof files.$inferSelect): { start: number; end: number } | null | 'bad' {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(res.req?.headers.range ?? ''));
  if (!(m && (m[1] || m[2]) && f.mime.startsWith('video/'))) return null;
  const size = f.size; const start = m[1] ? Number(m[1]) : size - Number(m[2]); let end = m[1] && m[2] ? Number(m[2]) : size - 1; if (!m[1]) end = size - 1;
  if (!(start >= 0 && start < size) || end < start) return 'bad';
  return { start, end: Math.min(end, size - 1) };
}
/** Headers that stop the browser from ever executing a stored file as a page; then the status for a whole file or a range. Returns false when the range cannot be served. */
function sendHeaders(res: express.Response, f: typeof files.$inferSelect, disposition: 'inline' | 'attachment', cache: string, range: Awaited<ReturnType<typeof videoRange>>): boolean {
  res.setHeader('content-type', f.mime); res.setHeader('content-length', String(f.size));
  res.setHeader('x-content-type-options', 'nosniff'); res.setHeader('content-security-policy', "default-src 'none'; sandbox"); res.setHeader('cross-origin-resource-policy', 'same-site');
  res.setHeader('cache-control', cache); res.setHeader('accept-ranges', 'bytes');
  const asciiName = f.originalName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  res.setHeader('content-disposition', `${disposition}; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(f.originalName)}`);
  if (range === 'bad') { res.status(416); res.setHeader('content-range', `bytes */${f.size}`); res.setHeader('content-length', '0'); res.end(); return false; }
  if (range) { res.status(206); res.setHeader('content-range', `bytes ${range.start}-${range.end}/${f.size}`); res.setHeader('content-length', String(range.end - range.start + 1)); }
  return true;
}

/** Absolute path of a stored object on local disk; the key shape is re-checked so a corrupted row can never escape the upload directory. */
export function absPath(uploadDir: string, tenantId: string, key: string): string { if (!SAFE_KEY.test(key)) throw new HttpError(500, 'INTERNAL', 'Invalid storage key'); return path.join(uploadDir, tenantId, key); }

/**
 * Where uploaded files live. ONE storage layer for every upload in the app (files, avatars, receipts, proofs, lesson videos): the routes keep
 * their own validation and access checks and only hand bytes to / take bytes from here. Local disk (UPLOAD_DIR) is the default; with
 * UPLOAD_STORAGE=s3 the same keys (<tenant>/<key>) go to an S3-compatible bucket, so several API servers share the files (plan T6, multi-server).
 */
export interface FileStorage {
  readonly kind: 'local' | 's3';
  /** stores a new object; never overwrites one that exists */
  write(tenantId: string, key: string, data: Buffer): Promise<void>;
  /** a local path a streamed upload is written to before commit() */
  tempPath(tenantId: string): string;
  /** moves a finished temp file to its key (the temp file is gone afterwards) */
  commit(tenantId: string, key: string, tempFile: string): Promise<void>;
  remove(tenantId: string, key: string): Promise<void>;
  /** writes the object's bytes to a local file (backups) */
  copyTo(tenantId: string, key: string, dest: string): Promise<void>;
  serve(res: express.Response, f: typeof files.$inferSelect, disposition: 'inline' | 'attachment', cache: string): Promise<void>;
}

export function localStorage(uploadDir: string): FileStorage {
  return {
    kind: 'local',
    async write(tenantId, key, data) { const target = absPath(uploadDir, tenantId, key); mkdirSync(path.dirname(target), { recursive: true }); writeFileSync(target, data, { flag: 'wx', mode: 0o640 }); },
    tempPath(tenantId) { mkdirSync(path.join(uploadDir, tenantId), { recursive: true }); return absPath(uploadDir, tenantId, `${randomBytes(16).toString('hex')}.mp4`); },
    async commit(tenantId, key, tempFile) { renameSync(tempFile, absPath(uploadDir, tenantId, key)); },
    async remove(tenantId, key) { rmSync(absPath(uploadDir, tenantId, key), { force: true }); },
    async copyTo(tenantId, key, dest) { copyFileSync(absPath(uploadDir, tenantId, key), dest); },
    async serve(res, f, disposition, cache) {
      const abs = absPath(uploadDir, f.tenantId, f.storageKey); if (!existsSync(abs)) throw notFound('File content is missing');
      const range = videoRange(res, f); if (!sendHeaders(res, f, disposition, cache, range)) return;
      (typeof range === 'object' && range ? createReadStream(abs, { start: range.start, end: range.end }) : createReadStream(abs)).pipe(res);
    },
  };
}

export function s3Storage(c: S3Config): FileStorage {
  const objectKey = (tenantId: string, key: string) => { if (!SAFE_KEY.test(key) || !/^[A-Za-z0-9-]+$/.test(tenantId)) throw new HttpError(500, 'INTERNAL', 'Invalid storage key'); return `${tenantId}/${key}`; };
  return {
    kind: 's3',
    async write(tenantId, key, data) { await putObject(c, objectKey(tenantId, key), data); },
    tempPath() { return path.join(tmpdir(), `codela-upload-${randomBytes(16).toString('hex')}`); },
    async commit(tenantId, key, tempFile) { try { await putObject(c, objectKey(tenantId, key), { file: tempFile }); } finally { rmSync(tempFile, { force: true }); } },
    async remove(tenantId, key) { await deleteObject(c, objectKey(tenantId, key)); },
    async copyTo(tenantId, key, dest) { const r = await getObject(c, objectKey(tenantId, key)); await pipeline(Readable.fromWeb(r.body as never), createWriteStream(dest, { flags: 'wx' })); },
    async serve(res, f, disposition, cache) {
      const range = videoRange(res, f); let r: Response;
      try { r = await getObject(c, objectKey(f.tenantId, f.storageKey), typeof range === 'object' && range ? `bytes=${range.start}-${range.end}` : undefined); }
      catch (e) { if (e instanceof S3Error && e.status === 404) throw notFound('File content is missing'); throw e; }
      if (!sendHeaders(res, f, disposition, cache, range)) { await r.body?.cancel(); return; }
      Readable.fromWeb(r.body as never).on('error', () => res.destroy()).pipe(res);
    },
  };
}

/** The storage of each upload directory (the app registers its choice at start; anything unregistered is the local disk). */
const storages = new Map<string, FileStorage>();
export function useStorage(uploadDir: string, storage: FileStorage) { storages.set(uploadDir, storage); }
export function storageFor(uploadDir: string): FileStorage { return storages.get(uploadDir) ?? localStorage(uploadDir); }
/** UPLOAD_STORAGE=s3 with UPLOAD_S3_*; anything else is the local disk. A missing S3 setting is a start-up error, never a silent fallback. */
export function storageFromEnv(uploadDir: string, env: NodeJS.ProcessEnv = process.env): FileStorage {
  if ((env.UPLOAD_STORAGE ?? 'local') !== 's3') return localStorage(uploadDir);
  const c = s3ConfigFromEnv('UPLOAD', env); if (!c) throw new Error('UPLOAD_STORAGE=s3 needs UPLOAD_S3_ENDPOINT, UPLOAD_S3_BUCKET, UPLOAD_S3_ACCESS_KEY_ID and UPLOAD_S3_SECRET_ACCESS_KEY');
  return s3Storage(c);
}
/** Streams a stored file with headers that stop the browser from ever executing it as a page (video byte ranges supported). */
export function sendStored(res: express.Response, uploadDir: string, f: typeof files.$inferSelect, disposition: 'inline' | 'attachment', cache: string): Promise<void> {
  return storageFor(uploadDir).serve(res, f, disposition, cache);
}

export function filesRouters(db: Db, opts: { uploadDir: string }) {
  const authed = Router(); const pub = Router();
  const store = () => storageFor(opts.uploadDir);
  const view = (f: typeof files.$inferSelect) => ({ entityType: f.entityType, entityId: f.entityId, id: f.id, purpose: f.purpose, name: f.originalName, mime: f.mime, size: f.size, visibility: f.visibility, createdAt: f.createdAt, url: f.visibility === 'public' ? `/api/v1/public/files/${f.id}` : `/api/v1/tenant/files/${f.id}` });

  /** Hosted lesson videos: streamed to disk (never held in memory), content-sniffed from the first bytes, size-capped, tied to one lesson of the caller's own tenant. */
  authed.post('/tenant/files/video', async (req, res, next) => {
    let target = ''; let stored: { tenantId: string; key: string } | null = null;
    try {
      const a = req.auth!; const entityId = String(req.query.entityId ?? '');
      if (!await entityAllows(db, a.permissions, a.tenantId, 'lesson', 'update')) throw new HttpError(403, 'FORBIDDEN', 'You do not have permission to perform this action');
      await assertWritable(db, a.tenantId);
      const lesson = await getOne(db.select({ id: records.id }).from(records).where(and(eq(records.id, entityId), eq(records.entityType, 'lesson'), eq(records.tenantId, a.tenantId)))); if (!lesson) throw notFound('Lesson not found'); // never attach to another tenant
      const declared = Number(req.get('content-length') ?? NaN); if (!Number.isFinite(declared) || declared <= 0) throw new HttpError(411, 'LENGTH_REQUIRED', 'Content-Length is required');
      if (declared > MAX_VIDEO_BYTES) throw new HttpError(413, 'FILE_TOO_LARGE', `Video exceeds the ${Math.floor(MAX_VIDEO_BYTES / 1048576)} MB limit`);
      const limitMb = (await getEntitlements(db, a.tenantId)).limits.storageMb;
      if (typeof limitMb === 'number' && await storedBytes(db, a.tenantId) + declared > limitMb * 1024 * 1024) throw new HttpError(403, 'PLAN_LIMIT_EXCEEDED', `Storage limit reached (${limitMb} MB). Delete files, upgrade your plan or add storage.`);
      let name = 'video'; try { name = decodeURIComponent(String(req.get('x-file-name') ?? 'video')); } catch { /* keep default */ }
      const hash = createHash('sha256'); let size = 0; let head = Buffer.alloc(0); let detected: Awaited<ReturnType<typeof detectVideoHead>> = null; let key = '';
      const gate = new Transform({ transform(chunk: Buffer, _enc, cb) {
        size += chunk.length; if (size > MAX_VIDEO_BYTES || size > declared) return cb(new HttpError(413, 'FILE_TOO_LARGE', 'Video exceeds the allowed size'));
        if (!detected) { head = Buffer.concat([head, chunk]).subarray(0, 64); if (head.length < 12) { hash.update(chunk); return cb(null, chunk); } detected = detectVideoHead(head); if (!detected) return cb(new HttpError(415, 'UNSUPPORTED_FILE_TYPE', 'Only MP4 and WebM videos are allowed')); }
        hash.update(chunk); cb(null, chunk);
      } });
      // the file name needs the detected extension, which is known only after the first chunk: write to a temp file, then commit it to its key
      target = store().tempPath(a.tenantId);
      await pipeline(req, gate, createWriteStream(target, { flags: 'wx', mode: 0o640 }));
      if (!detected || size === 0) throw new HttpError(415, 'UNSUPPORTED_FILE_TYPE', 'Only MP4 and WebM videos are allowed');
      key = `${randomBytes(16).toString('hex')}.${(detected as { ext: string }).ext}`; const bytes = statSync(target).size;
      await store().commit(a.tenantId, key, target); target = ''; stored = { tenantId: a.tenantId, key };
      const row = await getOne(db.insert(files).values({ tenantId: a.tenantId, ownerUserId: a.userId, purpose: 'video', originalName: sanitizeName(name, (detected as { ext: string }).ext), mime: (detected as { mime: string }).mime, size: bytes, sha256: hash.digest('hex'), storageKey: key, visibility: 'private', entityType: 'lesson', entityId }).returning());
      stored = null;
      await db.insert(auditLogs).values({ action: 'file.uploaded', tenantId: a.tenantId, actorId: a.userId, entity: 'file', entityId: row.id });
      res.status(201).json({ data: view(row) });
    } catch (e) { // never leave a partial / rejected upload behind
      if (target) rmSync(target, { force: true });
      if (stored) await store().remove(stored.tenantId, stored.key).catch(() => undefined);
      next(e);
    }
  });


  authed.post('/tenant/files', express.raw({ type: () => true, limit: MAX_UPLOAD_BYTES }), async (req, res, next) => {
    try {
      const a = req.auth!; const purpose = String(req.query.purpose ?? '');
      if (!(PURPOSES as readonly string[]).includes(purpose)) throw badRequest('Unknown upload purpose');
      const onRecord = typeof req.query.entityType === 'string' && RECORD_PURPOSES.includes(purpose); // a file kept on a record is allowed by that record's own permission (a dentist adds an X-ray to a tooth)
      if (!onRecord && !hasPermission(a.permissions, UPLOAD_PERMISSION[purpose as Purpose])) throw new HttpError(403, 'FORBIDDEN', 'You do not have permission to perform this action');
      if (purpose === 'video') throw badRequest('Videos are uploaded through /tenant/files/video');
      await assertWritable(db, a.tenantId);
      const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      let name = 'file'; try { name = decodeURIComponent(String(req.get('x-file-name') ?? 'file')); } catch { /* keep default */ }
      const v = validateUpload(purpose, buf, name); if (!v.ok) throw new HttpError(v.status, v.code, v.message);
      const entityType = typeof req.query.entityType === 'string' ? req.query.entityType : null; const entityId = typeof req.query.entityId === 'string' ? req.query.entityId : null;
      if ((entityType === null) !== (entityId === null)) throw badRequest('entityType and entityId go together');
      if (entityType && !await entityAllows(db, a.permissions, a.tenantId, entityType, 'attach')) throw new HttpError(403, 'FORBIDDEN', 'You do not have permission to perform this action');
      if (entityId !== null && !await getOne(db.select({ id: records.id }).from(records).where(and(eq(records.id, entityId), eq(records.entityType, entityType!), eq(records.tenantId, a.tenantId))))) throw notFound('Record not found'); // never attach to another tenant's record
      const limitMb = (await getEntitlements(db, a.tenantId)).limits.storageMb;
      if (typeof limitMb === 'number' && await storedBytes(db, a.tenantId) + buf.length > limitMb * 1024 * 1024) throw new HttpError(403, 'PLAN_LIMIT_EXCEEDED', `Storage limit reached (${limitMb} MB). Delete files, upgrade your plan or add storage.`);
      const key = `${randomBytes(16).toString('hex')}.${v.detected.ext}`;
      await store().write(a.tenantId, key, buf);
      let row: typeof files.$inferSelect;
      try { row = await getOne(db.insert(files).values({ tenantId: a.tenantId, ownerUserId: a.userId, purpose, originalName: v.safeName, mime: v.detected.mime, size: buf.length, sha256: createHash('sha256').update(buf).digest('hex'), storageKey: key, visibility: RULES[purpose as Purpose].visibility, entityType, entityId }).returning()); }
      catch (e) { await store().remove(a.tenantId, key).catch(() => undefined); throw e; } // never leave orphan bytes behind
      await db.insert(auditLogs).values({ action: 'file.uploaded', tenantId: a.tenantId, actorId: a.userId, entity: 'file', entityId: row.id });
      res.status(201).json({ data: view(row) });
    } catch (e) { next(e); }
  });

  // reads are checked per file against the record it belongs to (a fleet accountant sees a settlement's files without any customers permission);
  // a login with no dashboard access at all (a driver, a teacher) has no file surface
  const staffOnly = (req: express.Request, _res: express.Response, next: express.NextFunction) => next(req.auth!.permissions.some((p) => p === '*' || p.endsWith('.read') || p.endsWith('.*')) ? undefined : forbidden());
  authed.get('/tenant/files', staffOnly, async (req, res) => {
    const purpose = typeof req.query.purpose === 'string' ? req.query.purpose : null; const entityIds = typeof req.query.entityId === 'string' ? req.query.entityId.split(',').filter(Boolean).slice(0, 50) : []; // one record, or the entries of one history (a tooth)
    const where = and(eq(files.tenantId, req.auth!.tenantId), sql`${files.purpose} not in ('receipt', 'proof')`, purpose ? eq(files.purpose, purpose) : undefined, entityIds.length ? inArray(files.entityId, entityIds) : undefined);
    const rows = await db.select().from(files).where(where).orderBy(desc(files.createdAt)).limit(200);
    const a = req.auth!; const ok = new Map<string, boolean>(); const can = async (t: string | null) => { const k = t ?? ''; if (!ok.has(k)) ok.set(k, await entityAllows(db, a.permissions, a.tenantId, t, 'read')); return ok.get(k)!; };
    res.json({ data: (await filterSeq(rows, async (f) => await can(f.entityType))).map(view), meta: { usedBytes: await storedBytes(db, req.auth!.tenantId) } });
  });

  // Private download: tenant-scoped lookup, so another tenant's id is indistinguishable from a missing one (404).
  authed.get('/tenant/files/:id', staffOnly, async (req, res, next) => {
    try {
      const f = await getOne(db.select().from(files).where(and(eq(files.id, String(req.params.id)), eq(files.tenantId, req.auth!.tenantId)))); if (!f || ['receipt', 'proof'].includes(f.purpose)) throw notFound('File not found'); // payment receipts / delivery proofs are served only by their own routes
      if (!await entityAllows(db, req.auth!.permissions, f.tenantId, f.entityType, 'read')) throw notFound('File not found');
      if (f.purpose === 'medical') await db.insert(auditLogs).values({ action: 'file.read.medical', tenantId: req.auth!.tenantId, actorId: req.auth!.userId, entity: 'file', entityId: f.id });
      await store().serve(res, f, f.mime.startsWith('image/') ? 'inline' : 'attachment', 'private, no-store');
    } catch (e) { next(e); }
  });

  authed.delete('/tenant/files/:id', requirePermission('customers.update'), async (req, res, next) => {
    try {
      const a = req.auth!; const f = await getOne(db.select().from(files).where(and(eq(files.id, String(req.params.id)), eq(files.tenantId, a.tenantId)))); if (!f || ['receipt', 'proof'].includes(f.purpose)) throw notFound('File not found');
      if (['logo', 'site'].includes(f.purpose) && !hasPermission(a.permissions, 'tenant.settings')) throw new HttpError(403, 'FORBIDDEN', 'You do not have permission to perform this action');
      if (!await entityAllows(db, a.permissions, a.tenantId, f.entityType, 'update')) throw new HttpError(403, 'FORBIDDEN', 'You do not have permission to perform this action');
      await assertWritable(db, a.tenantId);
      await db.delete(files).where(eq(files.id, f.id)); await store().remove(f.tenantId, f.storageKey);
      await db.insert(auditLogs).values({ action: 'file.deleted', tenantId: a.tenantId, actorId: a.userId, entity: 'file', entityId: f.id });
      res.json({ data: { ok: true } });
    } catch (e) { next(e); }
  });

  // Public (logos, product images ONLY: visibility is fixed by purpose at upload time and re-checked here). Ids are random UUIDs.
  pub.get('/files/:id', async (req, res, next) => {
    try {
      const f = await getOne(db.select().from(files).where(eq(files.id, String(req.params.id))));
      if (!f || f.visibility !== 'public' || !f.mime.startsWith('image/')) throw notFound('File not found');
      await store().serve(res, f, 'inline', 'public, max-age=3600');
    } catch (e) { next(e); }
  });
  return { authed, pub };
}
