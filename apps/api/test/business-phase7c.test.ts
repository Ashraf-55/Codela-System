import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createDb, seedPlatform, rawGet } from '@codela/db';
import { createApp } from '../src/app';
import { groupOf } from '../src/products/groups';
import { TEMPLATES } from '../src/templates';
import { setup, tenantClient, employeeAgent, type TC } from './_helpers';

// Phase 7, step 5 (plan 7.7): service packages, client contracts, production & marketing, and the Business client portal.
const PW = 'Str0ng-Pass!1';
function portalApp() {
  const db = createDb(':memory:'); seedPlatform(db);
  return createApp({ db, secureCookies: false, authRateLimitMax: 1000, publicFormRateLimitMax: 1000, globalRateLimitMax: 1_000_000, rootDomain: 'codela.test', portalEmailVerification: false });
}
async function client(app: ReturnType<typeof createApp>, slug: string, name: string, email: string) {
  const agent = request.agent(app); let csrf = '';
  const call = (m: 'get' | 'post', u: string, b?: object) => { const r = agent[m](`/api/v1/public/portal${u}`).set('Host', `${slug}.codela.test`); if (m !== 'get') r.set('x-csrf-token', csrf); return b ? r.send(b) : r; };
  const reg = await call('post', '/register', { name, email, password: PW }); expect(reg.status).toBe(201); csrf = reg.body.data.csrfToken; return call;
}
async function base(g: TC) {
  const cust = (await g.create('customer', { name: 'Acme', email: 'acme@x.test', phone: '01001234567' })).body.data; const other = (await g.create('customer', { name: 'Other', email: 'other@x.test' })).body.data;
  const des = (await g.create('employee', { name: 'Designer', email: 'emp@alpha.test' })).body.data; const pr = (await g.create('project', { name: 'Brand', customerId: cust.id, status: 'active', budget: 100000 })).body.data;
  return { cust, other, des, pr };
}
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

describe('contracts and service packages', () => {
  it('a contract can start from a quotation or a package, is frozen once sent, and is signed once', async () => {
    const g = await tenantClient(setup().app, 'alpha', 'business'); const x = await base(g);
    const q = (await g.create('quotation', { customerId: x.cust.id, title: 'Brand identity', lines: [{ description: 'Logo', qty: 1, unitPrice: 500000 }], taxBp: 1400 })).body.data;
    expect((await g.create('contract', { customerId: x.other.id, quotationId: q.id })).status).toBe(400); // another client's offer
    expect((await g.create('contract', { customerId: x.cust.id })).status).toBe(400); // no title or value
    const c = (await g.create('contract', { customerId: x.cust.id, quotationId: q.id, projectId: x.pr.id, terms: 'Two revisions included.' })).body.data;
    expect(c.data).toMatchObject({ title: 'Brand identity', value: 570000, status: 'draft' }); expect(c.code).toMatch(/^CT-/);
    const pk = (await g.create('servicePackage', { name: 'Social media - monthly', price: 800000, billing: 'monthly', includes: '12 posts' })).body.data;
    expect((await g.create('contract', { customerId: x.cust.id, packageId: pk.id })).body.data.data).toMatchObject({ title: 'Social media - monthly', value: 800000, billing: 'monthly' });
    expect((await g.patch('contract', c.id, { status: 'signed' })).body.error.code).toBe('INVALID_TRANSITION'); // must be sent first
    expect((await g.patch('contract', c.id, { status: 'sent' })).status).toBe(200);
    expect((await g.patch('contract', c.id, { value: 1 })).body.error.code).toBe('LOCKED');
    const s = await g.patch('contract', c.id, { status: 'signed', signedBy: 'Mr. Acme' }); expect(s.status).toBe(200); expect(s.body.data.data).toMatchObject({ status: 'signed', signedBy: 'Mr. Acme' }); expect(s.body.data.data.signedAt).toBeTruthy();
    expect((await g.patch('contract', c.id, { signedBy: 'Someone else' })).body.data.data.signedBy).toBe('Mr. Acme'); // the signature cannot be rewritten
    expect((await g.del('contract', c.id)).status).not.toBe(200);
  });
  it('prints the contract with the text escaped, only for people who can read contracts', async () => {
    const { app } = setup(); const g = await tenantClient(app, 'alpha', 'business'); const x = await base(g);
    const c = (await g.create('contract', { customerId: x.cust.id, title: 'Deal <script>alert(1)</script>', value: 100000, terms: 'Pay in 30 days' })).body.data;
    const page = await g.agent.get(`/api/v1/tenant/business/contract/${c.id}`); expect(page.status).toBe(200); expect(page.text).toContain('&lt;script&gt;'); expect(page.text).not.toContain('<script>alert'); expect(page.text).toContain('Pay in 30 days');
    const emp = await employeeAgent(app, g, 'alpha'); expect((await emp.agent.get(`/api/v1/tenant/business/contract/${c.id}`)).status).toBe(403);
  });
  it('packages show on the public website when active, and services can name their industry', async () => {
    const { app } = setup(); const g = await tenantClient(app, 'alpha', 'business');
    const ind = (await g.create('industry', { name: 'Retail' })).body.data; expect((await g.create('service', { name: 'Branding', industryId: ind.id })).status).toBe(201);
    await g.create('servicePackage', { name: 'Starter', price: 100000 }); await g.create('servicePackage', { name: 'Hidden', price: 1, active: false });
    const pub = await request(app).get('/api/v1/public/catalog/servicePackage').set('Host', 'alpha.codela.test'); expect(pub.status).toBe(200);
    expect(pub.body.data.map((r: { name?: string; data?: { name: string } }) => r.name ?? r.data?.name)).toEqual(['Starter']);
  });
});

