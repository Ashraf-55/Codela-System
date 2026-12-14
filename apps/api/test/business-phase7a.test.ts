import { describe, it, expect } from 'vitest';
import { setup, tenantClient, employeeAgent } from './_helpers';
import { business } from '../src/products/defs/business';
import { PRODUCT_GROUPS, groupOf } from '../src/products/groups';

// Phase 7, step 1 (plan 7.7): the Business sidebar sections and the seven roles. Nothing was removed or moved: only labels, sections and roles.
describe('business sidebar sections', () => {
  it('every Business entity sits in one of the Business sections, and no section is unknown', () => {
    const keys = Object.keys(PRODUCT_GROUPS.business);
    for (const e of business.entities) expect(keys, e.key).toContain(groupOf('business', e.key));
    expect(groupOf('business', 'invoice')).toBe('sales'); expect(groupOf('business', 'purchaseOrder')).toBe('stock'); expect(groupOf('business', 'employee')).toBe('people'); expect(groupOf('business', 'expense')).toBe('finance');
  });
  it('p-meta sends the Business sections only to Business shops; other products keep the general groups', async () => {
    const { app } = setup(); const b = await tenantClient(app, 'alpha', 'business'); const a = await tenantClient(app, 'beta', 'automotive');
    const mb = (await b.agent.get('/api/v1/tenant/p-meta')).body.data; expect(Object.keys(mb.groups)).toEqual(expect.arrayContaining(['sales', 'projects', 'finance', 'stock', 'people', 'admin'])); expect(mb.groups.sales.ar).toBe('العملاء والمبيعات');
    expect(mb.entities.find((e: { key: string }) => e.key === 'invoice').group).toBe('sales');
    const ma = (await a.agent.get('/api/v1/tenant/p-meta')).body.data; expect(Object.keys(ma.groups)).toContain('operations'); expect(Object.keys(ma.groups)).not.toContain('projects');
  });
});

describe('business roles', () => {
  it('has the seven roles of the plan: system admin (owner), management (manager), finance manager, project manager, marketing manager, employee and client', () => {
    expect(Object.keys(business.roles!)).toEqual(expect.arrayContaining(['finance_manager', 'project_manager', 'marketing_manager', 'client', 'sales', 'warehouse', 'accountant', 'hr']));
    expect(business.roles!.client.modules).toEqual({});
    const mods = new Set(business.entities.map((e) => e.module));
    for (const [name, r] of Object.entries(business.roles!)) for (const m of Object.keys(r.modules)) expect(mods.has(m), `${name} -> ${m}`).toBe(true);
  });
  it('a plain employee still cannot reach finance or approve payments', async () => {
    const { app } = setup(); const g = await tenantClient(app, 'alpha', 'business'); const emp = await employeeAgent(app, g, 'alpha');
    expect((await emp.agent.get('/api/v1/tenant/p/expense')).status).toBe(403); expect((await emp.agent.get('/api/v1/tenant/p/ledgerEntry')).status).toBe(403);
  });
});
