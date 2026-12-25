import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { auditLogs, platformSettings, tenants } from '@codela/db';
import { totpAt } from '../src/totp';
import { employeeAgent, setup, tenantClient, type TC } from './_helpers';
import { startFakeOidc, type FakeOidc } from './fake-oidc';
import { getOne, runQuery } from '@codela/db';

/* Company sign-in (OIDC) next to the password login and on top of the same two-step sign-in. Against an in-process provider that checks
   the client secret, the redirect URI and PKCE; the real-provider run is sso-keycloak.test.ts (env-gated). */
let idp: FakeOidc;
beforeAll(async () => { process.env.SECRETS_KEY = 'test-secrets-key-0123456789abcdef'; idp = await startFakeOidc(); });
afterAll(async () => { await idp.close(); });

const configure = (o: TC, body: Record<string, unknown> = {}) => o.agent.put('/api/v1/tenant/sso').set('x-csrf-token', o.csrf).send({ enabled: true, issuer: idp.issuer, clientId: idp.clientId, clientSecret: idp.clientSecret, ...body });
async function ssoSignIn(app: Parameters<typeof request.agent>[0], slug: string, agent = request.agent(app)) {
  const start = await agent.post('/api/v1/auth/sso/start').send({ tenant: slug }); expect(start.status, JSON.stringify(start.body)).toBe(200);
  const url = new URL(start.body.data.url as string); expect(url.searchParams.get('redirect_uri')).toMatch(/\/login\/sso$/);
  const r = await fetch(url, { redirect: 'manual' }); const back = new URL(r.headers.get('location')!);
  const cb = await agent.post('/api/v1/auth/sso/callback').send({ code: back.searchParams.get('code'), state: back.searchParams.get('state') });
  return { agent, cb, back };
}

describe('company sign-in settings (owner)', () => {
  it('stores the client secret encrypted, never returns it, checks the provider, audits, and needs tenant.settings', async () => {
    const { app, db } = setup(); const o = await tenantClient(app, 'ssoa', 'business');
    const r = await configure(o, { emailDomains: ['ssoa.test'] }); expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.data).toEqual({ enabled: true, issuer: idp.issuer, clientId: idp.clientId, emailDomains: ['ssoa.test'], hasSecret: true, secretsKey: true });
    expect(JSON.stringify((await o.agent.get('/api/v1/tenant/sso')).body)).not.toContain(idp.clientSecret);
    expect(JSON.stringify((await getOne(db.select().from(platformSettings).where(eq(platformSettings.key, `sso:${o.tenantId}`))))!.value)).not.toContain(idp.clientSecret);
    expect((await configure(o, { clientSecret: undefined, emailDomains: [] })).body.data.hasSecret).toBe(true); // omitted secret = keep the stored one
    expect((await db.select().from(auditLogs).where(eq(auditLogs.action, 'tenant.sso_saved'))).length).toBe(2);
    expect((await o.agent.post('/api/v1/tenant/sso/check').set('x-csrf-token', o.csrf)).body.data).toMatchObject({ ok: true, keys: 1 });
    expect((await configure(o, { issuer: 'http://idp.example.com' })).status).toBe(400);                 // https only (localhost only outside production)
    expect((await configure(o, { issuer: 'https://127.0.0.2.invalid' })).status).toBe(502);             // never switched on for a provider that does not answer
    const emp = await employeeAgent(app, o, 'ssoa'); expect((await emp.agent.put('/api/v1/tenant/sso').set('x-csrf-token', emp.csrf).send({})).status).toBe(403);
    expect((await emp.agent.get('/api/v1/tenant/sso')).status).toBe(403);
  });
  it('without SECRETS_KEY nothing is stored (501)', async () => {
    const { app } = setup(); const o = await tenantClient(app, 'ssob', 'business'); const k = process.env.SECRETS_KEY; delete process.env.SECRETS_KEY;
    try { const r = await configure(o); expect(r.status).toBe(501); expect((await o.agent.get('/api/v1/tenant/sso')).body.data).toMatchObject({ enabled: false, secretsKey: false }); } finally { process.env.SECRETS_KEY = k; }
  });
});

