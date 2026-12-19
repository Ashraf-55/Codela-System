import { Router, type Request, type Response, type RequestHandler } from 'express';
import { createHash, createHmac, createPublicKey, randomBytes, verify as verifySig, constants, type JsonWebKey } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { auditLogs, getOne, memberships, platformSettings, tenants, users, withTransaction, type Db } from '@codela/db';
import { HttpError, badRequest, notFound } from './errors';
import { checkSecondFactor } from './login-gate';
import { requirePermission } from './auth';
import { seal, secretsKeyReady, unseal, type Sealed } from './secrets';
import { safeEqual } from './security';
import { isLocked } from './totp';

/**
 * Company sign-in (SSO, OpenID Connect authorization code + PKCE) for a business's staff, NEXT TO the existing e-mail + password login
 * and on top of the same second step: after the company's identity provider (Microsoft Entra, Google Workspace, Keycloak, Okta…)
 * confirms the person, a user who turned on two-step sign-in still enters their authenticator code (checkSecondFactor, the same code
 * path as the password login), the same lock-out applies, and the session is the normal staff session. Only people who already have
 * an active login in that business can sign in (no automatic account creation). The owner sets it up in Settings; the client secret
 * is encrypted with SECRETS_KEY and never sent back.
 */
export interface SsoConfig { enabled: boolean; issuer: string; clientId: string; emailDomains: string[]; secret?: Sealed }
const settingKey = (tenantId: string) => `sso:${tenantId}`;
export const ssoConfigOf = async (db: Db, tenantId: string) => (await getOne(db.select().from(platformSettings).where(eq(platformSettings.key, settingKey(tenantId)))))?.value as SsoConfig | undefined;

const notSetUp = () => notFound('Company sign-in is not set up for this business');
const failed = () => new HttpError(401, 'SSO_FAILED', 'Company sign-in failed. Try again or sign in with your password.');
const noAccount = () => new HttpError(403, 'SSO_NO_ACCOUNT', 'No active login in this business uses this e-mail. Ask the owner to add you to the team.');
const b64url = (b: Buffer) => b.toString('base64url');

