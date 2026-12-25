import { describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { auditLogs, customReports, memberships, notificationOutbox, notifications, plans, reportExports, subscriptions, users } from '@codela/db';
import { KEEP_EXPORTS, exportReportSheet, nextRun, runReportSchedules } from '../src/products/report-schedule';
import { productOf } from '../src/products/routes';
import { employeeAgent, setup, tenantClient, type TC } from './_helpers';
import { getOne, runQuery } from '@codela/db';

// CODELA 2.0 phase 4, Advanced reports: a built report exported on a schedule, with the same figures as the reports page.
const R = '/api/v1/tenant/custom-reports';
type Db = ReturnType<typeof setup>['db'];
const build = async (t: TC, b: object) => { const r = await t.post(R, b); expect(r.status, JSON.stringify(r.body)).toBe(201); return r.body.data as { id: string; key: string }; };
const schedule = (t: TC, id: string, every: string | null) => t.agent.patch(`${R}/${id}/schedule`).set('x-csrf-token', t.csrf).send({ every });
async function onPlan(db: Db, t: TC, tier: 'starter' | 'professional' | 'business') {
  const plan = (await getOne(db.select().from(plans).where(and(eq(plans.productSlug, 'business'), eq(plans.tier, tier)))))!;
  (await runQuery(db.update(subscriptions).set({ planId: plan.id }).where(eq(subscriptions.tenantId, t.tenantId))));
}
const exportsOf = async (db: Db, t: TC) => (await db.select().from(reportExports).where(eq(reportExports.tenantId, t.tenantId)));
const audits = async (db: Db, t: TC, prefix: string) => (await db.select().from(auditLogs).where(eq(auditLogs.tenantId, t.tenantId))).filter((a) => a.action.startsWith(prefix)).map((a) => [a.action, (a.meta as { reason?: string }).reason ?? null]);
async function biz(slug: string) {
  const { db, app } = setup(); const t = await tenantClient(app, slug, 'business');
  for (const [title, status] of [['A', 'todo'], ['B', 'done'], ['C', 'done'], ['D', 'doing']]) expect((await t.create('task', { title, status })).status).toBe(201);
  const rep = await build(t, { name: 'Tasks by status', def: { entity: 'task', groupBy: 'status', agg: 'count' } });
  return { db, app, t, rep };
}

describe('advanced reports: scheduled exports', () => {
  it('only a plan that includes advanced reports may schedule; switching off is always allowed; the add-on is still not on sale', async () => {
    const { db, t, rep } = await biz('rs1');
    expect((await t.agent.get(R)).body.meta.advancedReports).toBe(false); // a new business starts on the starter plan
    const no = await schedule(t, rep.id, 'daily'); expect(no.status).toBe(403); expect(no.body.error.code).toBe('PLAN_LIMIT_EXCEEDED'); expect(no.body.error.messageAr).toBeTruthy();
    expect((await schedule(t, rep.id, null)).status).toBe(200);
    expect((await t.agent.get('/api/v1/tenant/addons')).body.data.map((a: { key: string }) => a.key)).not.toContain('advanced_reports');
    expect((await t.post('/api/v1/tenant/addons/advanced_reports/activate', {})).status).toBe(404);
    (await onPlan(db, t, 'professional'));
    expect((await t.agent.get(R)).body.meta.advancedReports).toBe(true);
    expect((await schedule(t, rep.id, 'hourly')).status).toBe(400);
    const ok = await schedule(t, rep.id, 'weekly'); expect(ok.status).toBe(200); expect(ok.body.data.schedule.every).toBe('weekly');
    expect((await audits(db, t, 'custom_report.')).map((a) => a[0])).toEqual(expect.arrayContaining(['custom_report.created', 'custom_report.unscheduled', 'custom_report.scheduled']));
  });

  it('a run keeps the same figures as the reports page, tells the person in the app and by e-mail, and waits for its next time', async () => {
    const { db, t, rep } = await biz('rs2'); (await onPlan(db, t, 'business'));
    expect((await schedule(t, rep.id, 'daily')).status).toBe(200);
    const now = new Date(Date.now() + 1000);
    expect(await runReportSchedules(db, productOf, now)).toBe(1);
    const shown = (await t.agent.get(`/api/v1/tenant/reports/${rep.key}`)).body.data as { key: string; value: number }[];
    const [e] = (await exportsOf(db, t)); expect(e.rows.map((x) => ({ key: x.key, value: x.value }))).toEqual(shown); // the same engine, the same figures
    expect(e.rows.find((x) => x.key === 'done')).toMatchObject({ value: 2, labelEn: expect.any(String), labelAr: expect.any(String) });
    expect((await getOne(db.select().from(customReports).where(eq(customReports.id, rep.id))))!.nextRunAt).toBe(nextRun('daily', now));
    expect(await runReportSchedules(db, productOf, now)).toBe(0); // not due again until tomorrow
    const owner = (await getOne(db.select().from(users).where(eq(users.email, 'o@rs2.test'))))!;
    const n = (await db.select().from(notifications).where(and(eq(notifications.tenantId, t.tenantId), eq(notifications.type, 'report_ready'))));
    expect(n.map((x) => [x.userId, x.title.includes('Tasks by status')])).toEqual([[owner.id, true]]);
    const mail = (await db.select().from(notificationOutbox).where(and(eq(notificationOutbox.tenantId, t.tenantId), eq(notificationOutbox.template, 'team_alert'))));
    expect(mail.map((m) => [m.toAddr, m.channel])).toEqual([['o@rs2.test', 'email']]); expect(String((mail[0].payload as { body: string }).body)).toContain(': 2');
    expect((await audits(db, t, 'custom_report.exported'))).toHaveLength(1);
    const list = (await t.agent.get(`${R}/exports?reportId=${rep.id}`)).body.data; expect(list.map((x: { id: string }) => x.id)).toEqual([e.id]);
  });

  it('Excel download of a kept run: this business only, tenant.settings only, audited', async () => {
    const { db, app, t, rep } = await biz('rs3'); (await onPlan(db, t, 'business')); await schedule(t, rep.id, 'monthly');
    await runReportSchedules(db, productOf, new Date(Date.now() + 1000)); const [e] = (await exportsOf(db, t));
    const x = await t.agent.get(`${R}/exports/${e.id}/xlsx?lang=en`).buffer(true).parse((res, cb) => { const b: Buffer[] = []; res.on('data', (c: Buffer) => b.push(c)); res.on('end', () => cb(null, Buffer.concat(b))); });
    expect(x.status).toBe(200); expect(x.headers['content-type']).toContain('spreadsheetml'); expect((x.body as Buffer).subarray(0, 2).toString()).toBe('PK');
    const other = await tenantClient(app, 'rs3-other', 'business');
    expect((await other.agent.get(`${R}/exports/${e.id}/xlsx`)).status).toBe(404); expect((await other.agent.get(`${R}/exports`)).body.data).toEqual([]);
    const emp = await employeeAgent(app, t, 'rs3'); expect((await emp.agent.get(`${R}/exports`)).status).toBe(403); expect((await emp.agent.get(`${R}/exports/${e.id}/xlsx`)).status).toBe(403);
    expect((await emp.agent.patch(`${R}/${rep.id}/schedule`).set('x-csrf-token', emp.csrf).send({ every: null })).status).toBe(403);
    expect((await db.select().from(auditLogs).where(and(eq(auditLogs.tenantId, t.tenantId), eq(auditLogs.action, 'report.export'))))).toHaveLength(1);
  });

  it('a run is skipped (and says why) when the plan no longer includes it, the scheduler left or cannot see company-wide figures', async () => {
    const { db, app, t, rep } = await biz('rs4'); (await onPlan(db, t, 'business')); await schedule(t, rep.id, 'daily');
    let at = Date.now() + 1000; const run = () => { at += 2 * 86_400_000; return runReportSchedules(db, productOf, new Date(at)); };
    (await onPlan(db, t, 'starter')); expect(await run()).toBe(0);
    (await onPlan(db, t, 'business'));
    const owner = (await getOne(db.select().from(users).where(eq(users.email, 'o@rs4.test'))))!;
    (await runQuery(db.update(memberships).set({ status: 'suspended' }).where(eq(memberships.userId, owner.id)))); expect(await run()).toBe(0);
    (await runQuery(db.update(memberships).set({ status: 'active' }).where(eq(memberships.userId, owner.id))));
    await employeeAgent(app, t, 'rs4'); const emp = (await getOne(db.select().from(users).where(eq(users.email, 'emp@rs4.test'))))!;
    (await runQuery(db.update(customReports).set({ schedule: { every: 'daily', by: emp.id } }).where(eq(customReports.id, rep.id)))); expect(await run()).toBe(0); // an employee sees only their own tasks
    (await runQuery(db.update(customReports).set({ schedule: { every: 'daily', by: owner.id } }).where(eq(customReports.id, rep.id)))); expect(await run()).toBe(1);
    expect((await audits(db, t, 'custom_report.export_skipped'))).toEqual([['custom_report.export_skipped', 'not_included'], ['custom_report.export_skipped', 'owner_inactive'], ['custom_report.export_skipped', 'own_rows_only']]);
    expect((await exportsOf(db, t))).toHaveLength(1);
  });

  it(`keeps the last ${KEEP_EXPORTS} runs of a report; deleting the report keeps its runs; next times`, async () => {
    const { db, t, rep } = await biz('rs5'); (await onPlan(db, t, 'business')); await schedule(t, rep.id, 'daily');
    let at = Date.now() + 1000; for (let i = 0; i < KEEP_EXPORTS + 2; i++) { at += 86_400_000 + 1; expect(await runReportSchedules(db, productOf, new Date(at))).toBe(1); }
    expect((await exportsOf(db, t))).toHaveLength(KEEP_EXPORTS);
    expect((await t.agent.delete(`${R}/${rep.id}`).set('x-csrf-token', t.csrf)).status).toBe(200); expect((await exportsOf(db, t))).toHaveLength(KEEP_EXPORTS);
    expect(nextRun('monthly', new Date('2027-01-31T06:00:00Z'))).toBe('2027-02-28T06:00:00.000Z');
    expect(nextRun('weekly', new Date('2027-01-31T06:00:00Z'))).toBe('2027-02-07T06:00:00.000Z');
    expect(nextRun('daily', new Date('2027-12-31T23:30:00Z'))).toBe('2028-01-01T23:30:00.000Z');
  });
});

describe('scheduled report figures follow the business currency', () => {
  const e = { name: 'Sales', money: true, createdAt: '2026-12-19T10:00:00.000Z', rows: [{ key: 'a', labelAr: 'أ', labelEn: 'A', value: 1125 }, { key: 'b', labelAr: 'ب', labelEn: 'B', value: 2250 }] };
  it('EGP (2 decimals) is unchanged', () => {
    const s = exportReportSheet(e, false, 'EGP');
    expect(s.rows[1]).toEqual(['A', 11.25]); expect(s.rows[3]).toEqual(['Total', 33.75]);
  });
  it('KWD (3 decimals): 1125 fils is 1.125 KWD, not 11.25', () => {
    const s = exportReportSheet(e, false, 'KWD');
    expect(s.rows[1]).toEqual(['A', 1.125]); expect(s.rows[2]).toEqual(['B', 2.25]); expect(s.rows[3]).toEqual(['Total', 3.375]);
  });
  it('counts are never scaled', () => {
    expect(exportReportSheet({ ...e, money: false }, false, 'KWD').rows[1]).toEqual(['A', 1125]);
  });
});