describe('company sign-in (staff)', () => {
  it('signs in an existing team member through the provider into the normal session; the password login keeps working', async () => {
    const { app, db } = setup(); const o = await tenantClient(app, 'ssoc', 'business'); await configure(o);
    expect((await request(app).get('/api/v1/auth/sso/status?tenant=ssoc')).body.data.enabled).toBe(true);
    expect((await request(app).get('/api/v1/auth/sso/status?tenant=nobody')).body.data.enabled).toBe(false);
    idp.login({ email: 'O@ssoc.test', email_verified: true }); // the provider's spelling of the e-mail does not matter
    const { agent, cb } = await ssoSignIn(app, 'ssoc'); expect(cb.status, JSON.stringify(cb.body)).toBe(200); expect(cb.body.data.status).toBe('ok');
    const me = await agent.get('/api/v1/auth/me'); expect(me.status).toBe(200); expect(me.body.data.user.email).toBe('o@ssoc.test');
    expect((await agent.post('/api/v1/tenant/p/customer').set('x-csrf-token', cb.body.data.csrfToken).send({ name: 'Via SSO', phone: '01000000001' })).status).toBe(201);
    expect((await db.select().from(auditLogs).where(eq(auditLogs.action, 'auth.login'))).some((a) => (a.meta as { method?: string })?.method === 'sso')).toBe(true);
    expect((await request(app).post('/api/v1/auth/login').send({ email: 'o@ssoc.test', password: 'Str0ng-Pass!1' })).status).toBe(200);
  });

  it('asks for the authenticator code after the provider when the user turned it on, with the same lock-out', async () => {
    const { app } = setup(); const o = await tenantClient(app, 'ssod', 'business'); await configure(o);
    const s = await o.agent.post('/api/v1/auth/2fa/setup').set('x-csrf-token', o.csrf).send({}); const secret = s.body.data.secret as string;
    expect((await o.agent.post('/api/v1/auth/2fa/enable').set('x-csrf-token', o.csrf).send({ otp: totpAt(secret, Math.floor(Date.now() / 30_000)) })).status).toBe(200);
    idp.login({ email: 'o@ssod.test' });
    const { agent, cb } = await ssoSignIn(app, 'ssod'); expect(cb.body.data).toEqual({ status: 'otp' });
    expect((await agent.get('/api/v1/auth/me')).status).toBe(401);                                    // no session before the second step
    expect((await agent.post('/api/v1/auth/sso/complete').send({ otp: '000000' })).body.error.code).toBe('INVALID_OTP');
    const ok = await agent.post('/api/v1/auth/sso/complete').send({ otp: totpAt(secret, Math.floor(Date.now() / 30_000) + 1) }); expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await agent.get('/api/v1/auth/me')).status).toBe(200);
    expect((await agent.post('/api/v1/auth/sso/complete').send({ otp: totpAt(secret, Math.floor(Date.now() / 30_000) + 1) })).status).toBe(401); // the pending step is used up
    // five wrong codes lock the account exactly like five wrong passwords
    const again = await ssoSignIn(app, 'ssod'); for (let i = 0; i < 4; i++) expect((await again.agent.post('/api/v1/auth/sso/complete').send({ otp: '111111' })).body.error.code).toBe('INVALID_OTP');
    expect((await again.agent.post('/api/v1/auth/sso/complete').send({ otp: '111111' })).body.error.code).toBe('ACCOUNT_LOCKED');
    expect((await ssoSignIn(app, 'ssod')).cb.body.error.code).toBe('ACCOUNT_LOCKED');
    expect((await request(app).post('/api/v1/auth/login').send({ email: 'o@ssod.test', password: 'Str0ng-Pass!1', otp: '123456' })).body.error.code).toBe('ACCOUNT_LOCKED');
  });

  it('a business that requires two-step sign-in still asks a member without it to set it up first', async () => {
    const { app, db } = setup(); const o = await tenantClient(app, 'ssoe', 'business'); await configure(o);
    const emp = await employeeAgent(app, o, 'ssoe'); expect(emp.csrf).toBeTruthy();
    (await runQuery(db.update(tenants).set({ requireMfa: true }).where(eq(tenants.id, o.tenantId)))); idp.login({ email: 'emp@ssoe.test' });
    const { agent, cb } = await ssoSignIn(app, 'ssoe'); expect(cb.body.data.status).toBe('ok');
    expect((await agent.get('/api/v1/auth/me')).body.data.mfaSetupRequired).toBe(true);
    expect((await agent.get('/api/v1/tenant/p/customer')).body.error.code).toBe('MFA_SETUP_REQUIRED');
  });

  it('refuses forged or wrong ID tokens, a wrong state, a replayed callback, unverified or unknown e-mails, other businesses and disallowed domains', async () => {
    const { app } = setup(); const o = await tenantClient(app, 'ssof', 'business'); const other = await tenantClient(app, 'ssog', 'business'); await configure(o, { emailDomains: ['ssof.test'] }); expect(other.tenantId).toBeTruthy();
    idp.login({ email: 'o@ssof.test', email_verified: true });
    for (const t of ['wrong-key', 'alg-none', 'hs256', 'wrong-aud', 'expired', 'wrong-nonce', 'wrong-iss'] as const) {
      idp.tamper(t); const { agent, cb } = await ssoSignIn(app, 'ssof'); expect(cb.status, t).toBe(401); expect(cb.body.error.code, t).toBe('SSO_FAILED');
      expect((await agent.get('/api/v1/auth/me')).status, t).toBe(401);
    }
    // a wrong state, and the same callback twice (the sign-in cookie is single use)
    const agent = request.agent(app); const st = await agent.post('/api/v1/auth/sso/start').send({ tenant: 'ssof' }); const back = new URL((await fetch(st.body.data.url, { redirect: 'manual' })).headers.get('location')!);
    expect((await agent.post('/api/v1/auth/sso/callback').send({ code: back.searchParams.get('code'), state: 'forged' })).status).toBe(401);
    const good = await ssoSignIn(app, 'ssof'); expect(good.cb.status).toBe(200);
    expect((await good.agent.post('/api/v1/auth/sso/callback').send({ code: good.back.searchParams.get('code'), state: good.back.searchParams.get('state') })).status).toBe(401);
    // a callback without the browser's own sign-in cookie (another browser) fails
    expect((await request(app).post('/api/v1/auth/sso/callback').send({ code: 'x', state: 'y' })).status).toBe(401);
    idp.login({ email: 'o@ssof.test', email_verified: false }); expect((await ssoSignIn(app, 'ssof')).cb.body.error.code).toBe('SSO_EMAIL_UNVERIFIED');
    idp.login({ email: 'stranger@ssof.test', email_verified: true }); expect((await ssoSignIn(app, 'ssof')).cb.body.error.code).toBe('SSO_NO_ACCOUNT');
    idp.login({ email: 'o@ssog.test' }); expect((await ssoSignIn(app, 'ssof')).cb.body.error.code).toBe('SSO_NO_ACCOUNT');   // the owner of ANOTHER business
    await configure(o, { emailDomains: ['elsewhere.test'] }); idp.login({ email: 'o@ssof.test' }); expect((await ssoSignIn(app, 'ssof')).cb.body.error.code).toBe('SSO_NO_ACCOUNT');
    await configure(o, { enabled: false }); expect((await request(app).post('/api/v1/auth/sso/start').send({ tenant: 'ssof' })).status).toBe(404);
    expect((await request(app).post('/api/v1/auth/sso/start').send({ tenant: 'ssog' })).status).toBe(404); // not set up
  });
});