describe('production & marketing', () => {
  it('content moves new -> in progress -> review -> client -> approved -> published, the plan counts it, and the client is told', async () => {
    const { app, db } = setup(); const g = await tenantClient(app, 'alpha', 'business'); const x = await base(g);
    const plan = (await g.create('contentPlan', { customerId: x.cust.id, title: 'January', startDate: day(0), endDate: day(30) })).body.data;
    expect((await g.create('contentItem', { planId: plan.id, customerId: x.other.id, title: 'x', platform: 'instagram', publishDate: day(3) })).status).toBe(400); // plan of another client
    const it1 = (await g.create('contentItem', { planId: plan.id, title: 'Launch reel', platform: 'instagram', format: 'reel', publishDate: day(3), designerId: x.des.id })).body.data;
    expect(it1.data).toMatchObject({ status: 'new', customerId: x.cust.id }); expect((await g.get('contentPlan', plan.id)).body.data.data.itemCount).toBe(1);
    expect((await g.patch('contentItem', it1.id, { status: 'approved' })).body.error.code).toBe('INVALID_TRANSITION');
    await g.patch('contentItem', it1.id, { status: 'in_progress' }); await g.patch('contentItem', it1.id, { status: 'internal_review' });
    expect((await g.patch('contentItem', it1.id, { status: 'client_review' })).status).toBe(400); // nothing to show yet
    expect((await g.patch('contentItem', it1.id, { status: 'client_review', finalUrl: 'https://cdn.example.com/reel.mp4' })).status).toBe(200);
    const mails = (await rawGet(db, sql`select count(*) c from notification_outbox where to_addr = 'acme@x.test' and template = 'status_update'`)) as { c: number }; expect(mails.c).toBeGreaterThan(0);
    await g.patch('contentItem', it1.id, { status: 'approved' }); const pub = await g.patch('contentItem', it1.id, { status: 'published' }); expect(pub.body.data.data.publishedAt).toBeTruthy();
    expect((await g.get('contentPlan', plan.id)).body.data.data).toMatchObject({ itemCount: 1, approvedCount: 1, publishedCount: 1 });
    expect((await g.patch('contentItem', it1.id, { title: 'changed' })).status).toBe(409); expect((await g.del('contentItem', it1.id)).status).not.toBe(200);
    const draft = (await g.create('contentItem', { customerId: x.cust.id, title: 'Story', platform: 'facebook', publishDate: day(5) })).body.data; expect((await g.del('contentItem', draft.id)).status).toBe(200);
  });
  it('campaign results are sane and running spend is on the dashboard; a photographer is never booked twice at once', async () => {
    const g = await tenantClient(setup().app, 'alpha', 'business'); const x = await base(g);
    expect((await g.create('campaign', { name: 'C', platform: 'facebook', budget: 100000, startDate: day(0), impressions: 10, clicks: 50 })).status).toBe(400);
    expect((await g.create('campaign', { name: 'C', platform: 'facebook', budget: 100000, startDate: day(5), endDate: day(1) })).status).toBe(400);
    const cm = (await g.create('campaign', { name: 'Ramadan', customerId: x.cust.id, platform: 'facebook', budget: 500000, spent: 120000, startDate: day(0), status: 'running', impressions: 50000, clicks: 900, leads: 40 })).body.data; expect(cm.code).toMatch(/^CM-/);
    expect((await g.kpis()).campaignSpend).toBe(120000);
    expect((await g.create('shootRequest', { title: 'Product shoot', customerId: x.cust.id, status: 'scheduled' })).status).toBe(400);
    const sh = { title: 'Shoot', customerId: x.cust.id, date: day(2), time: '10:00', photographerId: x.des.id, status: 'scheduled' };
    expect((await g.create('shootRequest', sh)).status).toBe(201); expect((await g.create('shootRequest', sh)).body.error.code).toBe('SLOT_TAKEN');
    expect((await g.create('shootRequest', { ...sh, time: '14:00' })).status).toBe(201);
  });
  it('a plain employee sees and edits only the content they are responsible for and cannot approve it', async () => {
    const { app } = setup(); const g = await tenantClient(app, 'alpha', 'business'); const x = await base(g); const emp = await employeeAgent(app, g, 'alpha');
    const mine = (await g.create('contentItem', { customerId: x.cust.id, title: 'Mine', platform: 'instagram', publishDate: day(1), designerId: x.des.id })).body.data; await g.create('contentItem', { customerId: x.cust.id, title: 'Not mine', platform: 'instagram', publishDate: day(1) });
    const list = (await emp.agent.get('/api/v1/tenant/p/contentItem')).body.data; expect(list.map((r: { data: { title: string } }) => r.data.title)).toEqual(['Mine']);
    const patch = (b: object) => emp.agent.patch(`/api/v1/tenant/p/contentItem/${mine.id}`).set('x-csrf-token', emp.csrf).send(b);
    expect((await patch({ status: 'in_progress' })).status).toBe(200); expect((await patch({ status: 'internal_review' })).status).toBe(200); expect((await patch({ status: 'approved' })).status).toBe(403);
  });
  it('the new screens live in the Business sections', () => {
    for (const k of ['contentPlan', 'contentItem', 'campaign', 'socialAccount', 'shootRequest']) expect(groupOf('business', k)).toBe('production');
    expect(groupOf('business', 'contract')).toBe('sales'); expect(groupOf('business', 'servicePackage')).toBe('projects'); expect(groupOf('business', 'industry')).toBe('projects');
  });
});

