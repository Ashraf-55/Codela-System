import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { createDb, seedPlatform, sessions, users } from '@codela/db';
import { createApp } from '../src/app';
import { createPlatformStaff } from '../src/platform-admin';
import { totpAt } from '../src/totp';
import { tenantClient } from './_helpers';
import { runQuery, getOne } from '@codela/db';

/**
 * P1-3: platform staff must use two-step sign-in, and a business owner can require it from the whole team.
 * P1-4: a session that sits idle ends (12 hours by default for the dashboard; the owner can shorten it), and activity keeps it alive.
 */
let db: ReturnType<typeof createDb>; let app: ReturnType<typeof createApp>;
beforeEach(() => { db = createDb(':memory:'); seedPlatform(db); app = createApp({ db, secureCookies: false, authRateLimitMax: 1000 }); });
const otpNow = (secret: string, shift = 0) => totpAt(secret, Math.floor(Date.now() / 30_000) + shift);
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const ageAllSessions = async (ms: number) => (await runQuery(db.update(sessions).set({ lastSeenAt: ago(ms) })));

describe('P1-3 two-step sign-in for platform staff', () => {
  async function staffWithout2fa() {
    await createPlatformStaff(db, { email: 'sa@codela.test', password: 'Admin-Pass-12345', name: 'SA', role: 'super_admin', department: 'management' });
    const agent = request.agent(app); const l = await agent.post('/api/v1/platform/auth/login').send({ email: 'sa@codela.test', password: 'Admin-Pass-12345' });
    expect(l.status).toBe(200); const csrf = l.body.data.csrfToken as string;
    return { agent, csrf, post: (u: string, b: object = {}) => agent.post(u).set('x-csrf-token', csrf).send(b) };
  }

  it('a staff account without it can only reach the setup until it is on', async () => {
    const s = await staffWithout2fa();
    const me = await s.agent.get('/api/v1/platform/me'); expect(me.status).toBe(200); expect(me.body.data.mfaSetupRequired).toBe(true);
    const blocked = await s.agent.get('/api/v1/platform/tenants'); expect(blocked.status).toBe(403); expect(blocked.body.error.code).toBe('MFA_SETUP_REQUIRED');
    const setup = await s.post('/api/v1/platform/auth/2fa/setup'); expect(setup.status).toBe(200);
    expect((await s.post('/api/v1/platform/auth/2fa/enable', { otp: otpNow(setup.body.data.secret) })).status).toBe(200);
    expect((await s.agent.get('/api/v1/platform/tenants')).status).toBe(200);
    expect((await s.agent.get('/api/v1/platform/me')).body.data.mfaSetupRequired).toBe(false);
  });

  it('staff cannot switch it off, and the next sign-in asks for the code', async () => {
    const s = await staffWithout2fa(); const { secret } = (await s.post('/api/v1/platform/auth/2fa/setup')).body.data;
    await s.post('/api/v1/platform/auth/2fa/enable', { otp: otpNow(secret) });
    const off = await s.post('/api/v1/platform/auth/2fa/disable', { password: 'Admin-Pass-12345', otp: otpNow(secret, 1) });
    expect(off.status).toBe(403); expect(off.body.error.code).toBe('MFA_REQUIRED');
    const again = request.agent(app);
    expect((await again.post('/api/v1/platform/auth/login').send({ email: 'sa@codela.test', password: 'Admin-Pass-12345' })).body.error.code).toBe('OTP_REQUIRED');
    expect((await again.post('/api/v1/platform/auth/login').send({ email: 'sa@codela.test', password: 'Admin-Pass-12345', otp: otpNow(secret, 1) })).status).toBe(200);
  });

  it('PLATFORM_MFA_REQUIRED=0 (local development only) leaves it optional', async () => {
    app = createApp({ db, secureCookies: false, authRateLimitMax: 1000, platformMfaRequired: false });
    const s = await staffWithout2fa(); expect((await s.agent.get('/api/v1/platform/tenants')).status).toBe(200);
  });
});

