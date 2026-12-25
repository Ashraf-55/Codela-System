import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { platformSettings } from '@codela/db';
import { setup, tenantClient, type TC } from './_helpers';

// Auto gaps (plan 7.3): selling while offline (catalog copy + queued sales sent once) and Egyptian e-invoicing (ETA).
let ctx: ReturnType<typeof setup>;
beforeEach(() => { ctx = setup(); });
afterEach(() => { vi.unstubAllGlobals(); delete process.env.SECRETS_KEY; delete process.env.ETA_SIGNER_URL; });
const shop = (slug = 'alpha') => tenantClient(ctx.app, slug, 'automotive');
const E = '/api/v1/tenant/auto/eta';

async function stocked(g: TC) {
  const part = (await g.create('sparePart', { sku: 'OF-1', name: 'فلتر زيت', price: 10000, cost: 6000, etaCode: 'EG-123456789-OF1' })).body.data;
  await g.create('partMovement', { partId: part.id, type: 'in', qty: 10, reason: 'opening' });
  await g.create('partBarcode', { partId: part.id, code: '6221000000017' });
  return part;
}
const profile = { companyName: 'ورشة الأمل', rin: '123456789', activityCode: '4520', governate: 'القاهرة', regionCity: 'مدينة نصر', street: 'شارع مكرم عبيد', buildingNumber: '12', defaultItemCode: 'EG-123456789-GEN', clientId: 'client-abc' };

describe('offline counter', () => {
  it('the catalog carries every active part with its barcodes, so the counter can scan without a connection', async () => {
    const g = await shop(); const p = await stocked(g); await g.create('sparePart', { sku: 'X-OFF', name: 'Old', price: 100, active: false });
    const r = await g.agent.get('/api/v1/tenant/auto/catalog'); expect(r.status).toBe(200);
    expect(r.body.data).toHaveLength(1); expect(r.body.data[0]).toMatchObject({ id: p.id, sku: 'OF-1', stock: 10, codes: ['6221000000017'] });
  });
  it('a sale made offline is recorded once with the time it was made, even when the device sends it twice', async () => {
    const g = await shop(); const p = await stocked(g); const at = new Date(Date.now() - 3_600_000).toISOString();
    const body = { idempotencyKey: 'dev1-0001', offlineAt: at, lines: [{ partId: p.id, qty: 2 }], payments: [{ method: 'cash', amount: 20000 }] };
    const a = await g.create('sale', body); expect(a.status).toBe(201); expect(a.body.data.data.offlineAt).toBe(at);
    const b = await g.create('sale', body); expect(b.status).toBe(409); expect(b.body.error.code).toBe('CONFLICT'); // the queue drops it as already sent
    expect((await g.get('sparePart', p.id)).body.data.data.stock).toBe(8);
    const old = await g.create('sale', { ...body, idempotencyKey: 'dev1-0002', offlineAt: new Date(Date.now() - 20 * 86_400_000).toISOString() }); expect(old.status).toBe(400);
  });
  it('stock sold elsewhere meanwhile is still protected when the queued sale arrives', async () => {
    const g = await shop(); const p = await stocked(g);
    expect((await g.create('sale', { lines: [{ partId: p.id, qty: 9 }], payments: [{ method: 'cash', amount: 90000 }] })).status).toBe(201);
    const late = await g.create('sale', { idempotencyKey: 'dev1-0003', offlineAt: new Date().toISOString(), lines: [{ partId: p.id, qty: 2 }], payments: [{ method: 'cash', amount: 20000 }] });
    expect(late.status).toBe(409); expect(late.body.error.code).toBe('INSUFFICIENT_STOCK');
  });
});