describe('business client portal', () => {
  it('the client sees only their own work, decides on deliverables and content, signs, accepts and talks to the company', async () => {
    const app = portalApp(); const g = await tenantClient(app, 'acme', 'business'); const x = await base(g);
    await g.create('projectCost', { projectId: x.pr.id, amount: 5000, note: 'internal freelancer' });
    const st = (await g.create('projectStage', { projectId: x.pr.id, name: 'Design', position: 1 })).body.data;
    await g.create('deliverable', { projectId: x.pr.id, stageId: st.id, title: 'Internal draft' }); const dv = (await g.create('deliverable', { projectId: x.pr.id, stageId: st.id, title: 'Logo v1', status: 'submitted', fileUrl: 'https://cdn.example.com/logo.png' })).body.data;
    const ci = (await g.create('contentItem', { customerId: x.cust.id, title: 'Post 1', platform: 'instagram', publishDate: day(2) })).body.data;
    for (const s of ['in_progress', 'internal_review']) await g.patch('contentItem', ci.id, { status: s }); await g.patch('contentItem', ci.id, { status: 'client_review', finalUrl: 'https://cdn.example.com/p1.png' });
    const ct = (await g.create('contract', { customerId: x.cust.id, title: 'Retainer', value: 900000, terms: 'Monthly' })).body.data; await g.patch('contract', ct.id, { status: 'sent' });
    const deal = (await g.create('deal', { customerId: x.cust.id, title: 'Retainer deal', value: 900000 })).body.data;
    const qt = (await g.create('quotation', { customerId: x.cust.id, dealId: deal.id, title: 'Video', validUntil: day(10), lines: [{ description: 'Video', qty: 1, unitPrice: 300000 }] })).body.data; await g.patch('quotation', qt.id, { status: 'sent' });
    const otherPr = (await g.create('project', { name: 'Secret', customerId: x.other.id })).body.data; const otherDv = (await g.create('deliverable', { projectId: otherPr.id, title: 'Theirs', status: 'submitted' })).body.data;

    const me = await client(app, 'acme', 'Acme', 'acme@x.test');
    const ov = (await me('get', '/business')).body.data; expect(ov.projects.map((p: { name: string }) => p.name)).toEqual(['Brand']);
    expect(ov.projects[0].deliverables.map((d: { title: string }) => d.title)).toEqual(['Logo v1']); // drafts stay internal
    expect(JSON.stringify(ov)).not.toMatch(/internal freelancer|"spent"|"budget"/); expect(ov.content).toHaveLength(1); expect(ov.contracts).toHaveLength(1); expect(ov.quotations).toHaveLength(1);
    expect((await me('post', `/business/deliverables/${otherDv.id}`, { decision: 'approve' })).status).toBe(404); // not theirs
    expect((await me('post', `/business/deliverables/${dv.id}`, { decision: 'changes' })).status).toBe(400); // say what to change
    const dec = await me('post', `/business/deliverables/${dv.id}`, { decision: 'changes', note: 'Bigger logo please' }); expect(dec.status).toBe(200); expect(dec.body.data).toMatchObject({ status: 'rejected', clientNote: 'Bigger logo please' });
    expect((await me('post', `/business/content/${ci.id}`, { decision: 'approve' })).body.data.status).toBe('approved'); expect((await me('post', `/business/content/${ci.id}`, { decision: 'approve' })).body.error.code).toBe('NOT_WAITING');
    expect((await me('post', `/business/contracts/${ct.id}/sign`, { name: 'Ahmed Acme' })).status).toBe(400); // must tick "I agree"
    const sg = await me('post', `/business/contracts/${ct.id}/sign`, { name: 'Ahmed Acme', agree: true }); expect(sg.body.data).toMatchObject({ status: 'signed', signedBy: 'Ahmed Acme' });
    expect((await me('post', `/business/quotations/${qt.id}`, { decision: 'accept' })).body.data.status).toBe('accepted'); expect((await g.get('deal', deal.id)).body.data.data.stage).toBe('won');
    expect((await me('post', '/business/messages', { body: 'When is the next meeting?', projectId: x.pr.id })).status).toBe(201);
    expect((await me('post', '/business/messages', { body: 'x', projectId: otherPr.id })).status).toBe(404);
    await g.create('clientMessage', { customerId: x.cust.id, body: 'Tomorrow at 10' });
    const msgs = (await me('get', '/business')).body.data.messages; expect(msgs.map((m: { direction: string }) => m.direction).sort()).toEqual(['in', 'out']);
    const pays = (await me('get', '/payments')).body.data; expect(pays.supported).toBe(true);
    const notes = (await g.agent.get('/api/v1/tenant/notifications')).body.data as { title: string }[]; expect(notes.some((n) => /signed by the client/.test(n.title))).toBe(true);
  });
  it('a portal account with no matching client sees nothing and cannot act', async () => {
    const app = portalApp(); await tenantClient(app, 'acme', 'business'); const me = await client(app, 'acme', 'Nobody', 'nobody@x.test');
    expect((await me('get', '/business')).status).toBe(404); expect((await me('post', '/business/messages', { body: 'hi' })).status).toBe(404);
  });

  it('the client e-mail names the record and states the status in words, in both languages', () => {
    const m = TEMPLATES.status_update({ code: 'CN-0002', title: 'Ramadan ad', status: 'client_review' });
    expect(m.subject).toBe('Ramadan ad (CN-0002) — بانتظار موافقة العميل / Waiting for the client');
    expect(m.body).toContain('Status of Ramadan ad (CN-0002) is now: Waiting for the client.'); expect(m.body).toContain('بانتظار موافقة العميل');
    expect(TEMPLATES.status_update({ code: 'X-1', status: 'odd_value' }).subject).toBe('X-1 — odd_value / odd_value'); // unknown status: shown as given, never "undefined"
  });
});
