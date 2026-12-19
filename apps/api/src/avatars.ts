import express, { Router } from 'express';
import { createHash, randomBytes } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { files, users, type Db, getOne } from '@codela/db';
import { HttpError, notFound } from './errors';
import { assertWritable, getEntitlements } from './entitlements';
import { MAX_UPLOAD_BYTES, validateUpload } from './file-validation';
import { sendStored, storageFor, storedBytes } from './uploads';

type FileRow = typeof files.$inferSelect;

/**
 * Validates (magic bytes, size, image only), stores and returns a private avatar file. `ownerId` is the user id (staff) or the portal account id (customers).
 * The previous avatar is removed only after the new one is safely stored, and only if it belongs to the same tenant and owner.
 */
export async function saveAvatar(db: Db, uploadDir: string, o: { tenantId: string; ownerId: string; previousFileId: string | null; body: unknown; fileName: string | undefined }): Promise<FileRow> {
  const buf = Buffer.isBuffer(o.body) ? o.body : Buffer.alloc(0);
  let name = 'avatar'; try { name = decodeURIComponent(o.fileName ?? 'avatar'); } catch { /* keep default */ }
  const v = validateUpload('avatar', buf, name); if (!v.ok) throw new HttpError(v.status, v.code, v.message);
  const limitMb = (await getEntitlements(db, o.tenantId)).limits.storageMb;
  if (typeof limitMb === 'number' && await storedBytes(db, o.tenantId) + buf.length > limitMb * 1024 * 1024) throw new HttpError(403, 'PLAN_LIMIT_EXCEEDED', `Storage limit reached (${limitMb} MB).`);
  const key = `${randomBytes(16).toString('hex')}.${v.detected.ext}`;
  await storageFor(uploadDir).write(o.tenantId, key, buf);
  let row: FileRow;
  try { row = await getOne(db.insert(files).values({ tenantId: o.tenantId, ownerUserId: o.ownerId, purpose: 'avatar', originalName: v.safeName, mime: v.detected.mime, size: buf.length, sha256: createHash('sha256').update(buf).digest('hex'), storageKey: key, visibility: 'private' }).returning()); }
  catch (e) { await storageFor(uploadDir).remove(o.tenantId, key).catch(() => undefined); throw e; } // never leave orphan bytes behind
  if (o.previousFileId) await removeAvatar(db, uploadDir, o.tenantId, o.ownerId, o.previousFileId);
  return row;
}

export async function removeAvatar(db: Db, uploadDir: string, tenantId: string, ownerId: string, fileId: string | null): Promise<void> {
  if (!fileId) return;
  const f = await getOne(db.select().from(files).where(and(eq(files.id, fileId), eq(files.tenantId, tenantId), eq(files.ownerUserId, ownerId), eq(files.purpose, 'avatar')))); if (!f) return;
  await db.delete(files).where(eq(files.id, f.id)); await storageFor(uploadDir).remove(f.tenantId, f.storageKey);
}

export async function avatarFile(db: Db, tenantId: string, ownerId: string, fileId: string | null): Promise<FileRow> {
  const f = fileId ? await getOne(db.select().from(files).where(and(eq(files.id, fileId), eq(files.tenantId, tenantId), eq(files.ownerUserId, ownerId), eq(files.purpose, 'avatar')))) : undefined;
  if (!f) throw notFound('No profile picture');
  return f;
}

/** Staff / owner profile picture. Mounted on the authenticated router: GET/PUT/DELETE /auth/me/avatar (own picture only). */
export function staffAvatarRouter(db: Db, uploadDir: string) {
  const r = Router(); const raw = express.raw({ type: () => true, limit: MAX_UPLOAD_BYTES });
  const me = async (userId: string) => (await getOne(db.select({ id: users.id, avatarFileId: users.avatarFileId }).from(users).where(eq(users.id, userId))))!;
  r.get('/auth/me/avatar', async (req, res, next) => {
    try { const a = req.auth!; const f = await avatarFile(db, a.tenantId, a.userId, (await me(a.userId)).avatarFileId); await sendStored(res, uploadDir, f, 'inline', 'private, no-store'); } catch (e) { next(e); }
  });
  r.put('/auth/me/avatar', raw, async (req, res, next) => {
    try {
      const a = req.auth!; await assertWritable(db, a.tenantId);
      const f = await saveAvatar(db, uploadDir, { tenantId: a.tenantId, ownerId: a.userId, previousFileId: (await me(a.userId)).avatarFileId, body: req.body, fileName: req.get('x-file-name') });
      await db.update(users).set({ avatarFileId: f.id }).where(eq(users.id, a.userId));
      res.json({ data: { url: '/api/v1/auth/me/avatar', version: f.id } });
    } catch (e) { next(e); }
  });
  r.delete('/auth/me/avatar', async (req, res, next) => {
    try { const a = req.auth!; await removeAvatar(db, uploadDir, a.tenantId, a.userId, (await me(a.userId)).avatarFileId); await db.update(users).set({ avatarFileId: null }).where(eq(users.id, a.userId)); res.json({ data: { ok: true } }); } catch (e) { next(e); }
  });
  return r;
}
