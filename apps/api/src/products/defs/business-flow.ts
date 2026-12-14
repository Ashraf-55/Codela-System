import type { HookCtx, RecordRow } from '../framework';
import { notifyTenant } from '../../notify';

/* Phase 7, step 6 (plan 7.7 "الأتمتة"): the steps a person used to do by hand after a sale.
   A won deal or an accepted quotation opens the project and a draft contract once (never twice); a project created for a service gets that
   service's standard tasks. The hourly checks (late tasks, close deadlines) live in business-alerts.ts. */

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const today = (ctx: HookCtx) => ctx.now.toISOString().slice(0, 10);

/** After a sale: the project (planning) and a draft contract for it. Idempotent: a deal or quotation that already has its project or contract is left alone. */
export function startEngagement(ctx: HookCtx, s: { customerId: string; title: string; value: number; dealId?: string; quotationId?: string }) {
  let project = s.dealId ? ctx.find('project', { dealId: s.dealId })[0] : undefined;
  if (!project && s.quotationId) project = ctx.find('project', { quotationId: s.quotationId })[0];
  if (!project) project = ctx.createFull('project', { name: s.title, customerId: s.customerId, dealId: s.dealId, quotationId: s.quotationId, budget: s.value, startDate: today(ctx) });
  const has = (s.quotationId && ctx.find('contract', { quotationId: s.quotationId })[0]) || ctx.find('contract', { projectId: project.id })[0];
  const contract = has || ctx.createFull('contract', { customerId: s.customerId, projectId: project.id, quotationId: s.quotationId, title: s.title, value: s.value, startDate: today(ctx) });
  if (!has) notifyTenant(ctx.db, ctx.tenantId, 'workflow', `Project ${project.code} and draft contract ${contract.code} opened`, s.title);
  return { project, contract };
}

type TaskTemplate = { title: string; days?: number };
/** A new project for a service gets the service's standard tasks, due N days after the project starts and assigned to the project manager. */
export function tasksFromService(ctx: HookCtx, project: RecordRow) {
  if (!project.data.serviceId || ctx.find('task', { projectId: project.id }).length) return 0;
  const tpl = (ctx.get(String(project.data.serviceId))?.data.taskTemplate as TaskTemplate[] | undefined) ?? [];
  const start = String(project.data.startDate ?? today(ctx));
  for (const t of tpl) ctx.createFull('task', { title: t.title, projectId: project.id, assigneeId: project.data.managerId, startDate: start, dueDate: addDays(start, Math.max(0, Number(t.days ?? 0))) });
  return tpl.length;
}
