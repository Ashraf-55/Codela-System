import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createDb, seedPlatform } from '@codela/db';
import { createApp } from '../src/app';
import { tenantClient, type TC } from './_helpers';

// Phase 10 (plan 14.2 / 7.10): Build: one stock ledger, one cost path (subcontractors, equipment, budget vs actual), one request path,
// site reports and handover, the client portal and the crew attendance of a day.
const PW = 'Str0ng-Pass!1';
function app0() { const db = createDb(':memory:'); seedPlatform(db); return createApp({ db, secureCookies: false, authRateLimitMax: 1000, publicFormRateLimitMax: 1000, globalRateLimitMax: 1_000_000, rootDomain: 'codela.test', portalEmailVerification: false }); }
const data = async (o: TC, e: string, id: string) => (await o.get(e, id)).body.data.data;
async function base(o: TC) {
  const cl = (await o.create('client', { name: 'Owner Co', phone: '01011112222', email: 'owner@x.test' })).body.data;
  const pj = (await o.create('project', { name: 'Villa', clientId: cl.id, status: 'active' })).body.data;
  return { cl, pj };
}

describe('Build phase 10 (plan 14.2)', () => {
  it('one stock ledger: receipts, issues and transfers between warehouses are material movements; balances per warehouse', async () => {
    const app = app0(); const o = await tenantClient(app, 'bld-one', 'construction'); const { pj } = await base(o);
    const wa = (await o.create('warehouse', { name: 'Main' })).body.data, wb = (await o.create('warehouse', { name: 'Site store' })).body.data;
    const m = (await o.create('material', { sku: 'CEM', name: 'Cement', unit: 'bag', cost: 9000 })).body.data;
    const mv = (b: object) => o.create('materialMovement', { materialId: m.id, ...b });
    expect((await mv({ type: 'in', qty: 10, warehouseId: wa.id })).status).toBe(201);
    expect((await mv({ type: 'transfer', qty: 4, warehouseId: wa.id })).body.error.code).toBe('VALIDATION_ERROR');                 // where to?
    expect((await mv({ type: 'transfer', qty: 4, warehouseId: wa.id, toWarehouseId: wa.id })).body.error.code).toBe('VALIDATION_ERROR');
    expect((await mv({ type: 'transfer', qty: 11, warehouseId: wa.id, toWarehouseId: wb.id })).body.error.code).toBe('INSUFFICIENT_STOCK');
    expect((await mv({ type: 'in', qty: 1, warehouseId: wa.id, toWarehouseId: wb.id })).body.error.code).toBe('VALIDATION_ERROR');  // a target is only for transfers
    expect((await mv({ type: 'transfer', qty: 4, warehouseId: wa.id, toWarehouseId: wb.id, projectId: pj.id })).status).toBe(201);
    let mat = await data(o, 'material', m.id); expect(mat.stock).toBe(10);                                                             // a transfer never changes the company total
    expect(mat.balances).toEqual([{ warehouseId: wa.id, qty: 6 }, { warehouseId: wb.id, qty: 4 }]);
    expect((await mv({ type: 'out', qty: 3, warehouseId: wb.id, projectId: pj.id })).status).toBe(201);                             // issued from the site store
    mat = await data(o, 'material', m.id); expect(mat.stock).toBe(7); expect(mat.balances).toEqual([{ warehouseId: wa.id, qty: 6 }, { warehouseId: wb.id, qty: 1 }]);
    expect((await data(o, 'project', pj.id)).actualCost).toBe(27000);
    expect((await o.create('materialTransfer', { materialId: m.id, fromWarehouseId: wa.id, toWarehouseId: wb.id, qty: 1 })).status).toBe(405); // the older screen is read-only now
    const t = (await o.list('materialMovement', '?type=transfer')).body.data; expect(t).toHaveLength(1); expect(t[0].data.projectId).toBeUndefined();
  });

  it('one cost path: subcontractors and equipment are paid through project expenses; budget against actual per category', async () => {
    const app = app0(); const o = await tenantClient(app, 'bld-two', 'construction'); const { pj } = await base(o);
    const mat = (await o.create('supplier', { name: 'Cement Co' })).body.data; expect(mat.data.kind).toBe('materials');
    const sub = (await o.create('supplier', { name: 'Tiles Team', kind: 'subcontractor' })).body.data;
    expect((await o.create('subcontract', { projectId: pj.id, supplierId: mat.id, scope: 'Tiling', value: 100000 })).body.error.code).toBe('VALIDATION_ERROR');
    const sc = (await o.create('subcontract', { projectId: pj.id, supplierId: sub.id, scope: 'Tiling', value: 100000, status: 'active' })).body.data;
    expect(sc.data).toMatchObject({ status: 'draft', paidAmount: 0, remaining: 100000 });
    const pay = (amount: number) => o.create('expense', { projectId: pj.id, category: 'other', amount, date: '2030-01-10', subcontractId: sc.id });
    expect((await pay(1000)).body.error.code).toBe('SUBCONTRACT_NOT_ACTIVE');
    expect((await o.patch('subcontract', sc.id, { status: 'active' })).status).toBe(200);
    expect((await o.patch('subcontract', sc.id, { value: 5 })).body.error.code).toBe('LOCKED');
    const e1 = (await pay(60000)).body.data; expect(e1.data).toMatchObject({ category: 'subcontract', source: 'subcontract', supplierId: sub.id });
    expect((await pay(40001)).body.error.code).toBe('OVERPAYMENT');
    expect(await data(o, 'subcontract', sc.id)).toMatchObject({ paidAmount: 60000, remaining: 40000 });

    const eq = (await o.create('equipment', { name: 'Mixer', ownership: 'rented', dailyCost: 15000 })).body.data;
    const use = (await o.create('equipmentLog', { equipmentId: eq.id, projectId: pj.id, date: '2030-01-11', days: 3 })).body.data; expect(use.data.cost).toBe(45000);
    expect(await data(o, 'equipment', eq.id)).toMatchObject({ status: 'on_site', projectId: pj.id });
    await o.patch('equipment', eq.id, { status: 'maintenance' }); expect((await o.create('equipmentLog', { equipmentId: eq.id, projectId: pj.id, date: '2030-01-12' })).body.error.code).toBe('EQUIPMENT_UNAVAILABLE');

    await o.create('budgetLine', { projectId: pj.id, category: 'subcontract', amount: 80000 }); await o.create('budgetLine', { projectId: pj.id, category: 'labor', amount: 20000 });
    const p = await data(o, 'project', pj.id); expect(p).toMatchObject({ actualCost: 105000, budget: 100000, overBudget: true });
    expect(p.costBreakdown).toEqual([{ category: 'labor', budget: 20000, actual: 0, remaining: 20000 }, { category: 'subcontract', budget: 80000, actual: 60000, remaining: 20000 }, { category: 'equipment', budget: 0, actual: 45000, remaining: -45000 }]);
  });

  it('one request path: website quote, inspection and question share one inbox; a request becomes a quotation, then a project', async () => {
    const app = app0(); const o = await tenantClient(app, 'bld-three', 'construction'); const h = 'bld-three.codela.test';
    const form = (key: string, b: object) => request(app).post(`/api/v1/public/forms/${key}`).set('Host', h).send(b);
    expect((await form('inquiry', { name: 'Mona', phone: '01022223333', message: 'Do you build villas?' })).status).toBe(201);
    expect((await form('inspection', { name: 'Mona', phone: '01022223333', projectType: 'Villa', location: 'Zayed', preferredDate: '2030-02-01' })).status).toBe(201);
    const rows = (await o.list('quoteRequest')).body.data as { id: string; data: Record<string, unknown> }[]; expect(rows.map((r) => r.data.kind).sort()).toEqual(['inquiry', 'inspection']);
    expect((await o.list('inquiry')).body.data).toHaveLength(0);
    const insp = rows.find((r) => r.data.kind === 'inspection')!; const q = rows.find((r) => r.data.kind === 'inquiry')!;
    const conv = await o.post(`/api/v1/tenant/build/quote-requests/${insp.id}/convert`); expect(conv.status).toBe(200);
    expect(conv.body.data.prefill).toMatchObject({ requestId: insp.id, title: 'Villa — Zayed' });
    const again = await o.post(`/api/v1/tenant/build/quote-requests/${q.id}/convert`); expect(again.body.data.clientId).toBe(conv.body.data.clientId); // same phone, same client
    expect((await o.list('client')).body.data).toHaveLength(1);
    const qt = (await o.create('quotation', { ...conv.body.data.prefill, lines: [{ desc: 'Villa shell', qty: 1, unitPrice: 5_000_000 }] })).body.data;
    expect(await data(o, 'quoteRequest', insp.id)).toMatchObject({ status: 'quoted', quotationId: qt.id, clientId: conv.body.data.clientId });
    expect((await o.post(`/api/v1/tenant/build/quote-requests/${insp.id}/convert`)).status).toBe(409);
    await o.patch('quotation', qt.id, { status: 'sent' }); await o.patch('quotation', qt.id, { status: 'accepted' });
    expect((await data(o, 'quoteRequest', insp.id)).status).toBe('won'); expect((await data(o, 'quotation', qt.id)).projectId).toBeTruthy();
    const other = await tenantClient(app, 'bld-other', 'construction'); expect((await other.post(`/api/v1/tenant/build/quote-requests/${q.id}/convert`)).status).toBe(404); // tenant isolation
  });

  it('site reports and handover; the client portal shows progress, submitted claims, shared photos and invoices only', async () => {
    const app = app0(); const o = await tenantClient(app, 'bld-four', 'construction'); const { cl, pj } = await base(o);
    const other = (await o.create('client', { name: 'Someone else', email: 'else@x.test' })).body.data; await o.create('project', { name: 'Not mine', clientId: other.id, status: 'active' });
    const r1 = (await o.create('siteReport', { projectId: pj.id, date: '2030-01-05', notes: 'Columns poured', photos: [{ url: 'https://cdn.x.test/c.jpg', caption: 'Columns' }] })).body.data; expect(r1.data.clientId).toBe(cl.id);
    await o.create('siteReport', { projectId: pj.id, date: '2030-01-06', notes: 'Internal: crane issue', visibleToClient: false });
    const ct = (await o.create('contract', { projectId: pj.id, title: 'Main', value: 1_000_000 })).body.data; await o.patch('contract', ct.id, { status: 'active' });
    const k1 = (await o.create('progressClaim', { projectId: pj.id, contractId: ct.id, periodTo: '2030-01-31', cumulativeValue: 100_000 })).body.data;
    for (const st of ['submitted', 'approved']) await o.patch('progressClaim', k1.id, { status: st });
    await o.create('progressClaim', { projectId: pj.id, contractId: ct.id, periodTo: '2030-02-28', cumulativeValue: 300_000 }); // a draft: never shown

    const agent = request.agent(app); let csrf = '';
    const call = (m: 'get' | 'post', u: string, b?: object) => { const r = agent[m](`/api/v1/public/portal${u}`).set('Host', 'bld-four.codela.test'); if (m !== 'get') r.set('x-csrf-token', csrf); return b ? r.send(b) : r; };
    const reg = await call('post', '/register', { name: 'Owner', email: 'owner@x.test', password: PW }); expect(reg.status).toBe(201); csrf = reg.body.data.csrfToken;
    const my = (await call('get', '/my')).body.data; expect(my.supported).toBe(true); expect(my.person.id).toBe(cl.id);
    expect(my.items.project.map((p: { name: string }) => p.name)).toEqual(['Villa']);
    expect(my.items.progressClaim).toHaveLength(1); expect(my.items.progressClaim[0]).toMatchObject({ no: 1, status: 'approved', netAmount: 100_000 });
    expect(my.items.siteReport).toHaveLength(1); expect(my.items.siteReport[0]).toMatchObject({ notes: 'Columns poured', photos: [{ url: 'https://cdn.x.test/c.jpg', caption: 'Columns' }] });
    expect(JSON.stringify(my)).not.toMatch(/crane|actualCost|budget/);
    const pays = (await call('get', '/payments')).body.data; expect(pays.rows).toHaveLength(1); expect(pays.rows[0]).toMatchObject({ kind: 'invoice', total: 100_000, paid: 0, balance: 100_000 });

    await o.patch('project', pj.id, { status: 'completed' }); expect((await data(o, 'project', pj.id)).handoverDate).toMatch(/^\d{4}-\d{2}-\d{2}$/); // handing over is recorded
    expect((await call('get', '/my')).body.data.items.project[0].handoverDate).toBeTruthy();
  });

  it('crew attendance of a day: assigned workers first; one save books every line; a worker already recorded is reported', async () => {
    const app = app0(); const o = await tenantClient(app, 'bld-five', 'construction'); const { pj } = await base(o);
    const w1 = (await o.create('worker', { name: 'Ragab', dailyRate: 40000 })).body.data, w2 = (await o.create('worker', { name: 'Adel', dailyRate: 32000 })).body.data;
    await o.create('worker', { name: 'Gone', dailyRate: 1, active: false });
    await o.create('assignment', { workerId: w2.id, projectId: pj.id, startDate: '2030-01-01', endDate: '2030-01-31' });
    const day = await o.agent.get(`/api/v1/tenant/build/attendance?projectId=${pj.id}&date=2030-01-10`); expect(day.status).toBe(200);
    expect(day.body.data.workers.map((w: { name: string; assigned: boolean }) => [w.name, w.assigned])).toEqual([['Adel', true], ['Ragab', false]]);
    const save = await o.post('/api/v1/tenant/build/attendance', { projectId: pj.id, date: '2030-01-10', entries: [{ workerId: w1.id, hours: 8 }, { workerId: w2.id, hours: 4 }] });
    expect(save.status).toBe(201); expect(save.body.data.saved).toHaveLength(2);
    expect((await data(o, 'project', pj.id)).actualCost).toBe(40000 + 16000);
    const again = await o.post('/api/v1/tenant/build/attendance', { projectId: pj.id, date: '2030-01-10', entries: [{ workerId: w1.id, hours: 8 }] });
    expect(again.status).toBe(200); expect(again.body.data.saved).toHaveLength(0); expect(again.body.data.failed[0].workerId).toBe(w1.id);
    const after = (await o.agent.get(`/api/v1/tenant/build/attendance?projectId=${pj.id}&date=2030-01-10`)).body.data.workers; expect(after.every((w: { logged: unknown }) => w.logged)).toBe(true);
  });
});
