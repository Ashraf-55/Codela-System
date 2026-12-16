import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { createDb, seedPlatform } from '@codela/db';
import { createApp } from '../src/app';

/**
 * P1-5 (S5, TD-5): one JSON line per request with a request id (returned to the caller as x-request-id), the route, the
 * status, the duration and the tenant, and never a body, a cookie, a query string or a personal detail.
 */
function app() {
  const lines: Record<string, unknown>[] = []; const db = createDb(':memory:'); seedPlatform(db);
  const a = createApp({ db, secureCookies: false, authRateLimitMax: 1000, log: (line) => lines.push(JSON.parse(line) as Record<string, unknown>) });
  return { a, lines };
}

describe('structured request log', () => {
  it('writes one JSON line per request, with the same id the caller gets back', async () => {
    const { a, lines } = app(); const agent = request.agent(a);
    const reg = await agent.post('/api/v1/auth/register-business').send({ businessName: 'Log Co', slug: 'logco', productSlug: 'business', name: 'Owner Person', email: 'owner@logco.test', password: 'Str0ng-Pass!1' });
    expect(reg.status).toBe(201); const id = reg.headers['x-request-id']; expect(id).toMatch(/^[A-Za-z0-9-]{8,64}$/);
    const tenantId = reg.body.data.tenant.id as string;
    await agent.get('/api/v1/tenant/p/customer?q=secret-search-term');
    const req = lines.filter((l) => l.msg === 'request');
    expect(req).toHaveLength(2);
    expect(req[0]).toMatchObject({ level: 'info', msg: 'request', requestId: id, method: 'POST', path: '/api/v1/auth/register-business', status: 201 });
    expect(typeof req[0].ms).toBe('number'); expect(typeof req[0].time).toBe('string');
    expect(req[1]).toMatchObject({ method: 'GET', path: '/api/v1/tenant/p/customer', status: 200, tenantId });
    const all = JSON.stringify(lines); const cookieValues = ([] as string[]).concat(reg.headers['set-cookie'] ?? []).map((c) => c.split(';')[0].split('=')[1]);
    for (const secret of ['Str0ng-Pass!1', 'owner@logco.test', 'Owner Person', 'secret-search-term', reg.body.data.csrfToken as string, ...cookieValues]) expect(all, 'a secret or personal detail in the log').not.toContain(secret);
  });

  it('keeps a sane id sent by a proxy, and replaces anything else', async () => {
    const { a, lines } = app();
    const ok = await request(a).get('/api/v1/health').set('x-request-id', 'edge-1234abcd'); expect(ok.headers['x-request-id']).toBe('edge-1234abcd');
    const bad = await request(a).get('/api/v1/health').set('x-request-id', 'x"} {"evil":1, <b>'); expect(bad.headers['x-request-id']).toMatch(/^[A-Za-z0-9-]{8,64}$/);
    expect(lines.map((l) => l.requestId)).toEqual(['edge-1234abcd', bad.headers['x-request-id']]);
  });

  it('a server error is logged as an error line carrying the same request id', async () => {
    const { a, lines } = app();
    const r = await request(a).post('/api/v1/auth/login').set('content-type', 'application/json').send('{"not json');
    expect(r.status).toBeGreaterThanOrEqual(400); const id = r.headers['x-request-id'];
    expect(lines.find((l) => l.msg === 'request')).toMatchObject({ requestId: id, status: r.status, level: r.status >= 500 ? 'error' : 'warn' });
  });
});
