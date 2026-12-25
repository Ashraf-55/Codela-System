import { afterEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { and, eq } from 'drizzle-orm';
import { auditLogs, automationRules, automationRuns, memberships, notificationOutbox, notifications, plans, records, users, webhookEndpoints } from '@codela/db';
import { PRODUCTS } from '../src/products/registry';
import { runDueDelays } from '../src/automation/delayed';
import { productOf } from '../src/products/routes';
import { saveSettings } from '../src/ai/store';
import { ruleMatches } from '../src/automation/engine';
import type { RecordRow } from '../src/products/framework';
import { employeeAgent, setup, tenantClient, type TC } from './_helpers';
import { getOne, runQuery } from '@codela/db';
import { testGet } from './_db';

// CODELA 2.0 phase 4: automation rules ("when X happens, do Y") on the same record events as the status messages.
const A = '/api/v1/tenant/automations';
type Db = ReturnType<typeof setup>['db'];
// a rule's run is written when its actions are done, so runs it caused are written first: list them by depth (then time) to read the chain in order
const runs = async (db: Db, t: TC) => (await db.select().from(automationRuns).where(eq(automationRuns.tenantId, t.tenantId)).orderBy(automationRuns.depth, automationRuns.createdAt));
const notes = async (db: Db, t: TC) => (await db.select().from(notifications).where(and(eq(notifications.tenantId, t.tenantId), eq(notifications.type, 'automation'))));
const rule = async (t: TC, b: object) => { const r = await t.post(A, { name: 'r', ...b }); expect(r.status, JSON.stringify(r.body)).toBe(201); return r.body.data as { id: string; ownerId: string }; };
async function biz(slug: string) { const { db, app } = setup(); const t = await tenantClient(app, slug, 'business'); return { db, app, t }; }
afterEach(() => { delete process.env.AUTOMATION_RUNS_PER_HOUR; });

describe('automation: trigger matching (pure)', () => {
  const def = PRODUCTS.business.entities.find((e) => e.key === 'deal')!;
  const rec = (data: Record<string, unknown>): RecordRow => ({ id: 'x', tenantId: 't', entityType: 'deal', code: 'D-1', data, createdAt: '', updatedAt: '' });
  it('created / status changed (from, to, any) / field condition that becomes true', () => {
    const created = { trigger: { on: 'created' as const }, conditions: [] };
    expect(ruleMatches(def, created, { action: 'create', record: rec({}) })).toBe(true);
    expect(ruleMatches(def, created, { action: 'update', record: rec({}), previous: rec({}) })).toBe(false);
    const won = { trigger: { on: 'status_changed' as const, field: 'stage', to: 'won' }, conditions: [] };
    expect(ruleMatches(def, won, { action: 'update', record: rec({ stage: 'won' }), previous: rec({ stage: 'proposal' }) })).toBe(true);
    expect(ruleMatches(def, won, { action: 'update', record: rec({ stage: 'won' }), previous: rec({ stage: 'won' }) })).toBe(false); // unchanged
    expect(ruleMatches(def, won, { action: 'update', record: rec({ stage: 'lost' }), previous: rec({ stage: 'proposal' }) })).toBe(false);
    expect(ruleMatches(def, won, { action: 'create', record: rec({ stage: 'won' }) })).toBe(false); // a change needs a before
    const fromQ = { trigger: { on: 'status_changed' as const, field: 'stage', from: 'qualified' }, conditions: [] };
    expect(ruleMatches(def, fromQ, { action: 'update', record: rec({ stage: 'lost' }), previous: rec({ stage: 'qualified' }) })).toBe(true);
    expect(ruleMatches(def, fromQ, { action: 'update', record: rec({ stage: 'lost' }), previous: rec({ stage: 'new' }) })).toBe(false);
    const big = { trigger: { on: 'field_matches' as const }, conditions: [{ field: 'value', op: 'gte' as const, value: 100_000 }] };
    expect(ruleMatches(def, big, { action: 'create', record: rec({ value: 100_000 }) })).toBe(true);
    expect(ruleMatches(def, big, { action: 'update', record: rec({ value: 200_000 }), previous: rec({ value: 150_000 }) })).toBe(false); // already true: no repeat
    expect(ruleMatches(def, big, { action: 'update', record: rec({ value: 200_000 }), previous: rec({ value: 50_000 }) })).toBe(true);
    const withCond = { trigger: { on: 'created' as const }, conditions: [{ field: 'title', op: 'contains' as const, value: 'VIP' }, { field: 'expectedClose', op: 'empty' as const }] };
    expect(ruleMatches(def, withCond, { action: 'create', record: rec({ title: 'a vip deal' }) })).toBe(true);
    expect(ruleMatches(def, withCond, { action: 'create', record: rec({ title: 'a vip deal', expectedClose: '2030-01-01' }) })).toBe(false);
  });
});

describe('automation: actions through the normal paths', () => {
  it('notify the team, with {code}/{title} filled in; the run is logged and audited under the rule owner', async () => {
    const { db, t } = await biz('au1');
    const r = await rule(t, { entity: 'customer', trigger: { on: 'created' }, conditions: [{ field: 'company', op: 'not_empty' }], actions: [{ type: 'notify_team', title: 'New company customer {title}', body: 'Code {code}' }] });
    const c = (await t.create('customer', { name: 'Acme Ltd', company: 'Acme' })).body.data; await t.create('customer', { name: 'Solo' }); // no company: no run
    expect((await notes(db, t)).map((n) => [n.title, n.body])).toEqual([['New company customer Acme Ltd', `Code ${c.code}`]]);
    const rs = (await runs(db, t)); expect(rs.map((x) => [x.ruleId, x.recordId, x.event, x.status, x.depth])).toEqual([[r.id, c.id, 'created', 'ok', 0]]);
    const owner = (await getOne(db.select().from(users).where(eq(users.email, 'o@au1.test'))))!;
    expect((await db.select().from(auditLogs).where(and(eq(auditLogs.tenantId, t.tenantId), eq(auditLogs.action, 'automation.run')))).map((x) => [x.actorId, x.entityId, (x.meta as { ruleId: string }).ruleId])).toEqual([[owner.id, c.id, r.id]]);
  });
  it('set a field when the status changes (only on the chosen move), through the update path', async () => {
    const { db, t } = await biz('au2');
    await rule(t, { entity: 'task', trigger: { on: 'status_changed', field: 'status', from: 'todo', to: 'doing' }, actions: [{ type: 'set_field', field: 'priority', value: 'high' }] });
    const k = (await t.create('task', { title: 'Ship', status: 'todo', priority: 'low' })).body.data;
    expect((await t.patch('task', k.id, { status: 'review' })).body.data.data.priority).toBe('low'); // todo -> review: not the chosen move
    await t.patch('task', k.id, { status: 'todo' });
    const after = await t.patch('task', k.id, { status: 'doing' }); expect(after.status).toBe(200);
    expect(after.body.data.data).toMatchObject({ status: 'doing', priority: 'high' }); // the save answers with the rule's change included
    expect((await runs(db, t)).map((x) => x.status)).toEqual(['ok']);
    expect((await db.select().from(auditLogs).where(and(eq(auditLogs.tenantId, t.tenantId), eq(auditLogs.action, 'record.updated'), eq(auditLogs.entityId, k.id)))).length).toBe(4); // 3 by the user + 1 by the rule
  });
  it('create a record, copying values from the record that triggered it', async () => {
    const { db, t } = await biz('au3');
    await rule(t, { entity: 'deal', trigger: { on: 'status_changed', field: 'stage', to: 'won' }, actions: [{ type: 'create_record', entity: 'task', data: { title: { from: 'title' }, priority: { value: 'high' }, description: { from: '$code' } } }] });
    const c = (await t.create('customer', { name: 'Ali' })).body.data; const d = (await t.create('deal', { customerId: c.id, title: 'Onboard Ali', value: 500, stage: 'proposal' })).body.data;
    await t.patch('deal', d.id, { stage: 'won' });
    const made = (await db.select().from(records).where(and(eq(records.tenantId, t.tenantId), eq(records.entityType, 'task'))));
    expect(made.map((x) => x.data)).toEqual([expect.objectContaining({ title: 'Onboard Ali', priority: 'high', description: d.code })]);
    expect(((await runs(db, t))[0].detail as { actions: { recordId: string }[] }).actions[0].recordId).toBe(made[0].id);
  });
  it('message the customer through the outbox (status_update), from the linked customer; no contact = a failed run, the save still stands', async () => {
    const { db, t } = await biz('au4');
    await rule(t, { entity: 'deal', trigger: { on: 'status_changed', field: 'stage', to: 'won' }, actions: [{ type: 'notify_customer' }] });
    const withMail = (await t.create('customer', { name: 'Ali', email: 'ali@x.test' })).body.data; const bare = (await t.create('customer', { name: 'NoContact' })).body.data;
    const d1 = (await t.create('deal', { customerId: withMail.id, title: 'Big', value: 1000, stage: 'proposal' })).body.data;
    const d2 = (await t.create('deal', { customerId: bare.id, title: 'Small', value: 10, stage: 'proposal' })).body.data;
    expect((await t.patch('deal', d1.id, { stage: 'won' })).status).toBe(200);
    expect((await t.patch('deal', d2.id, { stage: 'won' })).body.data.data.stage).toBe('won');
    const out = (await db.select().from(notificationOutbox).where(eq(notificationOutbox.tenantId, t.tenantId)));
    expect(out.map((m) => [m.channel, m.toAddr, m.template, (m.payload as { title: string }).title])).toEqual([['email', 'ali@x.test', 'status_update', 'Big']]);
    expect((await runs(db, t)).map((x) => [x.status, (x.detail as { error?: { code: string } }).error?.code])).toEqual([['ok', undefined], ['failed', 'NO_CONTACT']]);
    // retry: only a failed run, only the latest one; after the cause is fixed it succeeds once
    const [ok, failed] = (await runs(db, t)); const retry = (id: string) => t.post(`${A}/runs/${id}/retry`, {});
    expect((await retry(ok!.id)).status).toBe(409);
    expect((await t.patch('customer', bare.id, { email: 'b@x.test' })).status).toBe(200);
    expect((await retry(failed!.id)).status).toBe(200);
    expect((await retry(failed!.id)).status).toBe(409);
    expect((await db.select().from(notificationOutbox).where(eq(notificationOutbox.tenantId, t.tenantId)))).toHaveLength(2);
  });
  it('a rule that needs approval waits, then runs once when approved, and not at all when rejected', async () => {
    const { db, t } = await biz('au-appr');
    await rule(t, { entity: 'deal', trigger: { on: 'created' }, actions: [{ type: 'approval' }, { type: 'notify_team', title: 'Approved deal' }] });
    const c = (await t.create('customer', { name: 'Ali' })).body.data;
    const make = async () => await t.create('deal', { customerId: c.id, title: 'D', value: 1, stage: 'proposal' });
    const titled = async () => (await notes(db, t)).filter((n) => n.title === 'Approved deal').length;
    const act = (id: string, d: string) => t.post(`${A}/runs/${id}/${d}`, {});
    await make(); const [first] = (await runs(db, t));
    expect([first!.status, (await titled())]).toEqual(['pending', 0]);
    expect((await act(first!.id, 'retry')).status).toBe(409);
    expect((await act(first!.id, 'approve')).status).toBe(200);
    expect((await act(first!.id, 'approve')).status).toBe(409);
    expect((await titled())).toBe(1);
    await make(); const second = (await runs(db, t)).find((x) => x.status === 'pending' && x.recordId !== first!.recordId)!;
    expect((await act(second.id, 'reject')).status).toBe(200);
    expect((await act(second.id, 'approve')).status).toBe(409);
    expect((await titled())).toBe(1);
  });
  it('a delayed rule waits until it is due, then runs once', async () => {
    const { db, t } = await biz('au-delay');
    await rule(t, { entity: 'deal', trigger: { on: 'created' }, actions: [{ type: 'delay', days: 3 }, { type: 'notify_team', title: 'Follow up' }] });
    const c = (await t.create('customer', { name: 'Ali' })).body.data;
    await t.create('deal', { customerId: c.id, title: 'D', value: 1, stage: 'proposal' });
    const titled = async () => (await notes(db, t)).filter((n) => n.title === 'Follow up').length;
    const at = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
    await runDueDelays(db, productOf, at(1));
    expect((await titled())).toBe(0);
    await runDueDelays(db, productOf, at(4));
    await runDueDelays(db, productOf, at(5));
    expect((await titled())).toBe(1);
    expect((await runs(db, t)).map((x) => x.status).sort()).toEqual(['ok', 'waiting']);
  });
  it('the last edit of a rule can be undone', async () => {
    const { t } = await biz('au-undo');
    const made = await rule(t, { entity: 'deal', trigger: { on: 'created' }, actions: [{ type: 'notify_team', title: 'first' }] });
    const restore = () => t.post(`${A}/${made.id}/restore`, {});
    expect((await restore()).status).toBe(409);
    expect((await t.agent.patch(`${A}/${made.id}`).set('x-csrf-token', t.csrf).send({ actions: [{ type: 'notify_team', title: 'second' }] })).status).toBe(200);
    expect((await restore()).body.data.actions[0].title).toBe('first');
    // a version from the list can be restored by its id, older ones too
    expect((await t.agent.patch(`${A}/${made.id}`).set('x-csrf-token', t.csrf).send({ actions: [{ type: 'notify_team', title: 'third' }] })).status).toBe(200);
    const list = (await t.agent.get(`${A}/${made.id}/versions`)).body.data as { id: string; rule: { actions: { title: string }[] } }[];
    expect(list.map((v) => v.rule.actions[0]!.title)).toEqual(['first', 'second', 'first']);
    expect((await t.post(`${A}/${made.id}/restore`, { versionId: list[1]!.id })).body.data.actions[0].title).toBe('second');
  });
  it('an otherwise action runs when the event happens but the condition does not hold', async () => {
    const { db, t } = await biz('au-else');
    await rule(t, { entity: 'deal', trigger: { on: 'created' }, conditions: [{ field: 'value', op: 'gte', value: 1000 }],
      actions: [{ type: 'notify_team', title: 'Big deal' }, { type: 'notify_team', title: 'Small deal', otherwise: true }] });
    const c = (await t.create('customer', { name: 'Ali' })).body.data;
    const make = async (value: number) => await t.create('deal', { customerId: c.id, title: 'D', value, stage: 'proposal' });
    await make(5000); await make(10);
    const titles = (await notes(db, t)).map((n) => n.title).sort();
    expect(titles).toEqual(['Big deal', 'Small deal']);
    const bad = await t.agent.post(A).set('x-csrf-token', t.csrf).send({ name: 'x', entity: 'deal', trigger: { on: 'created' }, conditions: [], actions: [{ type: 'notify_team', title: 'a' }, { type: 'notify_team', title: 'b', otherwise: true }] });
    expect(bad.status).toBe(400);
  });
  it('an AI step writes a note to the team, and fails clearly when the AI is off', async () => {
    const { db, t } = await biz('au-ai');
    await rule(t, { entity: 'deal', trigger: { on: 'created' }, actions: [{ type: 'ai_note', prompt: 'Summarise this deal' }] });
    const c = (await t.create('customer', { name: 'Ali' })).body.data;
    const make = async () => await t.create('deal', { customerId: c.id, title: 'D', value: 1, stage: 'proposal' });
    delete process.env.ANTHROPIC_API_KEY; process.env.AI_PROVIDER = '';
    await make();
    expect((await runs(db, t)).map((x) => [x.status, (x.detail as { error?: { code: string } }).error?.code])).toEqual([['failed', 'AI_NOT_CONFIGURED']]);
    process.env.AI_PROVIDER = 'demo';
    try {
      await make();
      expect((await runs(db, t)).map((x) => [x.status, (x.detail as { error?: { code: string } }).error?.code])).toEqual([['failed', 'AI_NOT_CONFIGURED'], ['failed', 'CONFLICT']]); // demo provider on, business has not enabled the assistant
      const userId = ((await testGet(db, 'select id from users limit 1')) as { id: string }).id;
      await saveSettings(db, t.tenantId, userId, { enabled: true });
      await make();
      expect((await runs(db, t))[2]!.status).toBe('ok');
      expect((await notes(db, t)).filter((n) => n.title.startsWith('✨'))).toHaveLength(1);
    } finally { process.env.AI_PROVIDER = ''; }
  });
  it('a plan that limits automation rules stops the next one, and a plan without the limit does not', async () => {
    const { db, t } = await biz('au-plan');
    const make = async () => await t.agent.post(A).set('x-csrf-token', t.csrf).send({ name: 'r', entity: 'deal', trigger: { on: 'created' }, conditions: [], actions: [{ type: 'notify_team', title: 'a' }] });
    expect((await make()).status).toBe(201);
    for (const p of (await db.select().from(plans))) (await runQuery(db.update(plans).set({ limits: { ...p.limits, maxAutomationRules: 2 } }).where(eq(plans.id, p.id))));
    expect((await make()).status).toBe(201);
    const over = await make();
    expect([over.status, over.body.error?.code]).toEqual([403, 'PLAN_LIMIT_EXCEEDED']);
  });
  it('a plan that limits API keys and webhook endpoints stops the next one', async () => {
    const { db, t } = await biz('au-int');
    for (const p of (await db.select().from(plans))) (await runQuery(db.update(plans).set({ limits: { ...p.limits, maxApiKeys: 1, maxWebhooks: 1 } }).where(eq(plans.id, p.id))));
    const key = async () => await t.agent.post('/api/v1/tenant/developers/keys').set('x-csrf-token', t.csrf).send({ name: 'key one', scopes: ['businessCustomers.read'] });
    const hook = async () => await t.agent.post('/api/v1/tenant/developers/webhooks').set('x-csrf-token', t.csrf).send({ url: 'https://example.com/h', events: ['task.created'] });
    process.env.SECRETS_KEY = 'test-secrets-key-0123456789';
    try {
      expect((await key()).status).toBe(201);
      expect([(await key()).status, (await key()).body.error?.code]).toEqual([403, 'PLAN_LIMIT_EXCEEDED']);
      expect((await hook()).status).toBe(201);
      expect([(await hook()).status, (await hook()).body.error?.code]).toEqual([403, 'PLAN_LIMIT_EXCEEDED']);
    } finally { delete process.env.SECRETS_KEY; }
  });
  it('a failing action rolls back the rule\'s other actions (savepoint) but never the user\'s save', async () => {
    const { db, t } = await biz('au5');
    await rule(t, { entity: 'lead', trigger: { on: 'created' }, actions: [{ type: 'notify_team', title: 'x' }, { type: 'create_record', entity: 'customer', data: { name: { from: 'company' } } }] });
    const l = await t.create('lead', { name: 'No company' }); expect(l.status).toBe(201); // company empty -> the customer has no name -> the action fails
    expect((await notes(db, t))).toEqual([]);
    expect((await db.select().from(records).where(and(eq(records.tenantId, t.tenantId), eq(records.entityType, 'customer'))))).toEqual([]);
    expect((await runs(db, t)).map((x) => [x.status, (x.detail as { error: { code: string } }).error.code])).toEqual([['failed', 'VALIDATION_ERROR']]);
  });
  it('an action that breaks a business rule (a status flow) fails as the same edit would for a person', async () => {
    const { db, app } = setup(); const t = await tenantClient(app, 'au6', 'construction');
    await rule(t, { entity: 'quoteRequest', trigger: { on: 'created' }, actions: [{ type: 'set_field', field: 'status', value: 'won' }] }); // new -> won is not an allowed move
    const q = await t.create('quoteRequest', { name: 'Hany', phone: '01012345678' }); expect(q.status).toBe(201);
    expect(q.body.data.data.status).toBe('new');
    expect((await runs(db, t)).map((x) => [x.status, (x.detail as { error: { code: string } }).error.code])).toEqual([['failed', 'INVALID_TRANSITION']]);
  });
});

describe('automation: permissions', () => {
  it('only tenant.settings may manage rules; an employee gets 403', async () => {
    const { app, t } = await biz('ap1'); const e = await employeeAgent(app, t, 'ap1');
    expect((await e.agent.get(A)).status).toBe(403);
    expect((await e.agent.post(A).set('x-csrf-token', e.csrf).send({ name: 'x', entity: 'task', trigger: { on: 'created' }, actions: [{ type: 'notify_team', title: 'x' }] })).status).toBe(403);
  });
  it('a rule acts with its owner\'s permissions at run time: missing permission or an inactive owner = no_permission, nothing done', async () => {
    const { db, app, t } = await biz('ap2'); await employeeAgent(app, t, 'ap2');
    const r = await rule(t, { entity: 'task', trigger: { on: 'created' }, actions: [{ type: 'create_record', entity: 'project', data: { name: { from: 'title' } } }] });
    const emp = (await getOne(db.select().from(users).where(eq(users.email, 'emp@ap2.test'))))!;
    (await runQuery(db.update(automationRules).set({ ownerId: emp.id }).where(eq(automationRules.id, r.id)))); // the employee role cannot create projects
    await t.create('task', { title: 'T1' });
    expect((await runs(db, t)).map((x) => [x.status, (x.detail as { missing: string }).missing])).toEqual([['no_permission', 'projects.create']]);
    expect((await db.select().from(records).where(and(eq(records.tenantId, t.tenantId), eq(records.entityType, 'project'))))).toEqual([]);
    const owner = (await getOne(db.select().from(users).where(eq(users.email, 'o@ap2.test'))))!;
    (await runQuery(db.update(automationRules).set({ ownerId: owner.id }).where(eq(automationRules.id, r.id))));
    (await runQuery(db.update(memberships).set({ status: 'suspended' }).where(eq(memberships.userId, owner.id))));
    await t.create('task', { title: 'T2' }).catch(() => undefined); // the owner's own session is refused now; create through the store instead
    (await runQuery(db.update(memberships).set({ status: 'active' }).where(eq(memberships.userId, owner.id))));
    (await runQuery(db.update(users).set({ status: 'disabled' }).where(eq(users.id, owner.id))));
    const { createRecord } = await import('../src/products/store');
    await createRecord({ db, tenantId: t.tenantId, userId: null, product: PRODUCTS.business }, PRODUCTS.business.entities.find((e) => e.key === 'task')!, { title: 'T3' });
    expect((await runs(db, t)).map((x) => [x.status, (x.detail as { missing?: string }).missing])).toEqual([['no_permission', 'projects.create'], ['no_permission', 'owner_inactive']]);
  });
  it('one save with a rule and a webhook: both hear the same event in the same transaction; a failing rule rolls back alone, never the save or the webhook', async () => {
    process.env.SECRETS_KEY = 'test-secrets-key-0123456789';
    try {
      const { db, t } = await biz('aw1');
      expect((await t.post('/api/v1/tenant/developers/webhooks', { url: 'https://hooks.example.com/x', events: ['task.created', 'project.created'] })).status).toBe(201);
      const good = await rule(t, { entity: 'task', trigger: { on: 'created' }, actions: [{ type: 'create_record', entity: 'project', data: { name: { from: 'title' } } }] });
      const bad = await rule(t, { entity: 'task', trigger: { on: 'created' }, actions: [{ type: 'create_record', entity: 'project', data: { name: { value: 'never kept' } } }, { type: 'notify_customer' }] }); // a task has no customer: fails after its first action
      const k = await t.create('task', { title: 'Launch' }); expect(k.status).toBe(201);
      const hooks = (await db.select().from(notificationOutbox).where(and(eq(notificationOutbox.tenantId, t.tenantId), eq(notificationOutbox.channel, 'webhook'))));
      const types = hooks.map((h) => h.template).sort(); expect(types).toEqual(['project.created', 'task.created']); // the rule's own write is an event for webhooks too; the rolled-back one is not
      expect((await db.select().from(webhookEndpoints))).toHaveLength(1);
      const projects = (await db.select().from(records).where(and(eq(records.tenantId, t.tenantId), eq(records.entityType, 'project')))); expect(projects.map((p) => p.data.name)).toEqual(['Launch']);
      expect((await runs(db, t)).map((x) => [x.ruleId, x.status]).sort()).toEqual([[good.id, 'ok'], [bad.id, 'failed']].sort());
      expect((await getOne(db.select().from(records).where(eq(records.id, k.body.data.id))))).toBeTruthy();
    } finally { delete process.env.SECRETS_KEY; }
  });
  it('send the record to a webhook endpoint: only an active endpoint of this business; signed delivery on the webhook outbox; needs developers.manage at run time', async () => {
    process.env.SECRETS_KEY = 'test-secrets-key-0123456789';
    try {
      const { db, app, t } = await biz('aw2'); await employeeAgent(app, t, 'aw2');
      const other = await tenantClient(app, 'aw2-other', 'business');
      const ep = (await t.post('/api/v1/tenant/developers/webhooks', { url: 'https://hooks.example.com/crm', events: ['task.created'], description: 'CRM' })).body.data;
      const foreign = (await other.post('/api/v1/tenant/developers/webhooks', { url: 'https://hooks.example.com/o', events: ['task.created'] })).body.data;
      const send = (endpointId: string) => t.post(A, { name: 'w', entity: 'customer', trigger: { on: 'created' }, actions: [{ type: 'send_webhook', endpointId }] });
      expect((await send(foreign.id)).status).toBe(400); expect((await send('nope')).status).toBe(400); // another business's endpoint, or none
      expect((await t.agent.get(A)).body.meta.webhooks).toEqual([{ id: ep.id, label: 'CRM' }]);
      const r = (await send(ep.id)).body.data as { id: string };
      const c = (await t.create('customer', { name: 'Mona', email: 'mona@x.test' })).body.data;
      const rows = async () => (await db.select().from(notificationOutbox).where(and(eq(notificationOutbox.tenantId, t.tenantId), eq(notificationOutbox.template, 'automation.triggered'))));
      expect((await rows()).map((x) => [x.toAddr, x.status, (x.payload as { rule: { id: string } }).rule.id, (x.payload as { data: { id: string; entity: string } }).data.id])).toEqual([[ep.id, 'queued', r.id, c.id]]);
      (await runQuery(db.update(webhookEndpoints).set({ status: 'disabled' }).where(eq(webhookEndpoints.id, ep.id))));
      expect((await t.create('customer', { name: 'Off' })).status).toBe(201); // the save stands; the run fails and says why
      const emp = (await getOne(db.select().from(users).where(eq(users.email, 'emp@aw2.test'))))!;
      (await runQuery(db.update(webhookEndpoints).set({ status: 'active' }).where(eq(webhookEndpoints.id, ep.id)))); (await runQuery(db.update(automationRules).set({ ownerId: emp.id }).where(eq(automationRules.id, r.id))));
      await t.create('customer', { name: 'Emp' });
      expect((await runs(db, t)).map((x) => [x.status, (x.detail as { error?: { code: string }; missing?: string }).error?.code ?? (x.detail as { missing?: string }).missing ?? null])).toEqual([['ok', null], ['failed', 'CONFLICT'], ['no_permission', 'developers.manage']]);
      expect((await rows())).toHaveLength(1);
    } finally { delete process.env.SECRETS_KEY; }
  });
  it('an owner whose account is suspended or disabled no longer runs rules (the one member check: activeRole)', async () => {
    const { db, t } = await biz('ap3');
    const r = await rule(t, { entity: 'task', trigger: { on: 'created' }, actions: [{ type: 'notify_team', title: 'x' }] });
    const owner = (await getOne(db.select().from(users).where(eq(users.email, 'o@ap3.test'))))!;
    const { createRecord } = await import('../src/products/store'); const task = PRODUCTS.business.entities.find((e) => e.key === 'task')!;
    const save = async (title: string) => await createRecord({ db, tenantId: t.tenantId, userId: null, product: PRODUCTS.business }, task, { title });
    await save('A'); (await runQuery(db.update(users).set({ status: 'suspended' }).where(eq(users.id, owner.id)))); await save('B');
    (await runQuery(db.update(users).set({ status: 'active' }).where(eq(users.id, owner.id)))); await save('C');
    expect((await runs(db, t)).map((x) => [x.ruleId, x.status, (x.detail as { missing?: string }).missing ?? null])).toEqual([[r.id, 'ok', null], [r.id, 'no_permission', 'owner_inactive'], [r.id, 'ok', null]]);
    expect((await notes(db, t))).toHaveLength(2);
  });
  it('rules are checked against the business\'s own product and fields; other businesses\' rules are invisible', async () => {
    const { app, t } = await biz('ap3'); const other = await tenantClient(app, 'ap3b', 'business');
    const bad = (b: object) => t.post(A, { name: 'x', trigger: { on: 'created' }, actions: [{ type: 'notify_team', title: 'x' }], ...b });
    expect((await bad({ entity: 'appointment' })).status).toBe(400); // not a Business entity
    expect((await bad({ entity: 'task', trigger: { on: 'status_changed', field: 'status', to: 'flying' } })).status).toBe(400);
    expect((await bad({ entity: 'task', actions: [{ type: 'set_field', field: 'nope', value: 1 }] })).status).toBe(400);
    expect((await bad({ entity: 'task', actions: [{ type: 'set_field', field: 'priority', value: 'urgent!!' }] })).status).toBe(400);
    expect((await bad({ entity: 'task', actions: [{ type: 'create_record', entity: 'customer', data: {} }] })).status).toBe(400); // customer name is required
    expect((await bad({ entity: 'task', actions: [{ type: 'create_record', entity: 'customer', data: { name: { value: '' } } }] })).status).toBe(400); // ... and may not be left empty
    expect((await bad({ entity: 'task', actions: [{ type: 'set_field', field: 'title', value: null }] })).status).toBe(400); // a required field cannot be cleared
    expect((await bad({ entity: 'task', trigger: { on: 'field_matches' } })).status).toBe(400); // a field rule needs its condition
    expect((await bad({ entity: 'task', actions: [] })).status).toBe(400);
    const mine = await rule(t, { entity: 'task', trigger: { on: 'created' }, actions: [{ type: 'notify_team', title: 'x' }] });
    expect((await other.agent.get(A)).body.data).toEqual([]);
    expect((await other.agent.patch(`${A}/${mine.id}`).set('x-csrf-token', other.csrf).send({ enabled: false })).status).toBe(404);
    expect((await other.agent.delete(`${A}/${mine.id}`).set('x-csrf-token', other.csrf).send({})).status).toBe(404);
  });
});

describe('automation: loops, depth, double execution, rate limit', () => {
  it('two rules that undo each other stop: each acts at most once per record in one chain of events', async () => {
    const { db, t } = await biz('al1');
    const a = await rule(t, { name: 'A', entity: 'task', trigger: { on: 'status_changed', field: 'status', to: 'done' }, actions: [{ type: 'set_field', field: 'status', value: 'review' }] });
    const b = await rule(t, { name: 'B', entity: 'task', trigger: { on: 'status_changed', field: 'status', to: 'review' }, actions: [{ type: 'set_field', field: 'status', value: 'done' }] });
    const k = (await t.create('task', { title: 'Loop', status: 'doing' })).body.data;
    const res = await t.patch('task', k.id, { status: 'done' }); expect(res.status).toBe(200);
    expect((await runs(db, t)).map((x) => [x.ruleId, x.status, x.depth])).toEqual([[a.id, 'ok', 0], [b.id, 'ok', 1], [a.id, 'skipped_loop', 2]]);
    expect(res.body.data.data.status).toBe('done');
  });
  it('a chain of different rules stops at the maximum depth', async () => {
    const { db, t } = await biz('al2'); const step = (to: string, next: string) => rule(t, { name: to, entity: 'task', trigger: { on: 'status_changed', field: 'status', to }, actions: [{ type: 'set_field', field: 'priority', value: 'normal' }, { type: 'set_field', field: 'status', value: next }] });
    await step('doing', 'review'); await step('review', 'done'); await step('done', 'todo'); await step('todo', 'doing');
    const k = (await t.create('task', { title: 'Chain', status: 'todo' })).body.data;
    expect((await t.patch('task', k.id, { status: 'doing' })).status).toBe(200);
    expect((await runs(db, t)).map((x) => [x.status, x.depth])).toEqual([['ok', 0], ['ok', 1], ['ok', 2], ['skipped_depth', 3]]);
  });
  it('one save runs each matching rule exactly once; a disabled rule does not run', async () => {
    const { db, t } = await biz('al3');
    await rule(t, { entity: 'customer', trigger: { on: 'created' }, actions: [{ type: 'notify_team', title: 'one' }] });
    const off = await rule(t, { entity: 'customer', trigger: { on: 'created' }, actions: [{ type: 'notify_team', title: 'off' }] });
    expect((await t.agent.patch(`${A}/${off.id}`).set('x-csrf-token', t.csrf).send({ enabled: false })).body.data.enabled).toBe(false);
    await t.create('customer', { name: 'X' });
    expect((await notes(db, t)).map((n) => n.title)).toEqual(['one']); expect((await runs(db, t))).toHaveLength(1);
    expect(PRODUCTS.business.entities.every((e) => !String(e.afterSave ?? '').includes('runAutomations'))).toBe(true); // no second event point in the entities' hooks
  });
  it('a status the system moves (a payment pays the invoice) is an event too, and a rule acts once even when hooks change the record again in the same save', async () => {
    const { db, t } = await biz('al4');
    await rule(t, { entity: 'invoice', trigger: { on: 'status_changed', field: 'status', to: 'paid' }, actions: [{ type: 'notify_team', title: 'Paid {code}' }] });
    await rule(t, { entity: 'invoice', trigger: { on: 'field_matches' }, conditions: [{ field: 'paidAmount', op: 'gt', value: 0 }], actions: [{ type: 'notify_team', title: 'First money on {code}' }] });
    const cust = (await t.create('customer', { name: 'C' })).body.data;
    const inv = (await t.create('invoice', { customerId: cust.id, lines: [{ description: 'Design', unitPrice: 1000, qty: 1 }] })).body.data;
    expect((await t.patch('invoice', inv.id, { status: 'issued' })).status).toBe(200);
    expect((await t.create('payment', { invoiceId: inv.id, amount: Number(inv.data.total), method: 'cash' })).status).toBe(201); // the payment's hook moves the invoice to paid
    expect((await notes(db, t)).map((n) => n.title).sort()).toEqual([`First money on ${inv.code}`, `Paid ${inv.code}`]);
    expect((await runs(db, t)).map((x) => [x.recordId, x.status])).toEqual([[inv.id, 'ok'], [inv.id, 'ok']]);
  });
  it('per-business hourly limit: runs past it are logged as rate_limited and do nothing', async () => {
    process.env.AUTOMATION_RUNS_PER_HOUR = '2'; const { db, t } = await biz('al4');
    await rule(t, { entity: 'customer', trigger: { on: 'created' }, actions: [{ type: 'notify_team', title: 'n' }] });
    for (const n of ['a', 'b', 'c']) await t.create('customer', { name: n });
    expect((await runs(db, t)).map((x) => x.status).sort()).toEqual(['ok', 'ok', 'rate_limited']); expect((await notes(db, t))).toHaveLength(2);
  });
});

describe('automation: rules API, history and audit', () => {
  it('create, edit, switch off, delete (history kept), each audited; runs listed newest first, per rule', async () => {
    const { db, t } = await biz('ar1');
    const r = await rule(t, { name: 'Welcome', entity: 'customer', trigger: { on: 'created' }, actions: [{ type: 'notify_team', title: 'hi' }] });
    await t.create('customer', { name: 'A' });
    const edited = await t.agent.patch(`${A}/${r.id}`).set('x-csrf-token', t.csrf).send({ name: 'Welcome 2', actions: [{ type: 'notify_team', title: 'hello' }] });
    expect(edited.status).toBe(200); expect(edited.body.data).toMatchObject({ name: 'Welcome 2', actions: [{ type: 'notify_team', title: 'hello', body: '' }] });
    await t.agent.patch(`${A}/${r.id}`).set('x-csrf-token', t.csrf).send({ enabled: false });
    const list = (await t.agent.get(A)).body; expect(list.data.map((x: { name: string; enabled: boolean }) => [x.name, x.enabled])).toEqual([['Welcome 2', false]]);
    const hist = (await t.agent.get(`${A}/runs?ruleId=${r.id}`)).body.data; expect(hist.map((x: { status: string }) => x.status)).toEqual(['ok']);
    expect((await t.agent.delete(`${A}/${r.id}`).set('x-csrf-token', t.csrf).send({})).status).toBe(200);
    expect((await t.agent.get(A)).body.data).toEqual([]);
    expect((await t.agent.get(`${A}/runs`)).body.data).toHaveLength(1); // the history stays
    expect((await db.select().from(auditLogs).where(and(eq(auditLogs.tenantId, t.tenantId), eq(auditLogs.entity, 'automationRule')))).map((x) => x.action))
      .toEqual(['automation.rule_created', 'automation.rule_updated', 'automation.rule_disabled', 'automation.rule_deleted']);
  });
  it('the rules screen data is reachable only signed in', async () => {
    const { app } = await biz('ar2'); expect((await request(app).get(A)).status).toBe(401);
  });
});
