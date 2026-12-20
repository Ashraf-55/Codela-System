import type { EntityDef, HookCtx } from '../framework';
import { tasksFromService } from './business-flow';
import { tellClient } from './business-studio';

/* Phase 7, step 2 (plan 7.7): projects, stages, team, costs and deliverables, with tasks tied to them. Additions only:
   existing tasks keep working without a project. */

const OPEN = ['todo', 'doing', 'review'];
/** Progress is the share of finished tasks, kept on the project so lists and portals never have to count. */
export async function recalcProject(ctx: HookCtx, projectId: unknown, skipTaskId?: string) {
  if (!projectId) return; const p = await ctx.get(String(projectId)); if (!p || p.entityType !== 'project') return;
  const tasks = (await ctx.find('task', { projectId: p.id })).filter((t) => t.id !== skipTaskId); const done = tasks.filter((t) => t.data.status === 'done').length;
  await ctx.patch(p.id, { taskCount: tasks.length, doneCount: done, progress: tasks.length ? Math.round((done * 100) / tasks.length) : 0 });
}

/** What the project billed and collected, from its invoices that are really issued (not draft, not cancelled). Profit is billed minus what it cost. */
export async function recalcProjectMoney(ctx: HookCtx, projectId: unknown) {
  if (!projectId) return; const p = await ctx.get(String(projectId)); if (!p || p.entityType !== 'project') return;
  const inv = (await ctx.find('invoice', { projectId: p.id })).filter((i) => !['draft', 'cancelled'].includes(String(i.data.status)));
  await ctx.patch(p.id, { invoiced: inv.reduce((a, i) => a + Number(i.data.total), 0), collected: inv.reduce((a, i) => a + Number(i.data.paidAmount ?? 0), 0) });
}

export const project: EntityDef = { key: 'project', module: 'projects', labelEn: 'Project', labelAr: 'مشروع', titleField: 'name', subtitleField: '$code', autoCode: 'PJ-', searchFields: ['name'], filterable: ['status', 'customerId', 'managerId', 'serviceId', 'dealId', 'quotationId', 'endDate'], defaultSort: { field: 'createdAt', dir: 'desc' },
  fields: { name: { type: 'string', required: true }, customerId: { type: 'ref', entity: 'customer' }, managerId: { type: 'ref', entity: 'employee' }, serviceId: { type: 'ref', entity: 'service' }, dealId: { type: 'ref', entity: 'deal' }, quotationId: { type: 'ref', entity: 'quotation' }, status: { type: 'enum', values: ['planning', 'active', 'on_hold', 'completed', 'cancelled'], default: 'planning' },
    startDate: { type: 'date' }, endDate: { type: 'date' }, budget: { type: 'money', min: 0, default: 0 }, description: { type: 'text' },
    progress: { type: 'int', readonly: true }, taskCount: { type: 'int', readonly: true }, doneCount: { type: 'int', readonly: true }, spent: { type: 'money', readonly: true }, invoiced: { type: 'money', readonly: true }, collected: { type: 'money', readonly: true } },
  beforeSave: async (ctx, { action, data, existing }) => {
    if (data.startDate && data.endDate && String(data.startDate) > String(data.endDate)) ctx.fail(400, 'VALIDATION_ERROR', 'The end date cannot be before the start date', 'endDate');
    if (action === 'create') return { ...data, progress: 0, taskCount: 0, doneCount: 0, spent: 0, invoiced: 0, collected: 0 };
    const e = existing!.data; if (data.status === 'completed' && e.status !== 'completed' && (await ctx.find('task', { projectId: existing!.id })).some((t) => OPEN.includes(String(t.data.status)))) ctx.fail(409, 'OPEN_TASKS', 'Finish or cancel the open tasks before completing the project');
    return { ...e, ...data, progress: e.progress, taskCount: e.taskCount, doneCount: e.doneCount, spent: e.spent, invoiced: e.invoiced ?? 0, collected: e.collected ?? 0 };
  },
  afterSave: async (ctx, { action, record }) => { if (action === 'create') await tasksFromService(ctx, record); } }; // a project for a service starts with that service's standard tasks

export const projectStage: EntityDef = { key: 'projectStage', module: 'projects', labelEn: 'Stage', labelAr: 'مرحلة', titleField: 'name', subtitleField: 'projectId', searchFields: ['name'], filterable: ['projectId', 'status'], defaultSort: { field: 'position', dir: 'asc' },
  fields: { projectId: { type: 'ref', entity: 'project', required: true }, name: { type: 'string', required: true }, position: { type: 'int', min: 0, default: 0 }, status: { type: 'enum', values: ['todo', 'doing', 'done'], default: 'todo' }, dueDate: { type: 'date' } },
  beforeDelete: async (ctx, rec) => { if ((await ctx.find('task', { stageId: rec.id })).length) ctx.fail(409, 'IN_USE', 'This stage still has tasks; move them first'); } };

