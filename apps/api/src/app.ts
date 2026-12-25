import { pgOf } from '@codela/db';
import { isUniqueViolation } from '@codela/db';
import './async-routes'; // async handlers: a rejected promise reaches the error handler (Express 5 behaviour)
import express, { type NextFunction, type Request, type Response } from 'express';
import { logLine, requestLog, type LogSink } from './request-log';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import { limiterStore, rateLimitStoreKind, type RateLimitStoreKind } from './rate-limit-store';
import { and, desc, eq, sql, inArray } from 'drizzle-orm';
import { ZodError } from 'zod';
import { addOns, addonEvents, auditLogs, leads, memberships, notifications, plans, products, rolePermissions, roles, scoped, sessions, subscriptionEvents as subscriptionEventsTable, subscriptions, tenantAddOns, tenants, users, type Db, runQuery, rawGet, withTransaction, getOne } from '@codela/db';
import { applyEvent, startTrial, SUPPORTED_CURRENCIES, SUPPORTED_LOCALES, SYSTEM_ROLES } from '@codela/shared';
import { HttpError, badRequest, conflict, notFound } from './errors';
import { translateMessage } from './messages-ar';
import { dbHealth, pgHealth } from './perf';
import { CSRF_COOKIE, DEFAULT_IDLE_MINUTES, SESSION_COOKIE, authenticate, requirePermission } from './auth';
import { csrfFor, hashPassword, newToken, sha256 } from './security';
import * as S from './schemas';
import { assertWithinLimit, assertWritable, effectiveLimits, getEntitlements, saveSub, usage } from './entitlements';
import { indexEntity, removeFromIndex, search } from './search';
import { z } from 'zod';
import { defaultResolveTxt, siteRouters, type ResolveTxt } from './site';
import { platformRouter } from './platform-admin';
import { dispatchQueued, outboxRouter, type Providers } from './outbox';
import { requireFeature } from './feature-flags';
import { developersRouter } from './connect/routes';
import { applyPaymentResult, billingRouters, resolveGateways, startCheckout, type ProviderChoice } from './billing';
import { getProduct } from './products/registry';
import { productPublicRouter, productTenantRouter } from './products/routes';
import { medicalRouter } from './medical';
import { realestateRouter } from './realestate';
import { bookingRouter } from './booking-routes';
import { restaurantRouter } from './restaurant-routes';
import { etaRouter } from './eta-routes';
import { parseTrustProxy, type TrustProxySetting } from './trust-proxy';
import { providersFromEnv } from './providers/notify';
import { ssoPublicRouter, ssoTenantRouter } from './sso';
import { filesRouters, storageFromEnv, useStorage, type FileStorage } from './uploads';
import { manualPaymentTenantRouter } from './manual-payments';
import { portalRouter } from './portal';
import { customerPaymentPublicRouter, customerPaymentTenantRouter } from './customer-payments';
import { fleetDriverRoutes } from './fleet-driver';
import { buildRoutes } from './build-routes';
import { ensureProductRole, syncRolePermissions } from './role-sync';
import { rolesRouter } from './roles';
import { automationRouter } from './automation/routes';
import { customFieldsRouter } from './products/custom-fields';
import { reportBuilderRouter } from './products/report-builder';
import { reportScheduleRouter } from './products/report-schedule';
import { productOf } from './products/routes';
import { activeAnnouncements } from './platform-extra';
import { grantAddOn } from './addon-lifecycle';
import { accountRecoveryRouter, sendVerification } from './account-recovery';
import { staffAvatarRouter } from './avatars';
import { monitor } from './monitoring';
import { deliveryWebhooks } from './delivery-webhooks';
import { gateUserLogin, twoFactorRouter } from './login-gate';
import { REPO_ROOT } from './env';
import path from 'node:path';
import { aiRouter } from './ai/routes';
import { makeDispatch } from './ai/dispatch';
import { providerFromEnv, type AiProvider } from './ai/provider';
import { filterSeq } from './async-seq';

/** Where the legacy /tenant/customers API's deprecation and its replacement are documented (audit L-1). */
const LEGACY_CUSTOMERS_DOCS = 'https://github.com/Ashraf-55/Codela-System/blob/main/docs/API_DOCUMENTATION.md#legacy-customers-api';

export interface AppOptions { globalRateLimitMax?: number; providers?: Providers; paymentProvider?: ProviderChoice; webhookSecrets?: Record<string, string>; trustProxy?: TrustProxySetting; uploadDir?: string; /** tests: an S3 storage against a fake server */ uploadStorage?: FileStorage; portalEmailVerification?: boolean; publicFormRateLimitMax?: number; rootDomain?: string; resolveTxt?: ResolveTxt; sandboxBilling?: boolean; db: Db; secureCookies?: boolean; csrfSecret?: string; authRateLimitMax?: number; sessionDays?: number ; staffEmailVerification?: boolean; publicUrl?: string;
  /** P1-5: where the JSON request log goes (default stdout; off under unit tests unless given). */ log?: LogSink | false;
  /** Codela AI (TD-4): the language-model provider; default = Claude when ANTHROPIC_API_KEY is set, else none (the assistant says it is not configured). Tests pass a FakeProvider. */ aiProvider?: AiProvider | null;
  /** Phase 5: where the rate limiters count: 'memory' (one instance, the default) or 'database' (shared by every instance); default RATE_LIMIT_STORE. */ rateLimitStore?: RateLimitStoreKind;
  /** P1-3: platform staff must turn on two-step sign-in (default on; PLATFORM_MFA_REQUIRED=0 turns it off, local development only). */ platformMfaRequired?: boolean }


