import { describe, it, expect, beforeEach } from 'vitest';
import { createDb, type Db } from '../src/client';
import { tenants, users } from '../src/tables';
import { scoped } from '../src/scoped';
import { uniqueViolation } from '../src/query';

let db: Db;
beforeEach(async () => {
  db = createDb(':memory:');
  await db.insert(tenants).values([
    { id: 't1', slug: 'alpha', name: 'Alpha', productSlug: 'medical' },
    { id: 't2', slug: 'beta', name: 'Beta', productSlug: 'medical' },
  ]);
});

describe('migrations', () => {
  it('foreign keys are enforced', async () => {
    await expect(db.insert(users).values({ id: 'u', email: 'a@b.co', passwordHash: 'x', name: 'A' })).resolves.toBeDefined();
    const s = scoped(db, 'nope');
    await expect(s.customers.insert({ name: 'X', ref: 'C1' })).rejects.toThrow();
  });
  it('slug is unique, and the refusal names the column on either database', async () => {
    const e = await db.insert(tenants).values({ id: 't3', slug: 'alpha', name: 'Dup', productSlug: 'medical' }).then(() => null, (x: unknown) => x);
    expect(uniqueViolation(e)).toBe('tenants.slug');
  });
});

describe('tenant-scoped data access', () => {
  it('insert forces the tenant id', async () => {
    const c = await scoped(db, 't1').customers.insert({ name: 'Ali', ref: 'C1', phone: '01000000000' });
    expect(c.tenantId).toBe('t1');
  });
  it('insert cannot be redirected to another tenant', async () => {
    const c = await scoped(db, 't1').customers.insert({ name: 'Ali', ref: 'C1', tenantId: 't2' } as never);
    expect(c.tenantId).toBe('t1');
  });
  it('list only returns own tenant rows', async () => {
    await scoped(db, 't1').customers.insert({ name: 'Ali', ref: 'C1' });
    await scoped(db, 't2').customers.insert({ name: 'Omar', ref: 'C1' });
    const l1 = await scoped(db, 't1').customers.list();
    expect(l1.map((c) => c.name)).toEqual(['Ali']);
  });
  it('get by id cannot cross tenants', async () => {
    const c = await scoped(db, 't1').customers.insert({ name: 'Ali', ref: 'C1' });
    expect((await scoped(db, 't1').customers.get(c.id))?.name).toBe('Ali');
    expect(await scoped(db, 't2').customers.get(c.id)).toBeUndefined();
  });
  it('update/delete cannot cross tenants', async () => {
    const c = await scoped(db, 't1').customers.insert({ name: 'Ali', ref: 'C1' });
    expect(await scoped(db, 't2').customers.update(c.id, { name: 'Hacked' })).toBe(0);
    expect(await scoped(db, 't2').customers.remove(c.id)).toBe(0);
    expect((await scoped(db, 't1').customers.get(c.id))?.name).toBe('Ali');
    expect(await scoped(db, 't1').customers.remove(c.id)).toBe(1);
  });
  it('reference unique per tenant, not globally', async () => {
    await scoped(db, 't1').customers.insert({ name: 'A', ref: 'C1' });
    await expect(scoped(db, 't1').customers.insert({ name: 'B', ref: 'C1' })).rejects.toThrow();
    await expect(scoped(db, 't2').customers.insert({ name: 'B', ref: 'C1' })).resolves.toBeDefined();
  });
  it('rejects empty tenant id', () => { expect(() => scoped(db, '')).toThrow(); });
});
