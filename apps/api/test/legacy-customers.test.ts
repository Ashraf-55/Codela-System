import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { createDb, seedPlatform } from '@codela/db';
import { createApp } from '../src/app';

/**
 * Audit L-1: the legacy /api/v1/tenant/customers API stays exactly as it was (same answers, same rules), but it now says it
 * is deprecated (`Deprecation: true` and a `Link` to the documentation of what replaces it), and every call to it is
 * marked `deprecated: true` in the request log, so its real use can be measured before anyone decides its future.
 */
function setup() {
  const lines: Record<string, unknown>[] = []; const db = createDb(':memory:'); seedPlatform(db);
  const a = createApp({ db, secureCookies: false, authRateLimitMax: 1000, log: (line) => lines.push(JSON.parse(line) as Record<string, unknown>) });
  return { a, lines };
}
const DOCS = /^<[^>]+API_DOCUMENTATION\.md#legacy-customers-api>; rel="deprecation"$/;

describe('legacy customers API (L-1): deprecated, still working, use logged', () => {
  it('every method keeps its answer and gains Deprecation + Link headers; each call is marked in the request log', async () => {
    const { a, lines } = setup(); const agent = request.agent(a);
    const reg = await agent.post('/api/v1/auth/register-business').send({ businessName: 'Legacy Co', slug: 'legacyco', productSlug: 'business', name: 'Owner Person', email: 'owner@legacy.test', password: 'Str0ng-Pass!1' });
    expect(reg.status).toBe(201); const csrf = reg.body.data.csrfToken as string;
    const created = await agent.post('/api/v1/tenant/customers').set('x-csrf-token', csrf).send({ name: 'Old Client', ref: 'L1' });
    expect(created.status).toBe(201); expect(created.body.data).toMatchObject({ name: 'Old Client', ref: 'L1' }); const id = created.body.data.id as string;
    const list = await agent.get('/api/v1/tenant/customers'); expect(list.status).toBe(200); expect(list.body.data).toHaveLength(1);
    const one = await agent.get(`/api/v1/tenant/customers/${id}`); expect(one.status).toBe(200); expect(one.body.data.id).toBe(id);
    const upd = await agent.patch(`/api/v1/tenant/customers/${id}`).set('x-csrf-token', csrf).send({ name: 'Renamed' }); expect(upd.status).toBe(200); expect(upd.body.data.name).toBe('Renamed');
    const missing = await agent.get('/api/v1/tenant/customers/nope'); expect(missing.status).toBe(404);
    const del = await agent.delete(`/api/v1/tenant/customers/${id}`).set('x-csrf-token', csrf); expect(del.status).toBe(200);
    for (const r of [created, list, one, upd, missing, del]) { expect(r.headers.deprecation).toBe('true'); expect(r.headers.link).toMatch(DOCS); }
    const legacy = lines.filter((l) => l.msg === 'request' && String(l.path).startsWith('/api/v1/tenant/customers'));
    expect(legacy).toHaveLength(6); for (const l of legacy) expect(l.deprecated).toBe(true);
    // the other routes are not marked
    const other = await agent.get('/api/v1/tenant/p/customer'); expect(other.status).toBe(200); expect(other.headers.deprecation).toBeUndefined();
    expect(lines.filter((l) => l.msg === 'request' && !String(l.path).startsWith('/api/v1/tenant/customers')).every((l) => l.deprecated === undefined)).toBe(true);
  });

  it('still refuses a caller without a session, with the same 401', async () => {
    const { a } = setup();
    expect((await request(a).get('/api/v1/tenant/customers')).status).toBe(401);
  });
});