describe('e-invoice (ETA)', () => {
  it('the registration checks the tax number and activity code, and only one is kept', async () => {
    const g = await shop();
    expect((await g.create('etaProfile', { ...profile, rin: '12345' })).status).toBe(400);
    expect((await g.create('etaProfile', { ...profile, activityCode: '45' })).status).toBe(400);
    expect((await g.create('etaProfile', profile)).status).toBe(201);
    expect((await g.create('etaProfile', profile)).status).toBe(409);
  });
  it('builds the document from a sale: lines, spread discount, 14% VAT and totals that add up', async () => {
    const g = await shop(); const p = await stocked(g); await g.create('etaProfile', profile);
    const c = (await g.create('customer', { name: 'شركة النقل', phone: '01001234567', taxId: '987654321', address: 'العباسية' })).body.data;
    const s = (await g.create('sale', { customerId: c.id, taxBp: 1400, discount: 2000, lines: [{ partId: p.id, qty: 2 }], payments: [{ method: 'cash', amount: 20520 }] })).body.data;
    const r = await g.agent.get(`${E}/document?entity=sale&id=${s.id}`); expect(r.status).toBe(200);
    const { document: d, issues } = r.body.data; expect(issues).toEqual([]);
    expect(d).toMatchObject({ documentType: 'I', documentTypeVersion: '0.9', internalID: s.code, taxpayerActivityCode: '4520', issuer: { id: '123456789', type: 'B' }, receiver: { type: 'B', id: '987654321' } });
    expect(d.invoiceLines[0]).toMatchObject({ itemCode: 'EG-123456789-OF1', quantity: 2, salesTotal: 200, discount: { amount: 20 }, netTotal: 180, taxableItems: [{ taxType: 'T1', rate: 14, amount: 25.2 }], total: 205.2 });
    expect(d).toMatchObject({ totalSalesAmount: 200, totalDiscountAmount: 20, netAmount: 180, totalAmount: 205.2 });
    expect(Math.round(d.totalAmount * 100)).toBe(s.data.total);
  });
  it('lists what is missing instead of sending a document the Tax Authority would refuse', async () => {
    const g = await shop(); const p = await stocked(g);
    const s = (await g.create('sale', { lines: [{ partId: p.id, qty: 1 }], payments: [{ method: 'cash', amount: 10000 }] })).body.data;
    const r = await g.agent.get(`${E}/document?entity=sale&id=${s.id}`); expect(r.body.data.issues.map((i: { field: string }) => i.field)).toContain('profile');
    const sub = await g.post(`${E}/submit`, { entity: 'sale', id: s.id }); expect(sub.status).toBe(422); expect(sub.body.error.fieldMessages.profile.ar).toMatch(/التسجيل/);
  });
  it('the client secret is stored encrypted, never returned, and only with a server key', async () => {
    const g = await shop(); await g.create('etaProfile', profile);
    expect((await g.agent.put(`${E}/credentials`).set('x-csrf-token', g.csrf).send({ clientSecret: 'very-secret-value' })).status).toBe(501);
    process.env.SECRETS_KEY = 'test-secrets-key-0123456789';
    const ok = await g.agent.put(`${E}/credentials`).set('x-csrf-token', g.csrf).send({ clientSecret: 'very-secret-value' }); expect(ok.status).toBe(200); expect(JSON.stringify(ok.body)).not.toContain('very-secret');
    const rows = (await ctx.db.select().from(platformSettings)); expect(JSON.stringify(rows)).not.toContain('very-secret-value');
    const st = (await g.agent.get(`${E}/status`)).body.data; expect(st).toMatchObject({ profile: true, clientId: true, secret: true, ready: true, environment: 'preprod' }); expect(JSON.stringify(st)).not.toContain('very-secret');
  });
  it('sends a sale, refuses to send it twice, follows its validation, and sends the return as a credit note that points at it', async () => {
    const g = await shop(); const p = await stocked(g); await g.create('etaProfile', profile); process.env.SECRETS_KEY = 'test-secrets-key-0123456789';
    await g.agent.put(`${E}/credentials`).set('x-csrf-token', g.csrf).send({ clientSecret: 'very-secret-value' });
    const s = (await g.create('sale', { taxBp: 1400, lines: [{ partId: p.id, qty: 2 }], payments: [{ method: 'cash', amount: 22800 }] })).body.data;
    const sent: { url: string; body: string }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      sent.push({ url, body: String(init?.body ?? '') }); const json = (o: unknown) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } });
      if (url.endsWith('/connect/token')) return json({ access_token: 'tok-1' });
      if (url.endsWith('/documentsubmissions')) { const doc = JSON.parse(String(init!.body)).documents[0]; return new Response(JSON.stringify({ submissionId: 'SUB1', acceptedDocuments: [{ uuid: `UUID-${doc.internalID}`, internalId: doc.internalID }], rejectedDocuments: [] }), { status: 202 }); }
      if (url.includes('/documents/')) return json({ status: 'Valid' });
      return new Response('{}', { status: 404 });
    }));
    const r = await g.post(`${E}/submit`, { entity: 'sale', id: s.id }); expect(r.status).toBe(201);
    expect(r.body.data.data).toMatchObject({ status: 'submitted', uuid: `UUID-${s.code}`, submissionId: 'SUB1', docType: 'I', total: 22800 });
    expect(sent[0].url).toBe('https://id.preprod.eta.gov.eg/connect/token'); expect(sent[0].body).toContain('client_id=client-abc'); expect(sent[1].url).toBe('https://api.preprod.invoicing.eta.gov.eg/api/v1.0/documentsubmissions');
    expect((await g.post(`${E}/submit`, { entity: 'sale', id: s.id })).status).toBe(409);
    const ref = await g.post(`${E}/refresh/${r.body.data.id}`); expect(ref.body.data.status).toBe('valid');
    const ret = (await g.create('saleReturn', { saleId: s.id, lines: [{ partId: p.id, qty: 1 }], reason: 'عيب' })).body.data;
    const doc = (await g.agent.get(`${E}/document?entity=saleReturn&id=${ret.id}`)).body.data; expect(doc.issues).toEqual([]);
    expect(doc.document).toMatchObject({ documentType: 'C', references: [`UUID-${s.code}`], totalAmount: 114 });
    expect((await g.post(`${E}/submit`, { entity: 'saleReturn', id: ret.id })).status).toBe(201);
  });
  it('a document the Tax Authority rejects is kept with its reason; production needs the e-signature service', async () => {
    const g = await shop(); const p = await stocked(g); const prof = (await g.create('etaProfile', profile)).body.data; process.env.SECRETS_KEY = 'test-secrets-key-0123456789';
    await g.agent.put(`${E}/credentials`).set('x-csrf-token', g.csrf).send({ clientSecret: 'very-secret-value' });
    const s = (await g.create('sale', { lines: [{ partId: p.id, qty: 1 }], payments: [{ method: 'cash', amount: 10000 }] })).body.data;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/connect/token')) return new Response(JSON.stringify({ access_token: 't' }), { status: 200 });
      const doc = JSON.parse(String(init!.body)).documents[0];
      return new Response(JSON.stringify({ submissionId: 'SUB2', acceptedDocuments: [], rejectedDocuments: [{ internalId: doc.internalID, error: { message: 'Validation Error', details: [{ message: 'Item code is not registered' }] } }] }), { status: 202 });
    }));
    const r = await g.post(`${E}/submit`, { entity: 'sale', id: s.id }); expect(r.status).toBe(422); expect(r.body.data.data).toMatchObject({ status: 'rejected', error: 'Validation Error — Item code is not registered' });
    await g.patch('etaProfile', prof.id, { environment: 'prod' });
    const prod = await g.post(`${E}/submit`, { entity: 'sale', id: s.id }); expect(prod.status).toBe(501); // a rejected one may be sent again, but production needs the signer
    expect((await g.agent.get(`${E}/document?entity=sale&id=${s.id}`)).body.data.document.documentTypeVersion).toBe('1.0');
  });
  it('a workshop invoice becomes one document with its services and parts', async () => {
    const g = await shop(); const p = await stocked(g); await g.create('etaProfile', profile);
    const svc = (await g.create('service', { name: 'تغيير زيت', price: 15000, etaCode: 'EG-123456789-SVC' })).body.data; const cu = (await g.create('customer', { name: 'سامي', phone: '01011112222' })).body.data;
    const v = (await g.create('vehicle', { customerId: cu.id, plate: 'abc 123', make: 'Toyota', model: 'Corolla' })).body.data;
    const wo = (await g.create('workOrder', { vehicleId: v.id, complaint: 'صيانة', services: [{ serviceId: svc.id }], parts: [{ partId: p.id, qty: 1 }], taxBp: 1400 })).body.data;
    for (const st of ['in_progress', 'ready']) expect((await g.patch('workOrder', wo.id, { status: st })).status).toBe(200);
    const inv = (await g.list('invoice', `?workOrderId=${wo.id}`)).body.data[0];
    const d = (await g.agent.get(`${E}/document?entity=invoice&id=${inv.id}`)).body.data; expect(d.issues).toEqual([]);
    expect(d.document.invoiceLines.map((l: { itemCode: string }) => l.itemCode)).toEqual(['EG-123456789-SVC', 'EG-123456789-OF1']);
    expect(Math.round(d.document.totalAmount * 100)).toBe(inv.data.total); expect(d.document.receiver).toMatchObject({ type: 'P', name: 'سامي' });
  });
  it('another company cannot read or send this company\'s documents', async () => {
    const a = await shop('alpha'); const b = await shop('beta'); const p = await stocked(a);
    const s = (await a.create('sale', { lines: [{ partId: p.id, qty: 1 }], payments: [{ method: 'cash', amount: 10000 }] })).body.data;
    expect((await b.agent.get(`${E}/document?entity=sale&id=${s.id}`)).status).toBe(404);
    expect((await b.post(`${E}/submit`, { entity: 'sale', id: s.id })).status).toBe(404);
  });
});
