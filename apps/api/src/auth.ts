import { inWriterScope } from '@codela/db';
import type { NextFunction, Request, Response } from 'express';
import { eq } from 'drizzle-orm';
import { sessions, tenants, users, type Db, getOne } from '@codela/db';
import { hasPermission } from '@codela/shared';
import { csrfFor, safeEqual, sha256 } from './security';
import { HttpError, forbidden, unauthorized } from './errors';
import { authenticateApiKey, bearerKey } from './connect/api-keys';
import { activeRole } from './access';

export interface AuthContext {
  userId: string; tenantId: string; sessionToken: string; roleName: string; permissions: string[]; mfaSetupRequired?: boolean;
  /** set when the request came with an API key (Codela Connect) instead of a session; userId is then the key's creator */ apiKeyId?: string;
}
declare module 'express-serve-static-core' { interface Request { auth?: AuthContext } }

export const SESSION_COOKIE = 'sid';
export const CSRF_COOKIE = 'csrf';
const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** P1-4: idle timeouts. The dashboard default is 12 hours (the owner can set 15 minutes to 24 hours); platform staff, 2 hours. */
export const DEFAULT_IDLE_MINUTES = 12 * 60;
export const PLATFORM_IDLE_MS = 2 * 3_600_000;
/** Ends a session that sat idle longer than `idleMs` (the row is removed), otherwise records the activity (at most once a minute). */
export async function touchSession(db: Db, s: { id: string; lastSeenAt: string | null; createdAt: string }, idleMs: number, now = Date.now()) {
  const last = Date.parse(s.lastSeenAt ?? s.createdAt); // sessions from before P1-4 count from their creation
  if (!(now - last <= idleMs)) { await db.delete(sessions).where(eq(sessions.id, s.id)); throw new HttpError(401, 'SESSION_IDLE', 'Your session ended after a period of inactivity. Please sign in again.'); }
  if (now - last > 60_000) await db.update(sessions).set({ lastSeenAt: new Date(now).toISOString() }).where(eq(sessions.id, s.id));
}
// P1-3: what a session may still reach while two-step sign-in is required but not yet on (its profile, the setup and sign-out)
const MFA_SETUP_PATHS = /^\/api\/v1\/auth\/(me|logout|2fa)(\/|$|\?)/;

/** Resolve the session cookie into an AuthContext. Tenant comes ONLY from the server-side session. */
export function authenticate(db: Db, csrfSecret: string) {
  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      const token = req.cookies?.[SESSION_COOKIE] as string | undefined;
      if (!token) {
        // Codela Connect: a tenant API key instead of a session (no cookie, so no CSRF to check); see connect/api-keys.ts
        const key = bearerKey(req.get('authorization'));
        if (key) return void authenticateApiKey(db, key, req.originalUrl).then((a) => { req.auth = a; inWriterScope(a.tenantId, next); }, next);
        throw unauthorized();
      }
      const row = await getOne(db.select({
        id: sessions.id, userId: sessions.userId, tenantId: sessions.tenantId, expiresAt: sessions.expiresAt, lastSeenAt: sessions.lastSeenAt, createdAt: sessions.createdAt,
        userStatus: users.status, tenantStatus: tenants.status, totp: users.totpEnabled, requireMfa: tenants.requireMfa, idleMinutes: tenants.idleMinutes,
      }).from(sessions)
        .innerJoin(users, eq(users.id, sessions.userId))
        .innerJoin(tenants, eq(tenants.id, sessions.tenantId))
        .where(eq(sessions.tokenHash, sha256(token))));
      if (!row || !row.tenantId || row.expiresAt <= new Date().toISOString() || row.userStatus !== 'active' || row.tenantStatus === 'closed') throw unauthorized();
      if (row.tenantStatus === 'suspended') throw new HttpError(403, 'ACCOUNT_SUSPENDED', 'This account is suspended. Contact support.');
      await touchSession(db, row, (row.idleMinutes ?? DEFAULT_IDLE_MINUTES) * 60_000);
      const mfaSetupRequired = row.requireMfa && !row.totp;
      if (mfaSetupRequired && !MFA_SETUP_PATHS.test(req.originalUrl)) throw new HttpError(403, 'MFA_SETUP_REQUIRED', 'Your business requires two-step sign-in. Turn it on to continue.');

      const m = await activeRole(db, row.userId, row.tenantId);
      if (!m) throw unauthorized();

      if (MUTATING.has(req.method)) {
        const header = req.get('x-csrf-token') ?? '';
        const cookie = (req.cookies?.[CSRF_COOKIE] as string | undefined) ?? '';
        const expected = csrfFor(token, csrfSecret);
        if (!header || !safeEqual(header, expected) || !safeEqual(cookie, expected)) throw forbidden('Invalid CSRF token');
      }
      const permissions = m.permissions;
      req.auth = { userId: row.userId, tenantId: row.tenantId, sessionToken: token, roleName: m.roleName, permissions, mfaSetupRequired };
      inWriterScope(row.tenantId, next);
    } catch (e) { next(e); }
  };
}

export function requirePermission(key: string) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.auth) return next(unauthorized());
    if (!hasPermission(req.auth.permissions, key)) return next(forbidden());
    next();
  };
}