// ---------- OpenID Connect discovery, keys and ID token verification ----------
interface Discovery { issuer: string; authorization_endpoint: string; token_endpoint: string; jwks_uri: string; token_endpoint_auth_methods_supported?: string[]; id_token_signing_alg_values_supported?: string[] }
const cache = new Map<string, { at: number; value: unknown }>();
const TTL = 10 * 60_000;
/** https is required, except a localhost issuer outside production (a Keycloak in a test container). */
export function checkIssuerUrl(issuer: string): string {
  let u: URL; try { u = new URL(issuer); } catch { throw badRequest('The issuer must be a URL'); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname) && process.env.NODE_ENV !== 'production';
  if (u.protocol !== 'https:' && !local) throw badRequest('The issuer must use https://');
  return issuer.replace(/\/+$/, '');
}
async function getJson(url: string): Promise<unknown> {
  let r: globalThis.Response; try { r = await fetch(url, { signal: AbortSignal.timeout(10_000), headers: { accept: 'application/json' } }); } catch { throw new HttpError(502, 'SSO_UNREACHABLE', 'The identity provider could not be reached'); }
  if (!r.ok) throw new HttpError(502, 'SSO_UNREACHABLE', 'The identity provider could not be reached');
  return r.json();
}
export async function discover(issuer: string, fresh = false): Promise<Discovery> {
  const k = `d:${issuer}`; const hit = cache.get(k); if (!fresh && hit && Date.now() - hit.at < TTL) return hit.value as Discovery;
  const d = await getJson(`${issuer}/.well-known/openid-configuration`) as Discovery;
  if (!d || d.issuer?.replace(/\/+$/, '') !== issuer || !d.authorization_endpoint || !d.token_endpoint || !d.jwks_uri) throw new HttpError(502, 'SSO_BAD_PROVIDER', 'The identity provider\'s configuration does not match the issuer');
  cache.set(k, { at: Date.now(), value: d }); return d;
}
async function jwks(uri: string, fresh = false): Promise<(JsonWebKey & { kid?: string; use?: string })[]> {
  const k = `j:${uri}`; const hit = cache.get(k); if (!fresh && hit && Date.now() - hit.at < TTL) return hit.value as JsonWebKey[];
  const j = await getJson(uri) as { keys?: JsonWebKey[] }; const keys = Array.isArray(j?.keys) ? j.keys : [];
  cache.set(k, { at: Date.now(), value: keys }); return keys;
}
const ALGS: Record<string, { hash: string; kty: string; opts?: object }> = {
  RS256: { hash: 'sha256', kty: 'RSA' }, RS384: { hash: 'sha384', kty: 'RSA' }, RS512: { hash: 'sha512', kty: 'RSA' },
  PS256: { hash: 'sha256', kty: 'RSA', opts: { padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 } },
  ES256: { hash: 'sha256', kty: 'EC', opts: { dsaEncoding: 'ieee-p1363' } }, ES384: { hash: 'sha384', kty: 'EC', opts: { dsaEncoding: 'ieee-p1363' } },
};
export interface IdClaims { iss: string; aud: string | string[]; azp?: string; exp: number; iat?: number; nonce?: string; sub: string; email?: string; email_verified?: boolean | string; name?: string }
/** Verifies an ID token: an asymmetric signature by a key of the provider (never "none" or a shared secret), issuer, audience, expiry and nonce. */
export async function verifyIdToken(token: string, o: { issuer: string; clientId: string; jwksUri: string; nonce: string; now?: number }): Promise<IdClaims> {
  const parts = token.split('.'); if (parts.length !== 3) throw failed();
  let header: { alg?: string; kid?: string }; let claims: IdClaims;
  try { header = JSON.parse(Buffer.from(parts[0], 'base64url').toString()); claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString()); } catch { throw failed(); }
  const alg = ALGS[header.alg ?? '']; if (!alg) throw failed();
  const pick = (keys: (JsonWebKey & { kid?: string; use?: string })[]) => keys.filter((k) => k.kty === alg.kty && (k.use ?? 'sig') === 'sig' && (!header.kid || k.kid === header.kid));
  let candidates = pick(await jwks(o.jwksUri)); if (!candidates.length) candidates = pick(await jwks(o.jwksUri, true)); // the provider rotated its keys
  const data = Buffer.from(`${parts[0]}.${parts[1]}`); const sig = Buffer.from(parts[2], 'base64url');
  const ok = candidates.some((k) => { try { return verifySig(alg.hash, data, { key: createPublicKey({ key: k, format: 'jwk' }), ...(alg.opts ?? {}) } as never, sig); } catch { return false; } });
  if (!ok) throw failed();
  const now = Math.floor((o.now ?? Date.now()) / 1000); const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (claims.iss?.replace(/\/+$/, '') !== o.issuer || !aud.includes(o.clientId) || (aud.length > 1 && claims.azp !== o.clientId)) throw failed();
  if (typeof claims.exp !== 'number' || claims.exp < now - 60 || (typeof claims.iat === 'number' && claims.iat > now + 300)) throw failed();
  if (!claims.nonce || !safeEqual(claims.nonce, o.nonce) || !claims.sub) throw failed();
  return claims;
}

// ---------- the short-lived sign-in cookie (signed; holds the PKCE verifier, state and nonce, then the pending second step) ----------
const COOKIE = 'codela_sso';
type Pending = { k: 'start'; t: string; s: string; n: string; v: string; r: string; e: number } | { k: 'otp'; t: string; u: string; e: number };
const sign = (secret: string, body: string) => createHmac('sha256', `sso:${secret}`).update(body).digest('base64url');
function readCookie(req: Request, secret: string): Pending | null {
  const raw = String((req.cookies as Record<string, string> | undefined)?.[COOKIE] ?? ''); const [body, mac] = raw.split('.');
  if (!body || !mac || !safeEqual(mac, sign(secret, body))) return null;
  try { const p = JSON.parse(Buffer.from(body, 'base64url').toString()) as Pending; return p.e > Date.now() ? p : null; } catch { return null; }
}
function writeCookie(res: Response, secret: string, secure: boolean, p: Pending) {
  const body = b64url(Buffer.from(JSON.stringify(p))); res.cookie(COOKIE, `${body}.${sign(secret, body)}`, { httpOnly: true, sameSite: 'lax', secure, path: '/api/v1/auth/sso', expires: new Date(p.e) });
}
const clearCookie = (res: Response, secure: boolean) => res.clearCookie(COOKIE, { httpOnly: true, sameSite: 'lax', secure, path: '/api/v1/auth/sso' });

export interface SsoDeps { csrfSecret: string; secure: boolean; publicUrl?: string; limiter: RequestHandler; startSession: (res: Response, userId: string, tenantId: string) => string | Promise<string> }