export function createApp(opts: AppOptions) {
  const { db } = opts;
  const secure = opts.secureCookies ?? process.env.NODE_ENV === 'production';
  const csrfSecret = opts.csrfSecret ?? process.env.CSRF_SECRET ?? 'dev-only-csrf-secret-change-me';
  if (secure && csrfSecret.startsWith('dev-only')) throw new Error('CSRF_SECRET must be set in production');
  const sessionMs = (opts.sessionDays ?? 7) * 86_400_000;
  const providers: Providers = opts.providers ?? providersFromEnv(); // real adapters exist only when their credentials are set

  // Staff / owner account e-mails (verification, password reset). Links point at PUBLIC_WEB_URL when set, else at the host the request came through.
  const publicUrl = opts.publicUrl ?? (process.env.PUBLIC_WEB_URL || undefined);
  const staffVerify = opts.staffEmailVerification ?? (process.env.STAFF_EMAIL_VERIFICATION ? process.env.STAFF_EMAIL_VERIFICATION === '1' : secure);
  const requireStaffVerified = process.env.STAFF_REQUIRE_EMAIL_VERIFICATION === '1';
  const afterEnqueue = async (tenantId: string) => dispatchQueued(db, providers, tenantId);

  const app = express();
  // Startup work on the database: existing tenants receive the permissions of modules / job roles added after they registered (additive only).
  // Database access is async, so it runs as a promise: every request waits for it, and server.ts listens only once it has succeeded.
  const ready: Promise<void> = Promise.resolve().then(async () => await syncRolePermissions(db));
  app.locals.ready = ready;
  app.use((_req, _res, next) => { ready.then(() => next(), next); });
  app.disable('x-powered-by');
  // Never `true`: see trust-proxy.ts. Default = loopback only; production sets a hop count / proxy CIDRs.
  app.set('trust proxy', opts.trustProxy ?? parseTrustProxy(process.env.TRUST_PROXY));
  app.use(requestLog(opts.log ?? (process.env.NODE_ENV === 'test' ? false : undefined))); // P1-5: one JSON line per request with its request id
  app.use(helmet());
  const gateways = resolveGateways(opts.paymentProvider, opts.webhookSecrets); const billing = billingRouters(db, gateways);
  app.use('/api/v1/webhooks', deliveryWebhooks(db)); // before the payment-gateway catch-all (`/:gateway`)
  app.use('/api/v1/webhooks', billing.webhook);
  const rlKind = opts.rateLimitStore ?? rateLimitStoreKind(); const rlStore = (name: string) => limiterStore(db, name, rlKind); // one counter for all instances when shared
  app.use('/api/v1', rateLimit({ windowMs: 60_000, limit: opts.globalRateLimitMax ?? 600, store: rlStore('global'), standardHeaders: true, legacyHeaders: false, message: { error: { code: 'RATE_LIMITED', message: 'Too many requests, slow down', messageAr: translateMessage('Too many requests, slow down') } } }));
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());

  const authLimiter = rateLimit({ windowMs: 15 * 60_000, limit: opts.authRateLimitMax ?? 30, store: rlStore('auth'), standardHeaders: true, legacyHeaders: false,
    message: { error: { code: 'RATE_LIMITED', message: 'Too many attempts, try again later', messageAr: translateMessage('Too many attempts, try again later') } } });

  async function startSession(res: Response, userId: string, tenantId: string) {
    const token = newToken();
    const expires = new Date(Date.now() + sessionMs);
    await db.insert(sessions).values({ tokenHash: sha256(token), userId, tenantId, scope: 'tenant', expiresAt: expires.toISOString() });
    const csrf = csrfFor(token, csrfSecret);
    res.cookie(SESSION_COOKIE, token, { httpOnly: true, sameSite: 'lax', secure, expires, path: '/' });
    res.cookie(CSRF_COOKIE, csrf, { httpOnly: false, sameSite: 'lax', secure, expires, path: '/' });
    return csrf;
  }
  const audit = async (action: string, tenantId: string | null, actorId: string | null, entity?: string, entityId?: string) =>
    await runQuery(db.insert(auditLogs).values({ action, tenantId, actorId, entity, entityId }));

  const api = express.Router();
  api.get('/health', (_req, res) => res.json({ data: { status: 'ok' } }));
  api.get('/health/db', async (_req, res, next) => { try { res.json({ data: pgOf(db) ? await pgHealth(db) : dbHealth(db) }); } catch (e) { next(e); } });
  // Readiness: proves the database answers (use for load-balancer / uptime checks); /health only proves the process is up.
  api.get('/ready', async (_req, res) => { try { await rawGet(db, sql`select 1 as ok`); res.json({ data: { status: 'ready' } }); } catch { res.status(503).json({ error: { code: 'NOT_READY', message: 'Database unavailable' } }); } });

  // ---- auth ----
  api.post('/auth/register-business', authLimiter, async (req, res, next) => {
    try {
      const b = S.registerBusiness.parse(req.body);
      const hash = await hashPassword(b.password);
      const result = await withTransaction(db, async (tx) => {
        const tenant = await getOne(tx.insert(tenants).values({ slug: b.slug, name: b.businessName, productSlug: b.productSlug,
          status: 'active', locale: b.locale, currency: b.currency }).returning());
        const roleIds: Record<string, string> = {};
        const prod_ = getProduct(b.productSlug);
        const extra: Record<string, string[]> = { owner: [], manager: (prod_?.entities ?? []).map((e) => `${e.module}.*`),
          employee: Object.entries(prod_?.employeeModules ?? {}).flatMap(([m, acts]) => acts.map((x) => `${m}.${x}`)) };
        for (const [name, perms] of Object.entries(SYSTEM_ROLES)) {
          const r = await getOne(tx.insert(roles).values({ tenantId: tenant.id, name, isSystem: true }).returning());
          roleIds[name] = r.id;
          for (const p of new Set([...perms, ...(extra[name] ?? [])])) await tx.insert(rolePermissions).values({ roleId: r.id, permission: p });
        }
        for (const rn of Object.keys(prod_?.roles ?? {})) await ensureProductRole(tx as unknown as Db, tenant.id, b.productSlug, rn);
        const user = await getOne(tx.insert(users).values({ email: b.email, passwordHash: hash, name: b.name, locale: b.locale }).returning());
        await tx.insert(memberships).values({ userId: user.id, tenantId: tenant.id, roleId: roleIds.owner });
        const prod = await getOne(tx.select().from(products).where(eq(products.slug, b.productSlug)));
        if (!prod || prod.status !== 'active') throw badRequest('This product is not available for subscription yet');
        const plan = await getOne(tx.select().from(plans).where(and(eq(plans.productSlug, b.productSlug), eq(plans.tier, 'starter'))));
        if (!plan) throw badRequest('This product is not available for subscription yet');
        const trial = startTrial(new Date(), plan.trialDays, 'monthly');
        const sub = await getOne(tx.insert(subscriptions).values({ tenantId: tenant.id, planId: plan.id, billingPeriod: trial.billingPeriod, status: trial.status, trialEndsAt: trial.trialEndsAt }).returning());
        await tx.insert(notifications).values({ tenantId: tenant.id, type: 'welcome', title: 'Welcome to Codela', body: `Your ${plan.trialDays}-day trial has started.` });
        return { tenant, user, subId: sub.id };
      });
      const csrfToken = await startSession(res, result.user.id, result.tenant.id);
      if (staffVerify) await sendVerification(db, { csrfSecret, afterEnqueue }, result.user, publicUrl ?? `${secure ? 'https' : req.protocol}://${req.get('x-forwarded-host') ?? req.get('host')}`);
      await audit('tenant.registered', result.tenant.id, result.user.id, 'tenant', result.tenant.id);
      res.status(201).json({ data: { tenant: { id: result.tenant.id, slug: result.tenant.slug, name: result.tenant.name, productSlug: result.tenant.productSlug },
        user: { id: result.user.id, email: result.user.email, name: result.user.name }, csrfToken } });
    } catch (e) {
      if (isUniqueViolation(e)) {
        const m = String((e as Error).message); logLine({ level: 'warn', msg: 'register-business unique violation', requestId: req.requestId, error: m });   // shows which constraint really failed
        return next(conflict(/users\.email/.test(m) ? 'Email already registered' : /tenants\.slug/.test(m) ? 'Business address already taken' : 'Registration conflict (see API log)'));
      }
      next(e);
    }
  });

  api.post('/auth/login', authLimiter, async (req, res, next) => {
    try {
      const b = S.login.parse(req.body);
      const user = await getOne(db.select().from(users).where(eq(users.email, b.email)));
      const fail = () => new HttpError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
      await gateUserLogin(db, user, b.password, b.otp);
      if (!user || user.status !== 'active') throw fail();
      if (requireStaffVerified && !user.emailVerifiedAt && !user.isPlatformStaff) throw new HttpError(403, 'EMAIL_NOT_VERIFIED', 'Please confirm your e-mail first. Use the link we sent you, or request a new one.');
      const m = await getOne(db.select({ tenantId: memberships.tenantId, slug: tenants.slug, name: tenants.name, tstatus: tenants.status }).from(memberships)
        .innerJoin(tenants, eq(tenants.id, memberships.tenantId))
        .where(and(eq(memberships.userId, user.id), eq(memberships.status, 'active'))));
      if (!m) throw fail();
      if (m.tstatus === 'suspended') throw new HttpError(403, 'ACCOUNT_SUSPENDED', 'This account is suspended. Contact support.');
      const csrfToken = await startSession(res, user.id, m.tenantId);
      await audit('auth.login', m.tenantId, user.id);
      res.json({ data: { user: { id: user.id, email: user.email, name: user.name }, tenant: { id: m.tenantId, slug: m.slug, name: m.name }, csrfToken } });
    } catch (e) { next(e); }
  });

  // ---- authenticated ----
  const authed = express.Router();

  authed.get('/auth/me', async (req, res) => {
    const a = req.auth!;
    const user = (await getOne(db.select().from(users).where(eq(users.id, a.userId))))!;
    const tenant = (await getOne(db.select().from(tenants).where(eq(tenants.id, a.tenantId))))!;
    res.json({ data: { user: { id: user.id, email: user.email, name: user.name, locale: user.locale },
      tenant: { id: tenant.id, slug: tenant.slug, name: tenant.name, productSlug: tenant.productSlug, currency: tenant.currency, locale: tenant.locale },
      role: a.roleName, permissions: a.permissions, mfaSetupRequired: !!a.mfaSetupRequired } });
  });
  authed.post('/auth/logout', async (req, res) => {
    await db.delete(sessions).where(eq(sessions.tokenHash, sha256(req.auth!.sessionToken)));
    res.clearCookie(SESSION_COOKIE); res.clearCookie(CSRF_COOKIE);
    res.json({ data: { ok: true } });
  });

  const indexCustomer = async (tenantId: string, c: { id: string; name: string; ref: string; phone: string | null; email: string | null }) =>
    await indexEntity(db, tenantId, { entityType: 'customer', entityId: c.id, title: c.name, subtitle: c.ref, terms: [c.ref, c.phone, c.email, c.id], permissionKey: 'customers.read' });
  const cust = express.Router();
  // audit L-1: the legacy customers API keeps working exactly as before, but says it is deprecated and every call is marked in the request log
  cust.use((_req, res, next) => { res.setHeader('Deprecation', 'true'); res.setHeader('Link', `<${LEGACY_CUSTOMERS_DOCS}>; rel="deprecation"`); res.locals.deprecated = true; next(); });
  cust.get('/', requirePermission('customers.read'), async (req, res) => res.json({ data: await scoped(db, req.auth!.tenantId).customers.list() }));
  cust.get('/:id', requirePermission('customers.read'), async (req, res, next) => {
    const c = await scoped(db, req.auth!.tenantId).customers.get(String(req.params.id));
    if (c) res.json({ data: c }); else next(notFound('Customer not found'));
  });
  cust.post('/', requirePermission('customers.create'), async (req, res, next) => {
    try {
      const body = S.customerCreate.parse(req.body);
      await assertWithinLimit(db, req.auth!.tenantId, 'maxRecords');
      const row = await scoped(db, req.auth!.tenantId).customers.insert(body);
      await indexCustomer(req.auth!.tenantId, row);
      await audit('customer.created', req.auth!.tenantId, req.auth!.userId, 'customer', row.id);
      res.status(201).json({ data: row });
    } catch (e) { next(isUniqueViolation(e) ? conflict('Customer reference already exists') : e); }
  });
  cust.patch('/:id', requirePermission('customers.update'), async (req, res, next) => {
    try {
      const body = S.customerUpdate.parse(req.body);
      const s = scoped(db, req.auth!.tenantId).customers;
      if (Object.keys(body).length === 0) throw badRequest('No fields to update');
      if (await s.update(String(req.params.id), body) === 0) throw notFound('Customer not found');
      await audit('customer.updated', req.auth!.tenantId, req.auth!.userId, 'customer', String(req.params.id));
      const updated = (await s.get(String(req.params.id)))!;
      await indexCustomer(req.auth!.tenantId, updated);
      res.json({ data: updated });
    } catch (e) { next(isUniqueViolation(e) ? conflict('Customer reference already exists') : e); }
  });
  cust.delete('/:id', requirePermission('customers.delete'), async (req, res, next) => {
    if (await scoped(db, req.auth!.tenantId).customers.remove(String(req.params.id)) === 0) return next(notFound('Customer not found'));
    await removeFromIndex(db, req.auth!.tenantId, 'customer', String(req.params.id));
    await audit('customer.deleted', req.auth!.tenantId, req.auth!.userId, 'customer', String(req.params.id));
    res.json({ data: { ok: true } });
  });
  authed.use('/tenant/customers', cust);

  const zones = new Set(Intl.supportedValuesOf('timeZone'));
  authed.get('/tenant/settings', requirePermission('tenant.settings'), async (req, res) => {
    const t = (await getOne(db.select().from(tenants).where(eq(tenants.id, req.auth!.tenantId))))!;
    const defs = getProduct(t.productSlug)?.settings ?? {}; // the system's own settings, each with its label, limits and default
    res.json({ data: { name: t.name, currency: t.currency, locale: t.locale, timezone: t.timezone, taxBp: t.taxBp, productSlug: t.productSlug, slug: t.slug, notifyPrefs: t.notifyPrefs,
      productSettings: Object.fromEntries(Object.entries(defs).map(([k, d]) => [k, typeof t.productSettings?.[k] === 'number' ? t.productSettings[k] : d.default])), productSettingDefs: defs,
      requireMfa: t.requireMfa, idleMinutes: t.idleMinutes ?? DEFAULT_IDLE_MINUTES } });
  });
  authed.patch('/tenant/settings', requirePermission('tenant.settings'), async (req, res, next) => {
    try {
      const b = z.object({ name: z.string().trim().min(2).max(120), currency: z.enum(SUPPORTED_CURRENCIES), locale: z.enum(SUPPORTED_LOCALES), taxBp: z.number().int().min(0).max(10000),
        timezone: z.string().refine((z_) => zones.has(z_), 'unknown time zone'),
        notifyPrefs: z.object({ email: z.boolean(), sms: z.boolean(), whatsapp: z.boolean(), reminders: z.boolean(), orders: z.boolean() }).partial().strict(),
        productSettings: z.record(z.string(), z.number().int()),
        requireMfa: z.boolean(), idleMinutes: z.number().int().min(15).max(24 * 60) }).partial().strict().parse(req.body); // P1-3 / P1-4
      if (!Object.keys(b).length) throw badRequest('No fields to update');
      const tenantId = req.auth!.tenantId; const cur = (await getOne(db.select().from(tenants).where(eq(tenants.id, tenantId))))!;
      if (b.productSettings) { // only the product's own settings, each within its limits; the rest of the stored values stay
        const defs = getProduct(cur.productSlug)?.settings ?? {};
        for (const [k, v] of Object.entries(b.productSettings)) { const d = defs[k]; if (!d) throw badRequest('Unknown setting'); if (v < d.min || v > d.max) throw badRequest('A setting value is outside its allowed range'); }
        b.productSettings = { ...(cur.productSettings ?? {}), ...b.productSettings };
      }
      // P1-3: the owner turns the team rule on only once their own two-step sign-in is on, so nobody is locked out by it
      if (b.requireMfa && !(await getOne(db.select({ t: users.totpEnabled }).from(users).where(eq(users.id, req.auth!.userId))))?.t) throw new HttpError(409, 'MFA_OWNER_FIRST', 'Turn on your own two-step sign-in first');
      if (b.currency && b.currency !== cur.currency) {
        const hasData = (await rawGet(db, sql`select (select count(*) from records where tenant_id = ${tenantId}) + (select count(*) from customers where tenant_id = ${tenantId}) + (select count(*) from billing_invoices where tenant_id = ${tenantId}) as c`) as { c: number }).c > 0;
        if (hasData) throw new HttpError(409, 'CURRENCY_LOCKED', 'The currency cannot change once financial data exists');
      }
      await db.update(tenants).set(b).where(eq(tenants.id, tenantId)); await audit('tenant.settings.updated', tenantId, req.auth!.userId, 'tenant', tenantId);
      res.json({ data: { ok: true } });
    } catch (e) { next(e); }
  });
  authed.get('/tenant/employees', requirePermission('employees.read'), async (req, res) => {
    const rows = await db.select({ id: users.id, name: users.name, email: users.email, role: roles.name, status: memberships.status, joinedAt: memberships.createdAt }).from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId)).innerJoin(roles, eq(roles.id, memberships.roleId)).where(eq(memberships.tenantId, req.auth!.tenantId)).orderBy(memberships.createdAt, users.id);
    res.json({ data: rows });
  });
  authed.patch('/tenant/employees/:id', requirePermission('employees.manage'), async (req, res, next) => {
    try {
      const b = z.object({ status: z.enum(['active', 'suspended']) }).parse(req.body); const tenantId = req.auth!.tenantId; const id = String(req.params.id);
      const m = await getOne(db.select({ mid: memberships.id, role: roles.name }).from(memberships).innerJoin(roles, eq(roles.id, memberships.roleId)).where(and(eq(memberships.userId, id), eq(memberships.tenantId, tenantId))));
      if (!m) throw notFound('Member not found');
      if (m.role === 'owner' || id === req.auth!.userId) throw conflict('The owner account cannot be suspended');
      await db.update(memberships).set({ status: b.status }).where(eq(memberships.id, m.mid));
      await audit(`employee.${b.status}`, tenantId, req.auth!.userId, 'user', id); res.json({ data: { id, status: b.status } });
    } catch (e) { next(e); }
  });
  authed.use('/tenant', rolesRouter(db));
  authed.get('/tenant/announcements', async (req, res) => res.json({ data: await activeAnnouncements(db, await tenantProductSlug(req.auth!.tenantId)) }));
  authed.post('/tenant/employees', requirePermission('employees.manage'), async (req, res, next) => {
    try {
      const b = S.employeeCreate.parse(req.body);
      const tenantId = req.auth!.tenantId;
      await assertWithinLimit(db, tenantId, 'maxEmployees');
      const hash = await hashPassword(b.password);
      const out = await withTransaction(db, async (tx) => {
        const role = await ensureProductRole(tx as unknown as Db, tenantId, await tenantProductSlug(tenantId), b.role);
        if (!role) throw badRequest('Unknown role');
        const user = await getOne(tx.insert(users).values({ email: b.email, passwordHash: hash, name: b.name }).returning());
        await tx.insert(memberships).values({ userId: user.id, tenantId, roleId: role.id });
        return user;
      });
      await audit('employee.created', tenantId, req.auth!.userId, 'user', out.id);
      res.status(201).json({ data: { id: out.id, email: out.email, name: out.name, role: b.role } });
    } catch (e) { next(isUniqueViolation(e) ? conflict('Email already registered') : e); }
  });


  const site = siteRouters(db, { rootDomain: opts.rootDomain ?? process.env.ROOT_DOMAIN ?? 'localhost', resolveTxt: opts.resolveTxt ?? defaultResolveTxt, secret: csrfSecret });
  const formLimiter = rateLimit({ windowMs: 15 * 60_000, limit: opts.publicFormRateLimitMax ?? 20, store: rlStore('form'), standardHeaders: true, legacyHeaders: false,
    message: { error: { code: 'RATE_LIMITED', message: 'Too many requests, try again later', messageAr: translateMessage('Too many requests, try again later') } } });
  site.pub.post('/leads', formLimiter, async (req, res, next) => {
    try {
      const b = z.object({ kind: z.enum(['demo_request', 'contact']), name: z.string().trim().min(1).max(200), email: z.string().trim().toLowerCase().email().optional(),
        phone: z.string().trim().max(30).optional(), company: z.string().trim().max(200).optional(), productSlug: z.string().max(40).optional(),
        message: z.string().max(2000).optional(), website: z.string().max(500).optional() })
        .refine((v) => v.email || v.phone, { message: 'email or phone is required' }).parse(req.body);
      if (!b.website) { // honeypot: bots fill the hidden field; respond OK but store nothing
        await db.insert(leads).values({ name: b.name, email: b.email, phone: b.phone, company: b.company, productSlug: b.productSlug, message: b.message, source: b.kind });
      }
      res.status(201).json({ data: { ok: true } });
    } catch (e) { next(e); }
  });
  site.pub.get('/products', async (_req, res) => res.json({ data: await db.select({ slug: products.slug, nameAr: products.nameAr, nameEn: products.nameEn }).from(products).where(eq(products.status, 'active')) }));
  site.pub.get('/plans', async (req, res, next) => {
    try {
      const { productSlug } = z.object({ productSlug: z.string().min(1).max(40) }).parse(req.query);
      const prod = await getOne(db.select().from(products).where(eq(products.slug, productSlug)));
      const rows = prod?.status === 'active' ? await db.select().from(plans).where(and(eq(plans.productSlug, productSlug), eq(plans.active, true))) : [];
      const order = ['starter', 'professional', 'business'];
      res.json({ data: rows.sort((a, b) => order.indexOf(a.tier) - order.indexOf(b.tier)).map((p) => ({ id: p.id, tier: p.tier, nameAr: p.nameAr, nameEn: p.nameEn, priceMonthly: p.priceMonthly, priceAnnual: p.priceAnnual, currency: p.currency, trialDays: p.trialDays, limits: p.limits })) });
    } catch (e) { next(e); }
  });
  api.use('/public', productPublicRouter(db, site.resolveTenant, formLimiter, async (tenantId) => dispatchQueued(db, providers, tenantId)));
  const uploadDir = opts.uploadDir ?? (process.env.UPLOAD_DIR ? path.resolve(REPO_ROOT, process.env.UPLOAD_DIR) : path.join(REPO_ROOT, 'data', 'uploads'));
  useStorage(uploadDir, opts.uploadStorage ?? storageFromEnv(uploadDir)); // local disk (default) or UPLOAD_STORAGE=s3: one storage layer for every upload
  const fr = filesRouters(db, { uploadDir });
  api.use(accountRecoveryRouter(db, { secure, csrfSecret, limiter: authLimiter, publicUrl, afterEnqueue }));
  api.use(ssoPublicRouter(db, { csrfSecret, secure, publicUrl, limiter: authLimiter, startSession })); // company sign-in (OIDC) next to the password login
  api.use('/public', portalRouter(db, { secure, csrfSecret, sessionMs, limiter: authLimiter, resolveTenant: site.resolveTenant,
    requireEmailVerification: opts.portalEmailVerification ?? (process.env.PORTAL_REQUIRE_EMAIL_VERIFICATION ? process.env.PORTAL_REQUIRE_EMAIL_VERIFICATION === '1' : secure),
    afterEnqueue: async (tenantId) => dispatchQueued(db, providers, tenantId), uploadDir }));
  api.use('/public', fr.pub);
  api.use('/public', customerPaymentPublicRouter(db, { uploadDir, limiter: authLimiter, resolveTenant: site.resolveTenant }));
  api.use('/public', site.pub);
  // P1-3: while the business requires two-step sign-in, nobody in it can switch theirs off
  authed.use('/auth/2fa', twoFactorRouter(db, (req) => req.auth!.userId, 'Codela', async (req) => !!(await getOne(db.select({ r: tenants.requireMfa }).from(tenants).where(eq(tenants.id, req.auth!.tenantId))))?.r));
  authed.use(fr.authed);
  authed.use(staffAvatarRouter(db, uploadDir));
  authed.use(ssoTenantRouter(db));
  authed.use(site.authed);
  authed.use(billing.authed);
  authed.use(manualPaymentTenantRouter(db, { uploadDir }));
  authed.use(customerPaymentTenantRouter(db, { uploadDir }));
  fleetDriverRoutes(authed, db, { uploadDir, hashPassword, assertWithinLimit, audit, isUnique: isUniqueViolation });
  buildRoutes(authed, db);
  authed.use(outboxRouter(db, providers));
  authed.use('/tenant/developers', requireFeature(db, 'developers'), developersRouter(db, providers)); // Codela Connect: API keys and webhooks (Settings → Developers)
  authed.use('/tenant', automationRouter(db));
  authed.use('/tenant', customFieldsRouter(db, productOf));
  authed.use('/tenant', reportBuilderRouter(db, productOf));
  authed.use('/tenant', reportScheduleRouter(db)); // Advanced reports: scheduled exports of built reports
  authed.use('/tenant/auto/eta', etaRouter(db));
  // Codela AI: its tools run the routes below as the signed-in user, through the same guard and router stack as a browser request
  const inner = express.Router(); inner.use('/tenant', async (req, res, next) => await writableGuard(req, res, next)); inner.use(authed);
  authed.use('/tenant/ai', requireFeature(db, 'ai'), aiRouter(db, { provider: opts.aiProvider === undefined ? providerFromEnv() : opts.aiProvider, dispatch: makeDispatch(inner), limiterStore: rlStore('ai') }));
  authed.use('/tenant', productTenantRouter(db));
  authed.use('/tenant/medical', medicalRouter(db));
  authed.use('/tenant/realestate', realestateRouter(db));
  authed.use('/tenant/booking', bookingRouter(db));
  authed.use('/tenant/restaurant', restaurantRouter(db));

  // ---- subscription ----
  const subView = async (tenantId: string) => {
    const e = await getEntitlements(db, tenantId);
    return { ...e.sub, plan: { id: e.plan.id, tier: e.plan.tier, nameAr: e.plan.nameAr, nameEn: e.plan.nameEn,
      priceMonthly: e.plan.priceMonthly, priceAnnual: e.plan.priceAnnual, currency: e.plan.currency }, limits: e.limits, usage: e.usage, access: e.access, paymentMode: gateways.active?.name ?? 'manual' };
  };
  authed.get('/tenant/subscription', async (req, res) => res.json({ data: await subView(req.auth!.tenantId) }));
  authed.post('/tenant/subscription/activate', requirePermission('subscription.manage'), async (req, res, next) => {
    try {
      if (gateways.active?.name !== 'sandbox') throw new HttpError(501, 'PAYMENT_NOT_CONFIGURED', 'No payment gateway is configured');
      const b = z.object({ billingPeriod: z.enum(['monthly', 'annual']) }).parse(req.body);
      const r = await startCheckout(db, gateways.active, req.auth!.tenantId, b.billingPeriod); await applyPaymentResult(db, r.tx.id, 'succeeded');
      await audit('subscription.activated.simulated', req.auth!.tenantId, req.auth!.userId);
      res.json({ data: { ...await subView(req.auth!.tenantId), simulated: true } });
    } catch (e) { next(e); }
  });
  authed.post('/tenant/subscription/cancel', requirePermission('subscription.manage'), async (req, res, next) => {
    try {
      const b = z.object({ atPeriodEnd: z.boolean().default(true) }).parse(req.body);
      const e = await getEntitlements(db, req.auth!.tenantId);
      let n; try { n = applyEvent(e.sub, { type: 'cancel', atPeriodEnd: b.atPeriodEnd }, new Date()); } catch { throw conflict('Subscription cannot be canceled in its current state'); }
      await saveSub(db, e.subscriptionId, req.auth!.tenantId, n, 'cancel_requested', e.sub.status, { atPeriodEnd: b.atPeriodEnd });
      await audit('subscription.canceled', req.auth!.tenantId, req.auth!.userId);
      res.json({ data: await subView(req.auth!.tenantId) });
    } catch (e) { next(e); }
  });
  authed.post('/tenant/subscription/change-plan', requirePermission('subscription.manage'), async (req, res, next) => {
    try {
      const b = z.object({ tier: z.enum(['starter', 'professional', 'business']) }).parse(req.body);
      const tenantId = req.auth!.tenantId;
      const e = await getEntitlements(db, tenantId);
      if (e.access !== 'full') throw new HttpError(402, 'SUBSCRIPTION_INACTIVE', 'Activate your subscription first');
      const target = await getOne(db.select().from(plans).where(and(eq(plans.productSlug, await tenantProductSlug(tenantId)), eq(plans.tier, b.tier), eq(plans.active, true))));
      if (!target) throw notFound('Plan not found');
      // A higher tier on an already-paid subscription must not take effect without payment (no proration/charge is wired to a real gateway yet).
      const TIER = { starter: 0, professional: 1, business: 2 } as const;
      if (TIER[b.tier] > TIER[e.plan.tier as keyof typeof TIER] && e.sub.status !== 'trialing' && gateways.active?.name !== 'sandbox')
        throw new HttpError(402, 'UPGRADE_REQUIRES_PAYMENT', 'Upgrading a paid plan requires payment. Contact support to upgrade.');
      const lim = await effectiveLimits(db, tenantId, target.limits); const u = await usage(db, tenantId);
      for (const k of ['maxEmployees', 'maxRecords'] as const)
        if (typeof lim[k] === 'number' && u[k] > (lim[k] as number)) throw new HttpError(409, 'DOWNGRADE_BLOCKED', `Current usage of ${k} (${u[k]}) exceeds the ${b.tier} limit (${lim[k]})`);
      await db.update(subscriptions).set({ planId: target.id }).where(eq(subscriptions.tenantId, tenantId));
      await db.insert(subscriptionEventsTable).values({ tenantId, subscriptionId: e.subscriptionId, type: 'plan_changed', fromStatus: e.sub.status, toStatus: e.sub.status, meta: { from: e.plan.tier, to: b.tier } });
      await audit('subscription.plan_changed', tenantId, req.auth!.userId);
      res.json({ data: await subView(tenantId) });
    } catch (e) { next(e); }
  });

  // ---- add-ons ----
  const tenantProductSlug = async (tenantId: string) => (await getOne(db.select({ p: tenants.productSlug }).from(tenants).where(eq(tenants.id, tenantId))))!.p;
  const compatibleAddOn = async (tenantId: string, key: string) => {
    const a = await getOne(db.select().from(addOns).where(and(eq(addOns.key, key), eq(addOns.active, true))));
    if (!a) return undefined;
    return a.compatibleProducts === '*' || a.compatibleProducts.includes(await tenantProductSlug(tenantId)) ? a : undefined;
  };
  authed.get('/tenant/addons', requirePermission('subscription.manage'), async (req, res) => {
    const tenantId = req.auth!.tenantId;
    const mine = new Map((await db.select().from(tenantAddOns).where(eq(tenantAddOns.tenantId, tenantId))).map((r) => [r.addOnKey, r]));
    // what is on sale for this product, plus an add-on no longer sold that the business still holds, so its purchase stays visible (and cancellable)
    const held = (k: string) => ['active', 'renewal_due'].includes(mine.get(k)?.status ?? '');
    const all = await filterSeq((await db.select().from(addOns)), async (a) => (a.active || held(a.key)) && (a.compatibleProducts === '*' || a.compatibleProducts.includes(await tenantProductSlug(tenantId))));
    res.json({ data: all.map((a) => ({ key: a.key, nameAr: a.nameAr, nameEn: a.nameEn, description: a.description, priceMinor: a.priceMinor, onSale: a.active,
      currency: a.currency, billingType: a.billingType, status: mine.get(a.key)?.status ?? 'available', expiresAt: mine.get(a.key)?.expiresAt ?? null })) });
  });
  authed.post('/tenant/addons/:key/activate', requirePermission('subscription.manage'), async (req, res, next) => {
    try {
      const tenantId = req.auth!.tenantId; const key = String(req.params.key);
      // Add-on charging is not wired to a real gateway yet: outside sandbox mode an add-on must not be granted for free.
      if (gateways.active?.name !== 'sandbox') throw new HttpError(501, 'PAYMENT_NOT_CONFIGURED', 'Add-on billing is not connected yet. Contact support to enable this add-on.');
      if (!await compatibleAddOn(tenantId, key)) throw notFound('Add-on not available for your product');
      const ex = await getOne(db.select().from(tenantAddOns).where(and(eq(tenantAddOns.tenantId, tenantId), eq(tenantAddOns.addOnKey, key))));
      if (ex?.status === 'active') throw conflict('Add-on already active');
      await grantAddOn(db, tenantId, (await compatibleAddOn(tenantId, key))!, new Date(), 'sandbox');
      await audit('addon.activated.simulated', tenantId, req.auth!.userId, 'addon', key);
      res.json({ data: { key, status: 'active', simulated: true } });
    } catch (e) { next(e); }
  });
  authed.post('/tenant/addons/:key/cancel', requirePermission('subscription.manage'), async (req, res, next) => {
    try {
      const tenantId = req.auth!.tenantId; const key = String(req.params.key);
      const ex = await getOne(db.select().from(tenantAddOns).where(and(eq(tenantAddOns.tenantId, tenantId), eq(tenantAddOns.addOnKey, key), inArray(tenantAddOns.status, ['active', 'renewal_due']))));
      if (!ex) throw notFound('Add-on is not active');
      await db.update(tenantAddOns).set({ status: 'canceled', endedAt: new Date().toISOString() }).where(eq(tenantAddOns.id, ex.id)); await db.insert(addonEvents).values({ tenantId, addOnKey: key, action: 'canceled' });
      await audit('addon.canceled', tenantId, req.auth!.userId, 'addon', key);
      res.json({ data: { key, status: 'canceled' } });
    } catch (e) { next(e); }
  });

  // ---- global search ----
  authed.get('/search', requirePermission('search.use'), async (req, res, next) => {
    try {
      const q = z.object({ q: z.string().trim().min(1).max(100), page: z.coerce.number().int().min(1).default(1),
        pageSize: z.coerce.number().int().min(1).max(50).default(20), type: z.string().max(40).optional() }).parse(req.query);
      const r = await search(db, req.auth!.tenantId, req.auth!.permissions, { q: q.q, page: q.page, pageSize: q.pageSize, entityType: q.type });
      res.json({ data: r.rows, meta: { total: r.total, page: q.page, pageSize: q.pageSize } });
    } catch (e) { next(e); }
  });

  // ---- notifications ----
  authed.get('/tenant/notifications', async (req, res) => {
    const rows = (await db.select().from(notifications).where(and(eq(notifications.tenantId, req.auth!.tenantId))).orderBy(desc(notifications.createdAt)).limit(100))
      .filter((n) => n.userId === null || n.userId === req.auth!.userId);
    res.json({ data: rows });
  });
  authed.post('/tenant/notifications/:id/read', async (req, res, next) => {
    const r = await runQuery(db.update(notifications).set({ readAt: new Date().toISOString() })
      .where(and(eq(notifications.id, String(req.params.id)), eq(notifications.tenantId, req.auth!.tenantId))));
    if (r.changes) res.json({ data: { ok: true } }); else next(notFound('Notification not found'));
  });

  api.use('/platform', platformRouter(db, { secure, csrfSecret, sessionMs, authLimiter, uploadDir, mfaRequired: opts.platformMfaRequired ?? process.env.PLATFORM_MFA_REQUIRED !== '0' }));
  api.use(['/auth/me', '/auth/logout', '/auth/2fa', '/tenant', '/search'], authenticate(db, csrfSecret));
  // Lapsed subscriptions are read-only: writes blocked (402) except billing + notification routes. Data is never deleted.
  const writableGuard = async (req: Request, _res: Response, next: NextFunction) => {
    try {
      if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && !/^\/(subscription|notifications)(\/|$)/.test(req.path)) await assertWritable(db, req.auth!.tenantId);
      next();
    } catch (e) { next(e); }
  };
  api.use('/tenant', writableGuard);
  api.use(authed);
  api.use((_req, _res, next) => next(notFound('Route not found')));
  app.use('/api/v1', api);
  app.use((_req, _res, next) => next(notFound('Route not found')));

  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ZodError) {
      const fields: Record<string, string[]> = {};
      for (const i of err.issues) (fields[i.path.join('.') || '_'] ??= []).push(i.message);
      return void res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid input', messageAr: translateMessage('Invalid input'), fields } });
    }
    if (err instanceof HttpError) return void res.status(err.status).json({ error: { code: err.code, message: err.message, messageAr: translateMessage(err.message), fields: err.fields, ...(err.fieldCodes ? { fieldCodes: err.fieldCodes, fieldMessages: err.fieldMessages && Object.fromEntries(Object.entries(err.fieldMessages).map(([k, m]) => [k, { ...m, ar: m.ar || (translateMessage(m.en) ?? m.en) }])) } : {}) } });
    if ((err as { type?: string })?.type === 'entity.too.large') return void res.status(413).json({ error: { code: 'FILE_TOO_LARGE', message: 'Request body is too large' } });
    if ((err as { type?: string })?.type === 'entity.parse.failed') return void res.status(400).json({ error: { code: 'BAD_REQUEST', message: 'Malformed JSON' } });
    logLine({ level: 'error', msg: 'unhandled error', requestId: req.requestId, method: req.method, path: req.path, error: String((err as Error)?.message ?? err).slice(0, 300) });
    void monitor.capture(err, { method: req.method, path: req.path }); // no-op unless SENTRY_DSN is set; sends no headers, cookies or bodies
    res.status(500).json({ error: { code: 'INTERNAL', message: 'Internal server error' } });
  });
  return app;
}
