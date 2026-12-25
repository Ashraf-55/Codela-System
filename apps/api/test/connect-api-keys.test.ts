import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { apiKeys, auditLogs } from '@codela/db';
import { createDb, seedPlatform } from '@codela/db';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app';
import { sha256 } from '../src/security';
import { bearerKey, effectiveScopes, keyMayCall } from '../src/connect/api-keys';
import { setup, tenantClient, type TC } from './_helpers';
import { getOne, runQuery } from '@codela/db';

/* Codela Connect: tenant API keys (hash only, scopes, never more than the creator, revoke/expiry, never the platform). */
const KEYS = '/api/v1/tenant/developers/keys';
const mkKey = (o: TC, b: object) => o.post(KEYS, b);
const withKey = (app: ReturnType<typeof setup>['app'], key: string) => ({
  get: (u: string) => request(app).get(u).set('authorization', `Bearer ${key}`),
  post: (u: string, b: object = {}) => request(app).post(u).set('authorization', `Bearer ${key}`).send(b),
  patch: (u: string, b: object = {}) => request(app).patch(u).set('authorization', `Bearer ${key}`).send(b),
});
/** A staff member with a custom role, signed in. */
async function staff(app: ReturnType<typeof setup>['app'], o: TC, slug: string, role: string, permissions: string[]) {
  expect((await o.post('/api/v1/tenant/roles', { name: role, permissions })).status).toBe(201);
  const email = `${role}@${slug}.test`; const c = await o.post('/api/v1/tenant/employees', { name: 'Dev Person', email, password: 'Emp-Pass-1234!', role }); expect(c.status, JSON.stringify(c.body)).toBe(201);
  const agent = request.agent(app); const l = await agent.post('/api/v1/auth/login').send({ email, password: 'Emp-Pass-1234!' });
  const csrf = l.body.data.csrfToken as string;
  return { id: c.body.data.id as string, agent, post: (u: string, b: object) => agent.post(u).set('x-csrf-token', csrf).send(b) };
}

describe('API keys: creation and storage', () => {
  it('the key is shown once, only its SHA-256 and a short prefix are stored, and the audit row never holds it', async () => {
    const { app, db } = setup(); const o = await tenantClient(app, 'key-a', 'business');
    const r = await mkKey(o, { name: 'Accounting sync', scopes: ['businessCustomers.read', 'reports.read'], expiresInDays: 30 }); expect(r.status, JSON.stringify(r.body)).toBe(201);
    const key = r.body.data.key as string; expect(key).toMatch(/^cdl_[A-Za-z0-9_-]{43}$/); expect(r.body.data.prefix).toBe(key.slice(0, 12));
    const row = (await getOne(db.select().from(apiKeys).where(eq(apiKeys.id, r.body.data.id))))!;
    expect(row.keyHash).toBe(sha256(key)); expect(JSON.stringify(row)).not.toContain(key.slice(12));
    const list = await o.agent.get(KEYS); expect(list.status).toBe(200);
    expect(JSON.stringify(list.body)).not.toContain(key.slice(12)); expect(JSON.stringify(list.body)).not.toContain(row.keyHash);
    expect(list.body.data[0]).toMatchObject({ name: 'Accounting sync', prefix: key.slice(0, 12), status: 'active', scopes: ['businessCustomers.read', 'reports.read'] });
    const audits = (await db.select().from(auditLogs).where(eq(auditLogs.action, 'api_key.created'))); expect(audits).toHaveLength(1);
    expect(JSON.stringify(audits)).not.toContain(key.slice(12));
  });
  it('refuses scopes outside the catalogue (wildcards, owner-only powers, key management itself) and needs developers.manage', async () => {
    const { app } = setup(); const o = await tenantClient(app, 'key-b', 'business');
    for (const bad of ['*', 'businessCustomers.*', 'tenant.settings', 'roles.manage', 'developers.manage', 'subscription.manage', 'nonsense.read'])
      expect((await mkKey(o, { name: 'x key', scopes: ['businessCustomers.read', bad] })).status, bad).toBe(400);
    const s = await staff(app, o, 'key-b', 'clerk', ['businessCustomers.read']);
    expect((await s.agent.get(KEYS)).status).toBe(403); expect((await s.post(KEYS, { name: 'mine', scopes: ['businessCustomers.read'] })).status).toBe(403);
  });
  it('a person with developers.manage can only give a key permissions they hold themselves', async () => {
    const { app } = setup(); const o = await tenantClient(app, 'key-c', 'business');
    const dev = await staff(app, o, 'key-c', 'integrator', ['developers.manage', 'businessCustomers.read']);
    expect((await dev.post(KEYS, { name: 'too much', scopes: ['businessCustomers.read', 'businessCustomers.create'] })).status).toBe(400);
    expect((await dev.post(KEYS, { name: 'too much', scopes: ['tasks.read'] })).status).toBe(400);
    const ok = await dev.post(KEYS, { name: 'just right', scopes: ['businessCustomers.read'] }); expect(ok.status).toBe(201);
    const cat = (await dev.agent.get('/api/v1/tenant/developers/catalog')).body.data;
    expect(cat.scopes.modules.map((m: { module: string }) => m.module)).toEqual(['businessCustomers']); expect(cat.scopes.modules[0].actions).toEqual(['read']);
  });
});