/** Public sign-in routes (mounted before the session check). */
export function ssoPublicRouter(db: Db, d: SsoDeps) {
  const r = Router();
  const tenantBySlug = (slug: string) => getOne(db.select({ id: tenants.id, status: tenants.status }).from(tenants).where(eq(tenants.slug, slug.toLowerCase())));
  const audit = (action: string, tenantId: string, actorId: string | null, meta: Record<string, unknown> = {}) => db.insert(auditLogs).values({ action, tenantId, actorId, entity: 'user', entityId: actorId, meta });
  const usable = async (tenantId: string) => { const c = await ssoConfigOf(db, tenantId); const secret = c?.secret ? unseal(c.secret) : null; if (!c?.enabled || !secret) return null; return { ...c, clientSecret: secret }; };

  /** Is company sign-in available for this business address? (The login page shows the button only then.) */
  r.get('/auth/sso/status', d.limiter, async (req, res, next) => { try { const t = await tenantBySlug(String(req.query.tenant ?? '')); res.json({ data: { enabled: !!(t && await usable(t.id)) } }); } catch (e) { next(e); } });

  r.post('/auth/sso/start', d.limiter, async (req, res, next) => {
    try {
      const b = z.object({ tenant: z.string().trim().min(1).max(64) }).parse(req.body);
      const t = await tenantBySlug(b.tenant); const c = t ? await usable(t.id) : null; if (!t || !c) throw notSetUp();
      const disc = await discover(c.issuer);
      const base = (d.publicUrl ?? `${d.secure ? 'https' : req.protocol}://${req.get('x-forwarded-host') ?? req.get('host')}`).replace(/\/+$/, '');
      const p: Pending = { k: 'start', t: t.id, s: b64url(randomBytes(24)), n: b64url(randomBytes(24)), v: b64url(randomBytes(48)), r: `${base}/login/sso`, e: Date.now() + 10 * 60_000 };
      writeCookie(res, d.csrfSecret, d.secure, p);
      const url = new URL(disc.authorization_endpoint);
      for (const [k, v] of Object.entries({ response_type: 'code', client_id: c.clientId, redirect_uri: p.r, scope: 'openid email profile', state: p.s, nonce: p.n, code_challenge: b64url(createHash('sha256').update(p.v).digest()), code_challenge_method: 'S256' })) url.searchParams.set(k, v);
      res.json({ data: { url: url.toString() } });
    } catch (e) { next(e); }
  });

  /** The provider sent the browser back to /login/sso, which posts the code here. */
  r.post('/auth/sso/callback', d.limiter, async (req, res, next) => {
    try {
      const b = z.object({ state: z.string().min(1).max(200), code: z.string().min(1).max(4096).optional(), error: z.string().max(200).optional() }).parse(req.body);
      const p = readCookie(req, d.csrfSecret); clearCookie(res, d.secure);
      if (!p || p.k !== 'start' || !safeEqual(p.s, b.state)) throw failed();
      if (b.error || !b.code) { await audit('auth.sso.failed', p.t, null, { reason: b.error ?? 'no code' }); throw failed(); }
      const c = await usable(p.t); if (!c) throw notSetUp();
      const disc = await discover(c.issuer);
      const basic = !disc.token_endpoint_auth_methods_supported || disc.token_endpoint_auth_methods_supported.includes('client_secret_basic');
      const form = new URLSearchParams({ grant_type: 'authorization_code', code: b.code, redirect_uri: p.r, code_verifier: p.v, client_id: c.clientId, ...(basic ? {} : { client_secret: c.clientSecret }) });
      let tok: globalThis.Response;
      try { tok = await fetch(disc.token_endpoint, { method: 'POST', signal: AbortSignal.timeout(10_000), headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', ...(basic ? { authorization: `Basic ${Buffer.from(`${encodeURIComponent(c.clientId)}:${encodeURIComponent(c.clientSecret)}`).toString('base64')}` } : {}) }, body: form }); }
      catch { throw new HttpError(502, 'SSO_UNREACHABLE', 'The identity provider could not be reached'); }
      const tj = await tok.json().catch(() => ({})) as { id_token?: string; error?: string };
      if (!tok.ok || !tj.id_token) { await audit('auth.sso.failed', p.t, null, { reason: `token endpoint: ${String(tj.error ?? tok.status)}` }); throw failed(); }
      let claims: IdClaims;
      try { claims = await verifyIdToken(tj.id_token, { issuer: c.issuer, clientId: c.clientId, jwksUri: disc.jwks_uri, nonce: p.n }); }
      catch (e) { await audit('auth.sso.failed', p.t, null, { reason: 'id token rejected' }); throw e; }
      const email = String(claims.email ?? '').trim().toLowerCase();
      if (!email || !(claims.email_verified === true || claims.email_verified === 'true')) { await audit('auth.sso.failed', p.t, null, { reason: 'e-mail missing or not verified by the provider' }); throw new HttpError(403, 'SSO_EMAIL_UNVERIFIED', 'Your company account has no verified e-mail address.'); }
      if (c.emailDomains.length && !c.emailDomains.includes(email.split('@')[1] ?? '')) { await audit('auth.sso.failed', p.t, null, { reason: 'e-mail domain not allowed' }); throw noAccount(); }
      const user = await getOne(db.select().from(users).where(eq(users.email, email)));
      const member = user && await getOne(db.select({ id: memberships.id }).from(memberships).where(and(eq(memberships.userId, user.id), eq(memberships.tenantId, p.t), eq(memberships.status, 'active'))));
      if (!user || !member || user.status !== 'active' || user.isPlatformStaff) { await audit('auth.sso.failed', p.t, null, { reason: 'no active login for this e-mail' }); throw noAccount(); }
      const t = await getOne(db.select({ status: tenants.status }).from(tenants).where(eq(tenants.id, p.t)));
      if (t?.status === 'suspended') throw new HttpError(403, 'ACCOUNT_SUSPENDED', 'This account is suspended. Contact support.');
      if (isLocked(user.lockedUntil)) throw new HttpError(429, 'ACCOUNT_LOCKED', 'Too many failed attempts. The account is locked for 15 minutes.');
      if (user.totpEnabled && user.totpSecret) { writeCookie(res, d.csrfSecret, d.secure, { k: 'otp', t: p.t, u: user.id, e: Date.now() + 5 * 60_000 }); return res.json({ data: { status: 'otp' } }); }
      await checkSecondFactor(db, user); // nothing to ask: resets the failure counter like a password sign-in does
      const csrfToken = await d.startSession(res, user.id, p.t); await audit('auth.login', p.t, user.id, { method: 'sso' });
      res.json({ data: { status: 'ok', csrfToken } });
    } catch (e) { next(e); }
  });

  /** The second step after the provider: the authenticator code, exactly as at the password sign-in. */
  r.post('/auth/sso/complete', d.limiter, async (req, res, next) => {
    try {
      const b = z.object({ otp: z.string().trim().min(6).max(10) }).parse(req.body);
      const p = readCookie(req, d.csrfSecret); if (!p || p.k !== 'otp') throw failed();
      const user = await getOne(db.select().from(users).where(eq(users.id, p.u))); if (!user || user.status !== 'active') throw failed();
      try { await checkSecondFactor(db, user, b.otp); } catch (e) { if ((e as HttpError).code === 'ACCOUNT_LOCKED') clearCookie(res, d.secure); throw e; }
      clearCookie(res, d.secure);
      const csrfToken = await d.startSession(res, user.id, p.t); await audit('auth.login', p.t, user.id, { method: 'sso' });
      res.json({ data: { status: 'ok', csrfToken } });
    } catch (e) { next(e); }
  });
  return r;
}

const configBody = z.object({
  enabled: z.boolean(), issuer: z.string().trim().min(8).max(300), clientId: z.string().trim().min(1).max(300),
  clientSecret: z.string().trim().min(1).max(500).optional(), // omitted = keep the stored one
  emailDomains: z.array(z.string().trim().toLowerCase().regex(/^[a-z0-9.-]+\.[a-z]{2,}$/)).max(20).default([]),
});

/** Owner settings (authenticated, tenant.settings): read (never the secret), save, and check the provider. */
export function ssoTenantRouter(db: Db) {
  const r = Router();
  const view = (c: SsoConfig | undefined) => ({ enabled: !!c?.enabled, issuer: c?.issuer ?? '', clientId: c?.clientId ?? '', emailDomains: c?.emailDomains ?? [], hasSecret: !!c?.secret, secretsKey: !!secretsKeyReady() });
  r.get('/tenant/sso', requirePermission('tenant.settings'), async (req, res, next) => { try { res.json({ data: view(await ssoConfigOf(db, req.auth!.tenantId)) }); } catch (e) { next(e); } });
  r.put('/tenant/sso', requirePermission('tenant.settings'), async (req, res, next) => {
    try {
      const b = configBody.parse(req.body); const a = req.auth!; const old = await ssoConfigOf(db, a.tenantId);
      if (!secretsKeyReady()) throw new HttpError(501, 'NOT_CONFIGURED', 'The server has no SECRETS_KEY, so the secret cannot be stored safely');
      const issuer = checkIssuerUrl(b.issuer);
      if (!b.clientSecret && !old?.secret) throw badRequest('Enter the client secret from your identity provider');
      if (b.enabled) await discover(issuer, true); // never switch it on for a provider that does not answer
      const value: SsoConfig = { enabled: b.enabled, issuer, clientId: b.clientId, emailDomains: b.emailDomains, secret: b.clientSecret ? seal(b.clientSecret) : old!.secret };
      await withTransaction(db, async (x) => {
        await x.insert(platformSettings).values({ key: settingKey(a.tenantId), value: value as unknown as Record<string, unknown> }).onConflictDoUpdate({ target: platformSettings.key, set: { value: value as unknown as Record<string, unknown> } });
        await x.insert(auditLogs).values({ action: 'tenant.sso_saved', tenantId: a.tenantId, actorId: a.userId, entity: 'tenant', entityId: a.tenantId, meta: { enabled: b.enabled, issuer, secretChanged: !!b.clientSecret } }); });
      res.json({ data: view(value) });
    } catch (e) { next(e); }
  });
  r.post('/tenant/sso/check', requirePermission('tenant.settings'), async (req, res, next) => {
    try { const c = await ssoConfigOf(db, req.auth!.tenantId); if (!c) throw notSetUp(); res.json({ data: await liveCheckIssuer(c.issuer) }); } catch (e) { next(e); }
  });
  return r;
}

/** Discovery + signing keys of a real provider (Settings "Check", and `npm run sso:live-check -- <business address>`). */
export async function liveCheckIssuer(issuer: string): Promise<{ ok: boolean; issuer: string; keys: number; message: string }> {
  try { const d = await discover(issuer, true); const k = (await jwks(d.jwks_uri, true)).filter((x) => (x.use ?? 'sig') === 'sig'); return { ok: k.length > 0, issuer, keys: k.length, message: k.length ? 'The identity provider answers and publishes its signing keys.' : 'The identity provider publishes no signing keys.' }; }
  catch (e) { return { ok: false, issuer, keys: 0, message: (e as Error).message }; }
}

// ---------- CLI: npm run sso:live-check -- <business address> | --issuer <url> ----------
// Checks the REAL provider a business configured (discovery + signing keys). Exit 2 = not configured, 1 = provider not usable, 0 = OK.
async function cli(args: string[]) {
  const { databaseFile, loadEnv } = await import('./env'); const { createDb } = await import('@codela/db'); loadEnv();
  const at = args.indexOf('--issuer'); let issuer = at >= 0 ? args[at + 1] ?? '' : '';
  if (!issuer) {
    const slug = args.find((a) => !a.startsWith('--')); if (!slug) { console.log('[sso:live-check] Not configured: give a business address (npm run sso:live-check -- <address>) or --issuer <url>.'); process.exit(2); }
    const db = createDb(databaseFile()); const t = await getOne(db.select({ id: tenants.id }).from(tenants).where(eq(tenants.slug, slug))); const c = t ? await ssoConfigOf(db, t.id) : undefined;
    if (!c) { console.log(`[sso:live-check] Not configured: business "${slug}" has no company sign-in settings (Settings > Company sign-in).`); process.exit(2); }
    issuer = c.issuer; if (!c.enabled) console.log('[sso:live-check] Note: company sign-in is saved but switched off for this business.');
    if (!secretsKeyReady() || !(c.secret && unseal(c.secret))) console.log('[sso:live-check] WARNING: the client secret cannot be read with this server\'s SECRETS_KEY; sign-in will not work until it is saved again.');
  }
  const r = await liveCheckIssuer(checkIssuerUrl(issuer)); console.log(`[sso:live-check] ${r.ok ? 'OK' : 'FAILED'}: ${r.issuer}: ${r.message}`); process.exit(r.ok ? 0 : 1);
}
if (process.argv[1] && /sso\.(ts|js)$/.test(process.argv[1])) cli(process.argv.slice(2)).catch((e) => { console.error('[sso:live-check] failed:', (e as Error).message); process.exit(1); });
