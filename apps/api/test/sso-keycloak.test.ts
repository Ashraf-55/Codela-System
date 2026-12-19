import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createDb, seedPlatform } from '@codela/db';
import { createApp } from '../src/app';
import { tenantClient } from './_helpers';

/* Real identity provider (env-gated): company sign-in against a real Keycloak with the realm in test/keycloak/realm-codela-test.json.
   Start it:  docker run -d -p 127.0.0.1:8106:8080 -e KC_BOOTSTRAP_ADMIN_USERNAME=admin -e KC_BOOTSTRAP_ADMIN_PASSWORD=admin \
                -v $PWD/apps/api/test/keycloak:/opt/keycloak/data/import:ro keycloak/keycloak:26.0 start-dev --import-realm
   Run:       KEYCLOAK_ISSUER=http://127.0.0.1:8106/realms/codela-test npx vitest run apps/api/test/sso-keycloak.test.ts
   This proves the OIDC code against a real provider; it is not a check of the owner's own Microsoft / Google tenant (sso:live-check). */
const ISSUER = process.env.KEYCLOAK_ISSUER;

/** A browser stand-in for the provider's own pages: keeps the provider's cookies and fills in its sign-in form. */
async function providerSignIn(authUrl: string, username: string, password: string): Promise<URL> {
  const jar = new Map<string, string>(); const keep = (r: Response) => { for (const c of r.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar.set(kv.slice(0, i), kv.slice(i + 1)); } };
  const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  const page = await fetch(authUrl, { redirect: 'manual' }); keep(page); expect(page.status).toBe(200);
  const action = /<form[^>]+id="kc-form-login"[^>]+action="([^"]+)"/.exec(await page.text())?.[1]; expect(action).toBeTruthy();
  const post = await fetch(action!.replace(/&amp;/g, '&'), { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: cookie() }, body: new URLSearchParams({ username, password, credentialId: '' }) });
  expect(post.status).toBe(302); return new URL(post.headers.get('location')!);
}

describe.skipIf(!ISSUER)('company sign-in against a real Keycloak', () => {
  it('signs in the team member Keycloak confirms, refuses an unverified e-mail and a wrong password, and the settings check sees the keys', async () => {
    process.env.SECRETS_KEY ??= 'test-secrets-key-0123456789abcdef';
    const db = createDb(':memory:'); seedPlatform(db);
    const app = createApp({ db, secureCookies: false, authRateLimitMax: 1000, publicUrl: 'http://localhost:3106' }); // the browser's origin, registered in the realm
    const o = await tenantClient(app, 'ssokc', 'business');
    const cfg = await o.agent.put('/api/v1/tenant/sso').set('x-csrf-token', o.csrf).send({ enabled: true, issuer: ISSUER, clientId: 'codela-test', clientSecret: 'keycloak-test-secret-not-real' });
    expect(cfg.status, JSON.stringify(cfg.body)).toBe(200);
    expect((await o.agent.post('/api/v1/tenant/sso/check').set('x-csrf-token', o.csrf)).body.data).toMatchObject({ ok: true });
    const signIn = async (user: string, pw: string) => {
      const agent = request.agent(app); const st = await agent.post('/api/v1/auth/sso/start').send({ tenant: 'ssokc' }); expect(st.status).toBe(200);
      const back = await providerSignIn(st.body.data.url, user, pw);
      if (!back.searchParams.get('code')) return { agent, back, cb: null };
      return { agent, back, cb: await agent.post('/api/v1/auth/sso/callback').send({ code: back.searchParams.get('code'), state: back.searchParams.get('state') }) };
    };
    const ok = await signIn('owner', 'Kc-Test-Pass-1!'); expect(ok.back.origin + ok.back.pathname).toBe('http://localhost:3106/login/sso');
    expect(ok.cb!.status, JSON.stringify(ok.cb!.body)).toBe(200); expect(ok.cb!.body.data.status).toBe('ok');
    expect((await ok.agent.get('/api/v1/auth/me')).body.data.user.email).toBe('o@ssokc.test');
    const unverified = await signIn('unverified', 'Kc-Test-Pass-1!'); expect(unverified.cb!.body.error.code).toBe('SSO_EMAIL_UNVERIFIED');
    // a wrong password never leaves Keycloak's own page: no code comes back
    const agent = request.agent(app); const st = await agent.post('/api/v1/auth/sso/start').send({ tenant: 'ssokc' });
    const page = await fetch(st.body.data.url, { redirect: 'manual' }); const action = /action="([^"]+)"/.exec(await page.text())![1].replace(/&amp;/g, '&');
    const cookies = page.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    const bad = await fetch(action, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: cookies }, body: new URLSearchParams({ username: 'owner', password: 'wrong' }) });
    expect(bad.status).toBe(200); expect(bad.headers.get('location')).toBeNull();
  }, 60_000);
});