describe('API keys: using a key', () => {
  it('works on the business API without a cookie or CSRF, only within its scopes', async () => {
    const { app } = setup(); const o = await tenantClient(app, 'key-d', 'business');
    const key = (await mkKey(o, { name: 'reader', scopes: ['businessCustomers.read', 'businessCustomers.create'] })).body.data.key as string; const k = withKey(app, key);
    expect((await o.create('customer', { name: 'Existing Co' })).status).toBe(201);
    const list = await k.get('/api/v1/tenant/p/customer'); expect(list.status).toBe(200); expect(list.body.data.map((c: { data: { name: string } }) => c.data.name)).toContain('Existing Co');
    expect((await k.post('/api/v1/tenant/p/customer', { name: 'Made By Key' })).status).toBe(201);
    expect((await k.get('/api/v1/tenant/p/task')).status).toBe(403); // not in scope although the owner may
    expect((await k.post('/api/v1/tenant/p/task', { title: 'x' })).status).toBe(403);
    expect((await k.get('/api/v1/tenant/settings')).status).toBe(403);
    expect((await k.get('/api/v1/tenant/employees')).status).toBe(403);
    // the record made with the key is audited as its creator (the owner)
    const log = (await o.agent.get('/api/v1/tenant/audit-logs')).body.data as { action: string; actorId: string }[];
    expect(log.filter((x) => x.action === 'record.created').length).toBe(2);
  });
  it('never does more than its creator: when the creator loses a permission, so does the key; a creator who leaves takes the key with them', async () => {
    const { app } = setup(); const o = await tenantClient(app, 'key-e', 'business');
    const dev = await staff(app, o, 'key-e', 'integrator', ['developers.manage', 'businessCustomers.read', 'tasks.read']);
    const key = (await dev.post(KEYS, { name: 'two scopes', scopes: ['businessCustomers.read', 'tasks.read'] })).body.data.key as string; const k = withKey(app, key);
    expect((await k.get('/api/v1/tenant/p/task')).status).toBe(200);
    expect((await o.agent.put('/api/v1/tenant/roles/integrator').set('x-csrf-token', o.csrf).send({ permissions: ['developers.manage', 'businessCustomers.read'] })).status).toBe(200);
    expect((await k.get('/api/v1/tenant/p/task')).status).toBe(403); expect((await k.get('/api/v1/tenant/p/customer')).status).toBe(200);
    expect((await o.agent.patch(`/api/v1/tenant/employees/${dev.id}`).set('x-csrf-token', o.csrf).send({ status: 'suspended' })).status).toBe(200);
    expect((await k.get('/api/v1/tenant/p/customer')).status).toBe(401);
  });
  it('a revoked or expired key is refused; an unknown or malformed key is a plain 401', async () => {
    const { app, db } = setup(); const o = await tenantClient(app, 'key-f', 'business');
    const a = (await mkKey(o, { name: 'to revoke', scopes: ['businessCustomers.read'] })).body.data; const b = (await mkKey(o, { name: 'to expire', scopes: ['businessCustomers.read'] })).body.data;
    expect((await withKey(app, a.key).get('/api/v1/tenant/p/customer')).status).toBe(200);
    expect((await o.post(`${KEYS}/${a.id}/revoke`)).status).toBe(200); expect((await o.post(`${KEYS}/${a.id}/revoke`)).status).toBe(404);
    const rev = await withKey(app, a.key).get('/api/v1/tenant/p/customer'); expect(rev.status).toBe(401); expect(rev.body.error.code).toBe('API_KEY_INACTIVE');
    (await runQuery(db.update(apiKeys).set({ expiresAt: new Date(Date.now() - 1000).toISOString() }).where(eq(apiKeys.id, b.id))));
    expect((await withKey(app, b.key).get('/api/v1/tenant/p/customer')).body.error.code).toBe('API_KEY_INACTIVE');
    expect((await withKey(app, `cdl_${'A'.repeat(43)}`).get('/api/v1/tenant/p/customer')).status).toBe(401);
    expect((await withKey(app, 'cdl_short').get('/api/v1/tenant/p/customer')).status).toBe(401);
    const list = (await o.agent.get(KEYS)).body.data as { name: string; status: string }[];
    expect(list.find((x) => x.name === 'to revoke')!.status).toBe('revoked'); expect(list.find((x) => x.name === 'to expire')!.status).toBe('expired');
  });
  it('records when a key was last used', async () => {
    const { app, db } = setup(); const o = await tenantClient(app, 'key-g', 'business');
    const a = (await mkKey(o, { name: 'used', scopes: ['businessCustomers.read'] })).body.data;
    expect((await getOne(db.select().from(apiKeys).where(eq(apiKeys.id, a.id))))!.lastUsedAt).toBeNull();
    await withKey(app, a.key).get('/api/v1/tenant/p/customer');
    expect((await getOne(db.select().from(apiKeys).where(eq(apiKeys.id, a.id))))!.lastUsedAt).toBeTruthy();
  });
  it('can never reach the platform admin, sign-in, notifications, or key and webhook management', async () => {
    const { app } = setup(); const o = await tenantClient(app, 'key-h', 'business');
    const key = (await mkKey(o, { name: 'reader', scopes: ['businessCustomers.read', 'reports.read', 'audit.read'] })).body.data.key as string; const k = withKey(app, key);
    for (const u of ['/api/v1/platform/tenants', '/api/v1/platform/auth/me', '/api/v1/platform/stats']) expect((await k.get(u)).status, u).toBe(401);
    for (const u of ['/api/v1/auth/me', '/api/v1/tenant/developers/keys', '/api/v1/tenant/developers/catalog', '/api/v1/tenant/notifications', '/api/v1/tenant/Notifications', '/api/v1/Tenant/Developers/keys', '/api/v1/Auth/me']) {
      const r = await k.get(u); expect(r.status, u).toBe(403); expect(r.body.error.code).toBe('API_KEY_NOT_ALLOWED');
    }
    expect((await k.post('/api/v1/tenant/developers/keys', { name: 'escalate', scopes: ['businessCustomers.read'] })).status).toBe(403);
    expect((await k.post('/api/v1/auth/logout')).status).toBe(403);
  });
  it('a key of one business never sees another business', async () => {
    const { app } = setup(); const a = await tenantClient(app, 'key-i', 'business'); const b = await tenantClient(app, 'key-j', 'business');
    const other = (await b.create('customer', { name: 'Secret Customer' })).body.data.id as string;
    const key = (await mkKey(a, { name: 'reader', scopes: ['businessCustomers.read'] })).body.data.key as string;
    expect((await withKey(app, key).get(`/api/v1/tenant/p/customer/${other}`)).status).toBe(404);
    expect(JSON.stringify((await withKey(app, key).get('/api/v1/tenant/p/customer')).body)).not.toContain('Secret Customer');
  });
  it('the request log never carries the key', async () => {
    const lines: string[] = []; const db = createDb(':memory:'); seedPlatform(db);
    const app = createApp({ db, secureCookies: false, log: (l) => lines.push(l), globalRateLimitMax: 1_000_000, authRateLimitMax: 1000, uploadDir: mkdtempSync(path.join(tmpdir(), 'codela-up-')) });
    const o = await tenantClient(app, 'key-k', 'business'); const key = (await mkKey(o, { name: 'reader', scopes: ['businessCustomers.read'] })).body.data.key as string;
    await withKey(app, key).get('/api/v1/tenant/p/customer?x=1');
    expect(lines.length).toBeGreaterThan(0); expect(lines.join('\n')).not.toContain(key.slice(4));
  });
});