describe('P1-3 the owner can require two-step sign-in from the team', () => {
  it('only once the owner has it; then a team member without it only reaches the setup', async () => {
    const o = await tenantClient(app, 'mfateam', 'business');
    const early = await o.agent.patch('/api/v1/tenant/settings').set('x-csrf-token', o.csrf).send({ requireMfa: true });
    expect(early.status).toBe(409); expect(early.body.error.code).toBe('MFA_OWNER_FIRST');
    const { secret } = (await o.post('/api/v1/auth/2fa/setup')).body.data; expect((await o.post('/api/v1/auth/2fa/enable', { otp: otpNow(secret) })).status).toBe(200);
    expect((await o.agent.patch('/api/v1/tenant/settings').set('x-csrf-token', o.csrf).send({ requireMfa: true })).status).toBe(200);
    expect((await o.agent.get('/api/v1/tenant/settings')).body.data.requireMfa).toBe(true);
    expect((await o.agent.get('/api/v1/tenant/p-meta')).status).toBe(200); // the owner has it on

    await o.post('/api/v1/tenant/employees', { name: 'Emp', email: 'emp@mfateam.test', password: 'Emp-Pass-1234!', role: 'employee' });
    const e = request.agent(app); const l = await e.post('/api/v1/auth/login').send({ email: 'emp@mfateam.test', password: 'Emp-Pass-1234!' }); expect(l.status).toBe(200);
    const csrf = l.body.data.csrfToken as string;
    const me = await e.get('/api/v1/auth/me'); expect(me.status).toBe(200); expect(me.body.data.mfaSetupRequired).toBe(true);
    const blocked = await e.get('/api/v1/tenant/p-meta'); expect(blocked.status).toBe(403); expect(blocked.body.error.code).toBe('MFA_SETUP_REQUIRED');
    const s2 = await e.post('/api/v1/auth/2fa/setup').set('x-csrf-token', csrf).send({}); expect(s2.status).toBe(200);
    expect((await e.post('/api/v1/auth/2fa/enable').set('x-csrf-token', csrf).send({ otp: otpNow(s2.body.data.secret) })).status).toBe(200);
    expect((await e.get('/api/v1/tenant/p-meta')).status).toBe(200);
    expect((await e.get('/api/v1/auth/me')).body.data.mfaSetupRequired).toBe(false);
    // while the rule is on, nobody in the business can switch it off for themselves
    const off = await e.post('/api/v1/auth/2fa/disable').set('x-csrf-token', csrf).send({ password: 'Emp-Pass-1234!', otp: otpNow(s2.body.data.secret, 1) });
    expect(off.status).toBe(403); expect(off.body.error.code).toBe('MFA_REQUIRED');
  });

  it('without the rule nothing changes for the team', async () => {
    const o = await tenantClient(app, 'mfaoff', 'business');
    expect((await o.agent.get('/api/v1/tenant/settings')).body.data.requireMfa).toBe(false);
    expect((await o.agent.get('/api/v1/auth/me')).body.data.mfaSetupRequired).toBe(false);
    expect((await o.agent.get('/api/v1/tenant/p-meta')).status).toBe(200);
  });
});

describe('P1-4 idle timeout', () => {
  it('a dashboard session idle for more than 12 hours ends; activity keeps it alive', async () => {
    const o = await tenantClient(app, 'idle12', 'business');
    (await ageAllSessions(11 * 3_600_000)); expect((await o.agent.get('/api/v1/auth/me')).status).toBe(200);
    const seen = (await getOne(db.select({ s: sessions.lastSeenAt }).from(sessions)))!.s!; expect(Date.now() - Date.parse(seen)).toBeLessThan(60_000); // renewed on activity
    (await ageAllSessions(13 * 3_600_000));
    const r = await o.agent.get('/api/v1/auth/me'); expect(r.status).toBe(401); expect(r.body.error.code).toBe('SESSION_IDLE');
    expect((await db.select().from(sessions))).toHaveLength(0); // the idle session is removed, not only refused
  });

  it('the owner can shorten it (15 minutes to 24 hours)', async () => {
    const o = await tenantClient(app, 'idle30', 'business');
    for (const bad of [5, 2000]) expect((await o.agent.patch('/api/v1/tenant/settings').set('x-csrf-token', o.csrf).send({ idleMinutes: bad })).status).toBe(400);
    expect((await o.agent.patch('/api/v1/tenant/settings').set('x-csrf-token', o.csrf).send({ idleMinutes: 30 })).status).toBe(200);
    expect((await o.agent.get('/api/v1/tenant/settings')).body.data.idleMinutes).toBe(30);
    (await ageAllSessions(29 * 60_000)); expect((await o.agent.get('/api/v1/auth/me')).status).toBe(200);
    (await ageAllSessions(31 * 60_000)); expect((await o.agent.get('/api/v1/auth/me')).status).toBe(401);
  });

  it('platform staff sessions end after 2 idle hours', async () => {
    const secret = 'JBSWY3DPEHPK3PXP';
    await createPlatformStaff(db, { email: 'idle@codela.test', password: 'Admin-Pass-12345', name: 'SA', role: 'super_admin', department: 'management' }, { totpSecret: secret });
    const a = request.agent(app); expect((await a.post('/api/v1/platform/auth/login').send({ email: 'idle@codela.test', password: 'Admin-Pass-12345', otp: otpNow(secret) })).status).toBe(200);
    (await ageAllSessions(119 * 60_000)); expect((await a.get('/api/v1/platform/me')).status).toBe(200);
    (await ageAllSessions(121 * 60_000)); const r = await a.get('/api/v1/platform/me'); expect(r.status).toBe(401); expect(r.body.error.code).toBe('SESSION_IDLE');
  });

  it('a session from before this change (no activity time yet) counts from its creation', async () => {
    const o = await tenantClient(app, 'idleold', 'business');
    (await runQuery(db.update(sessions).set({ lastSeenAt: null, createdAt: ago(13 * 3_600_000) })));
    expect((await o.agent.get('/api/v1/auth/me')).status).toBe(401);
    expect((await getOne(db.select().from(users).where(eq(users.email, 'o@idleold.test'))))).toBeTruthy(); // the account itself is untouched
  });
});