export const projectMember: EntityDef = { key: 'projectMember', module: 'projects', labelEn: 'Team member', labelAr: 'عضو فريق المشروع', titleField: 'employeeId', subtitleField: 'role', filterable: ['projectId', 'employeeId'],
  fields: { projectId: { type: 'ref', entity: 'project', required: true }, employeeId: { type: 'ref', entity: 'employee', required: true }, role: { type: 'string', max: 80 } },
  beforeSave: async (ctx, { data, existing }) => { if ((await ctx.find('projectMember', { projectId: data.projectId, employeeId: data.employeeId })).some((m) => m.id !== existing?.id)) ctx.fail(409, 'CONFLICT', 'This person is already on the project team'); } };

/** What the project cost: people, freelancers, materials, tools. Permanent; the project's `spent` and the profit view come from these. */
export const projectCost: EntityDef = { key: 'projectCost', module: 'projectCosts', labelEn: 'Project cost', labelAr: 'تكلفة مشروع', titleField: '$code', subtitleField: 'category', autoCode: 'PC-', noUpdate: true, noDelete: true, filterable: ['projectId', 'category'], defaultSort: { field: 'date', dir: 'desc' },
  fields: { projectId: { type: 'ref', entity: 'project', required: true }, category: { type: 'enum', values: ['labor', 'freelancer', 'material', 'tools', 'software', 'other'], default: 'other' }, amount: { type: 'money', min: 1, required: true }, date: { type: 'date' }, employeeId: { type: 'ref', entity: 'employee' }, note: { type: 'string', max: 300 } },
  beforeSave: (ctx, { data }) => ({ ...data, date: data.date ?? ctx.now.toISOString().slice(0, 10) }),
  afterSave: async (ctx, { record }) => { const p = (await ctx.get(String(record.data.projectId)))!; await ctx.patch(p.id, { spent: Number(p.data.spent ?? 0) + Number(record.data.amount) }); } };

/** Something handed to the client. It is approved or rejected once; later the client does that from the portal. */
export const deliverable: EntityDef = { key: 'deliverable', module: 'deliverables', labelEn: 'Deliverable', labelAr: 'تسليم', titleField: 'title', subtitleField: 'status', searchFields: ['title'], filterable: ['projectId', 'status'], noDelete: true, immutableWhen: { field: 'status', values: ['approved'] },
  fields: { projectId: { type: 'ref', entity: 'project', required: true }, stageId: { type: 'ref', entity: 'projectStage' }, title: { type: 'string', required: true }, fileUrl: { type: 'url' }, status: { type: 'enum', values: ['draft', 'submitted', 'approved', 'rejected'], default: 'draft' }, note: { type: 'string', max: 300 }, clientNote: { type: 'text', max: 2000 }, decidedAt: { type: 'datetime', readonly: true } },
  beforeSave: async (ctx, { action, data, existing }) => {
    if (data.stageId && (await ctx.get(String(data.stageId)))?.data.projectId !== data.projectId) ctx.fail(400, 'VALIDATION_ERROR', 'The stage belongs to another project', 'stageId');
    if (action === 'create') return { ...data, status: data.status === 'submitted' ? 'submitted' : 'draft' };
    const e = existing!.data; const to = String(data.status ?? e.status); if (to === e.status) return { ...e, ...data, decidedAt: e.decidedAt };
    const ok: Record<string, string[]> = { draft: ['submitted'], submitted: ['approved', 'rejected', 'draft'], rejected: ['submitted', 'draft'] }; if (!(ok[String(e.status)] ?? []).includes(to)) ctx.fail(409, 'INVALID_TRANSITION', `Cannot change deliverable from ${e.status} to ${to}`);
    return { ...e, ...data, status: to, decidedAt: ['approved', 'rejected'].includes(to) ? ctx.now.toISOString() : null };
  },
  afterSave: async (ctx, { record, previous }) => { if (record.data.status === 'submitted' && previous?.data.status !== 'submitted') await tellClient(ctx, (await ctx.get(String(record.data.projectId)))?.data.customerId, record, 'submitted'); } }; // the client sees it in the portal and gets an e-mail

export const BUSINESS_PROJECT_ENTITIES: EntityDef[] = [project, projectStage, projectMember, projectCost, deliverable];