describe('API key helpers', () => {
  it('reads only a Bearer cdl_ key, allows only business paths', () => {
    expect(bearerKey('Bearer cdl_abc')).toBe('cdl_abc'); expect(bearerKey('bearer cdl_abc')).toBe('cdl_abc'); expect(bearerKey('Basic cdl_abc')).toBeNull(); expect(bearerKey('Bearer xyz')).toBeNull(); expect(bearerKey(undefined)).toBeNull();
    expect(keyMayCall('/api/v1/tenant/p/customer?q=1')).toBe(true); expect(keyMayCall('/api/v1/search?q=a')).toBe(true);
    for (const u of ['/api/v1/platform/tenants', '/api/v1/auth/me', '/api/v1/tenant/developers/keys', '/api/v1/tenant/notifications', '/api/v1/tenantx/y', '/api/v1/searchy',
      '/api/v1/tenant/Notifications', '/api/v1/tenant/DEVELOPERS/keys', '/api/v1/tenant//notifications', '/api/v1//tenant//developers']) expect(keyMayCall(u), u).toBe(false);
    expect(keyMayCall('/api/v1/TENANT/p/customer')).toBe(true);
  });
  it('effective scopes are the key scopes the creator still holds', () => {
    expect(effectiveScopes(['a.read', 'b.read', 'c.create'], ['a.read', 'c.*'])).toEqual(['a.read', 'c.create']);
    expect(effectiveScopes(['a.read'], ['*'])).toEqual(['a.read']); expect(effectiveScopes(['a.read'], [])).toEqual([]);
  });
});
