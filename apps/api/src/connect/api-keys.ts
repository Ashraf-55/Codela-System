import { randomBytes } from 'node:crypto';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { apiKeys, tenants, users, type Db } from '@codela/db';
import { hasPermission } from '@codela/shared';
import { activeRole } from '../access';
import { HttpError, unauthorized } from '../errors';
import { sha256 } from '../security';

/*
 * Tenant API keys (Codela Connect). A key is `cdl_` + 43 random characters, shown once; only its SHA-256 and the first 12
 * characters (to recognise it in the list) are stored. A request with `Authorization: Bearer cdl_...` acts as the key's creator,
 * with the key's scopes cut down to what the creator may do right now: a key can never do more than its scopes, nor more than
 * its creator (if the creator loses a permission or leaves, the key loses it too). Keys reach the business API only
 * (/api/v1/tenant/..., /api/v1/search) and never the platform admin, sign-in, or key and webhook management.
 */
export const KEY_PREFIX = 'cdl_';
export const MAX_ACTIVE_KEYS = 20;
const KEY_SHAPE = /^cdl_[A-Za-z0-9_-]{43}$/;
export function newApiKey() { const key = KEY_PREFIX + randomBytes(32).toString('base64url'); return { key, prefix: key.slice(0, 12), hash: sha256(key) }; }
/** The key in an `Authorization: Bearer cdl_...` header, if that is what the header carries. */
export function bearerKey(header: string | undefined): string | null {
  const m = /^Bearer\s+(\S+)$/i.exec(header ?? ''); return m && m[1]!.startsWith(KEY_PREFIX) ? m[1]! : null;
}
/** Paths a key may call: the business API, minus the places where a person must act themselves. */
export function keyMayCall(originalUrl: string): boolean {
  const p = originalUrl.split('?')[0]!.replace(/\/{2,}/g, '/'); // Express matches routes case-insensitively and tolerates repeated slashes: so does this check
  if (!/^\/api\/v1\/(tenant\/|search(\/|$))/i.test(p)) return false;
  return !/^\/api\/v1\/tenant\/(developers|notifications)(\/|$)/i.test(p);
}
export const effectiveScopes = (scopes: readonly string[], creatorPermissions: readonly string[]) => scopes.filter((s) => hasPermission(creatorPermissions, s));

/** Resolves a key into the same AuthContext a session gives (async: the data layer is moving to async, see T1). */
export type KeyAuth = { userId: string; tenantId: string; sessionToken: ''; roleName: string; permissions: string[]; apiKeyId: string };
export async function authenticateApiKey(db: Db, key: string, originalUrl: string, now = new Date()): Promise<KeyAuth> {
  if (!keyMayCall(originalUrl)) throw new HttpError(403, 'API_KEY_NOT_ALLOWED', 'API keys cannot be used for this request');
  if (!KEY_SHAPE.test(key)) throw unauthorized();
  const row = db.select({ k: apiKeys, tenantStatus: tenants.status, userStatus: users.status }).from(apiKeys)
    .innerJoin(tenants, eq(tenants.id, apiKeys.tenantId)).innerJoin(users, eq(users.id, apiKeys.createdBy))
    .where(eq(apiKeys.keyHash, sha256(key))).get();
  if (!row) throw unauthorized();
  const k = row.k; const iso = now.toISOString();
  if (k.revokedAt || (k.expiresAt && k.expiresAt <= iso)) throw new HttpError(401, 'API_KEY_INACTIVE', 'This API key was revoked or has expired');
  if (row.tenantStatus === 'closed' || row.userStatus !== 'active') throw unauthorized();
  if (row.tenantStatus === 'suspended') throw new HttpError(403, 'ACCOUNT_SUSPENDED', 'This account is suspended. Contact support.');
  const role = activeRole(db, k.createdBy, k.tenantId); if (!role) throw unauthorized();
  if (!k.lastUsedAt || now.getTime() - Date.parse(k.lastUsedAt) > 60_000) db.update(apiKeys).set({ lastUsedAt: iso }).where(eq(apiKeys.id, k.id)).run(); // at most once a minute
  return { userId: k.createdBy, tenantId: k.tenantId, sessionToken: '', roleName: role.roleName, permissions: effectiveScopes(k.scopes, role.permissions), apiKeyId: k.id };
}

// ---- data functions for the management routes ----
export type KeyView = { id: string; name: string; prefix: string; scopes: string[]; expiresAt: string | null; revokedAt: string | null; lastUsedAt: string | null; createdAt: string; createdBy: string; createdByName: string | null; status: 'active' | 'revoked' | 'expired' };
export async function listApiKeys(db: Db, tenantId: string, now = new Date()): Promise<KeyView[]> {
  return db.select({ k: apiKeys, name: users.name }).from(apiKeys).leftJoin(users, eq(users.id, apiKeys.createdBy)).where(eq(apiKeys.tenantId, tenantId)).orderBy(desc(apiKeys.createdAt)).limit(200).all()
    .map(({ k, name }) => ({ id: k.id, name: k.name, prefix: k.prefix, scopes: k.scopes, expiresAt: k.expiresAt, revokedAt: k.revokedAt, lastUsedAt: k.lastUsedAt, createdAt: k.createdAt, createdBy: k.createdBy, createdByName: name,
      status: k.revokedAt ? 'revoked' : k.expiresAt && k.expiresAt <= now.toISOString() ? 'expired' : 'active' }));
}
export async function countActiveKeys(db: Db, tenantId: string, now = new Date()) {
  return (await listApiKeys(db, tenantId, now)).filter((k) => k.status === 'active').length;
}
export async function insertApiKey(db: Db, v: { tenantId: string; createdBy: string; name: string; scopes: string[]; expiresAt: string | null }) {
  const made = newApiKey();
  const row = db.insert(apiKeys).values({ ...v, prefix: made.prefix, keyHash: made.hash }).returning().get();
  return { row, key: made.key };
}
export async function revokeApiKey(db: Db, tenantId: string, id: string, now = new Date()) {
  return db.update(apiKeys).set({ revokedAt: now.toISOString() }).where(and(eq(apiKeys.id, id), eq(apiKeys.tenantId, tenantId), isNull(apiKeys.revokedAt))).returning().get();
}
