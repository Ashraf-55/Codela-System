import type { EntityDef, HookCtx, RecordRow } from '../framework';
import { enqueue } from '../../outbox';

/* Phase 7, step 5 (plan 7.7): service packages, client contracts, production & marketing (content plans, the publishing calendar,
   campaigns, social accounts, shoot requests) and the client conversation used by the client portal. Additions only: no existing entity changes meaning. */

/** Tell the client (by e-mail, else SMS-less: the portal shows it) that something is waiting for them. Uses the same customer-facing template as every other product. */
export async function tellClient(ctx: HookCtx, customerId: unknown, record: RecordRow, status: string) {
  const c = customerId ? await ctx.get(String(customerId)) : undefined; const email = typeof c?.data.email === 'string' ? c.data.email : '';
  if (email) await enqueue(ctx.db, ctx.tenantId, 'email', email, 'status_update', { code: record.code ?? '', title: record.data.title ?? '', name: c!.data.name ?? '', status });
}
const dates = (ctx: HookCtx, a: unknown, b: unknown, msg = 'The end date cannot be before the start date') => { if (a && b && String(a) > String(b)) ctx.fail(400, 'VALIDATION_ERROR', msg, 'endDate'); }; // every caller passes startDate, endDate
/** A record tied to a project must name the same client as the project. */
const sameClient = async (ctx: HookCtx, projectId: unknown, customerId: unknown) => { if (!projectId) return; const p = await ctx.get(String(projectId)); if (p?.data.customerId && customerId && p.data.customerId !== customerId) ctx.fail(400, 'VALIDATION_ERROR', 'The project belongs to another customer', 'projectId'); };
const step = (ctx: HookCtx, noun: string, map: Record<string, string[]>, from: string, to: string) => { if (from !== to && !(map[from] ?? []).includes(to)) ctx.fail(409, 'INVALID_TRANSITION', `Cannot change ${noun} from ${from} to ${to}`); };

/** What a service is sold as: a one-off package or a monthly retainer. Shown on the website when active. */
export const servicePackage: EntityDef = { key: 'servicePackage', module: 'packages', labelEn: 'Service package', labelAr: 'باقة خدمات', titleField: 'name', subtitleField: 'billing', searchFields: ['name'], filterable: ['active', 'serviceId', 'billing'], defaultSort: { field: 'price', dir: 'asc' },
  fields: { name: { type: 'string', required: true, max: 120 }, serviceId: { type: 'ref', entity: 'service' }, price: { type: 'money', required: true, min: 0 }, billing: { type: 'enum', values: ['once', 'monthly', 'yearly'], default: 'once' },
    durationDays: { type: 'int', min: 1, max: 3650 }, includes: { type: 'text', max: 2000 }, featured: { type: 'bool', default: false }, active: { type: 'bool', default: true } },
  public: { fields: ['name', 'serviceId', 'price', 'billing', 'durationDays', 'includes', 'featured'], filter: { active: true } } };

const CT_NEXT: Record<string, string[]> = { draft: ['sent', 'terminated'], sent: ['signed', 'draft', 'terminated'], signed: ['completed', 'terminated'] };
const CT_LOCKED = ['title', 'value', 'terms', 'customerId', 'billing', 'startDate', 'endDate'];
/** The agreement with a client. Its text and value are frozen once sent; the client signs it from the portal (typed name) or staff with approval rights record the signature. */
export const contract: EntityDef = { key: 'contract', module: 'contracts', labelEn: 'Contract', labelAr: 'عقد', titleField: 'title', subtitleField: '$code', autoCode: 'CT-', noDelete: true, searchFields: ['title'], filterable: ['status', 'customerId', 'projectId'],
  immutableWhen: { field: 'status', values: ['completed', 'terminated'] }, approvals: { field: 'status', values: ['signed'] },
  fields: { customerId: { type: 'ref', entity: 'customer', required: true }, projectId: { type: 'ref', entity: 'project' }, quotationId: { type: 'ref', entity: 'quotation' }, packageId: { type: 'ref', entity: 'servicePackage' },
    title: { type: 'string', max: 200 }, value: { type: 'money', min: 0 }, billing: { type: 'enum', values: ['once', 'monthly', 'yearly'] }, startDate: { type: 'date' }, endDate: { type: 'date' }, terms: { type: 'text', max: 20000 },
    status: { type: 'enum', values: ['draft', 'sent', 'signed', 'completed', 'terminated'], default: 'draft' }, signedBy: { type: 'string', max: 120 }, signedAt: { type: 'datetime', readonly: true } },
  beforeSave: async (ctx, { action, data, existing }) => {
    let d = { ...data };
    if (action === 'create') {
      if (d.status && d.status !== 'draft') ctx.fail(409, 'INVALID_TRANSITION', 'A new contract starts as a draft');
      if (d.quotationId) { const q = (await ctx.get(String(d.quotationId)))!; if (q.data.customerId !== d.customerId) ctx.fail(400, 'VALIDATION_ERROR', 'The quotation belongs to another customer', 'quotationId'); d = { title: q.data.title, value: q.data.total, ...d }; } // the accepted offer becomes the contract
      if (d.packageId) { const p = (await ctx.get(String(d.packageId)))!; d = { title: p.data.name, value: p.data.price, billing: p.data.billing, ...d }; }
      d.status = 'draft'; d.billing = d.billing ?? 'once'; delete d.signedBy; // no field default: a package's own billing must win
    }
    if (!String(d.title ?? '').trim()) ctx.fail(400, 'VALIDATION_ERROR', 'The contract needs a title', 'title'); if (d.value === undefined || d.value === null) ctx.fail(400, 'VALIDATION_ERROR', 'The contract needs a value', 'value');
    dates(ctx, d.startDate, d.endDate); await sameClient(ctx, d.projectId, d.customerId);
    if (action === 'update') {
      const e = existing!.data, from = String(e.status), to = String(d.status); step(ctx, 'contract', CT_NEXT, from, to);
      if (from !== 'draft' && to !== 'draft' && CT_LOCKED.some((k) => JSON.stringify(d[k] ?? null) !== JSON.stringify(e[k] ?? null))) ctx.fail(409, 'LOCKED', 'A sent contract cannot be edited; move it back to draft first');
      if (to === 'signed' && from !== 'signed') d = { ...d, signedAt: ctx.now.toISOString(), signedBy: String(d.signedBy ?? '').trim() || (ctx.userId ? 'staff' : 'client') }; else d = { ...d, signedAt: e.signedAt, signedBy: e.signedBy }; // the name is only taken at the moment of signing
    }
    return d;
  },
  afterSave: async (ctx, { record, previous }) => { if (record.data.status === 'sent' && previous?.data.status !== 'sent') await tellClient(ctx, record.data.customerId, record, 'sent'); } };

/** A client's account on a social platform that the agency manages. */
export const socialAccount: EntityDef = { key: 'socialAccount', module: 'socialAccounts', labelEn: 'Social media account', labelAr: 'حساب تواصل اجتماعي', titleField: 'handle', subtitleField: 'platform', searchFields: ['handle'], filterable: ['customerId', 'platform', 'active'],
  fields: { customerId: { type: 'ref', entity: 'customer', required: true }, platform: { type: 'enum', values: ['facebook', 'instagram', 'tiktok', 'youtube', 'linkedin', 'x', 'snapchat', 'website', 'other'], required: true }, handle: { type: 'string', required: true, max: 120 }, url: { type: 'url' }, followers: { type: 'int', min: 0 }, active: { type: 'bool', default: true } },
  beforeSave: async (ctx, { data, existing }) => { if ((await ctx.find('socialAccount', { customerId: data.customerId, platform: data.platform, handle: data.handle })).some((x) => x.id !== existing?.id)) ctx.fail(409, 'CONFLICT', 'This account is already registered for the client'); } };

/** Content plan of a client for a period (usually a month). Counters are kept on the plan so lists never count. */
export const contentPlan: EntityDef = { key: 'contentPlan', module: 'content', labelEn: 'Content plan', labelAr: 'خطة محتوى', titleField: 'title', subtitleField: '$code', autoCode: 'CP-', searchFields: ['title'], filterable: ['customerId', 'status', 'projectId'], defaultSort: { field: 'startDate', dir: 'desc' },
  fields: { customerId: { type: 'ref', entity: 'customer', required: true }, projectId: { type: 'ref', entity: 'project' }, title: { type: 'string', required: true, max: 160 }, startDate: { type: 'date', required: true }, endDate: { type: 'date', required: true }, goal: { type: 'text', max: 2000 },
    status: { type: 'enum', values: ['draft', 'active', 'done'], default: 'draft' }, itemCount: { type: 'int', readonly: true }, approvedCount: { type: 'int', readonly: true }, publishedCount: { type: 'int', readonly: true } },
  beforeSave: async (ctx, { action, data, existing }) => {
    dates(ctx, data.startDate, data.endDate); await sameClient(ctx, data.projectId, data.customerId);
    if (action === 'create') return { ...data, itemCount: 0, approvedCount: 0, publishedCount: 0 };
    const e = existing!.data; if (data.customerId !== e.customerId && (await ctx.find('contentItem', { planId: existing!.id })).length) ctx.fail(409, 'IN_USE', 'The plan already has posts; its client cannot change');
    return { ...data, itemCount: e.itemCount, approvedCount: e.approvedCount, publishedCount: e.publishedCount };
  } };
async function recalcPlan(ctx: HookCtx, planId: unknown) {
  if (!planId) return; const items = await ctx.find('contentItem', { planId: String(planId) });
  await ctx.patch(String(planId), { itemCount: items.length, approvedCount: items.filter((i) => ['approved', 'published'].includes(String(i.data.status))).length, publishedCount: items.filter((i) => i.data.status === 'published').length });
}

/* new -> in progress -> internal review -> waiting for the client -> approved -> published. The client's "changes please" sends it back to in progress with their note. */
export const CONTENT_NEXT: Record<string, string[]> = { new: ['in_progress'], in_progress: ['internal_review'], internal_review: ['in_progress', 'client_review', 'approved'], client_review: ['approved', 'in_progress'], approved: ['published', 'in_progress'] };
/** One post / reel / video in the publishing calendar, with who designs, shoots and edits it, the final file and the client's notes. */
export const contentItem: EntityDef = { key: 'contentItem', module: 'content', labelEn: 'Content item', labelAr: 'منشور / محتوى', titleField: 'title', subtitleField: 'platform', autoCode: 'CN-', searchFields: ['title', 'caption'], filterable: ['planId', 'customerId', 'status', 'platform', 'publishDate', 'designerId', 'editorId'], defaultSort: { field: 'publishDate', dir: 'asc' },
  immutableWhen: { field: 'status', values: ['published'] }, approvals: { field: 'status', values: ['approved'] },
  ownRows: { roles: ['employee'], field: 'designerId', from: 'employee' }, // a plain employee works on the content they are responsible for, like their tasks
  fields: { planId: { type: 'ref', entity: 'contentPlan' }, customerId: { type: 'ref', entity: 'customer' }, title: { type: 'string', required: true, max: 160 }, platform: { type: 'enum', values: ['facebook', 'instagram', 'tiktok', 'youtube', 'linkedin', 'x', 'snapchat', 'website', 'other'], required: true },
    format: { type: 'enum', values: ['post', 'carousel', 'reel', 'story', 'video', 'article'], default: 'post' }, publishDate: { type: 'date', required: true }, publishTime: { type: 'time' }, caption: { type: 'text', max: 5000 },
    designerId: { type: 'ref', entity: 'employee' }, photographerId: { type: 'ref', entity: 'employee' }, editorId: { type: 'ref', entity: 'employee' }, finalUrl: { type: 'url' },
    status: { type: 'enum', values: ['new', 'in_progress', 'internal_review', 'client_review', 'approved', 'published'], default: 'new' }, clientNote: { type: 'text', max: 2000 }, publishedAt: { type: 'datetime', readonly: true } },
  beforeSave: async (ctx, { action, data, existing }) => {
    let d = { ...data };
    if (d.planId) { const p = (await ctx.get(String(d.planId)))!; if (d.customerId && d.customerId !== p.data.customerId) ctx.fail(400, 'VALIDATION_ERROR', 'The plan belongs to another customer', 'planId'); d.customerId = p.data.customerId; }
    if (!d.customerId) ctx.fail(400, 'VALIDATION_ERROR', 'Choose the client or the content plan', 'customerId');
    if (action === 'create') { if (d.status && d.status !== 'new') ctx.fail(409, 'INVALID_TRANSITION', 'New content starts as new'); return { ...d, status: 'new' }; }
    const e = existing!.data, from = String(e.status), to = String(d.status); step(ctx, 'content', CONTENT_NEXT, from, to);
    if (to === 'client_review' && from !== 'client_review' && !d.finalUrl) ctx.fail(400, 'VALIDATION_ERROR', 'Upload the final version before sending it to the client', 'finalUrl');
    if (to === 'published' && from !== 'published') d = { ...d, publishedAt: ctx.now.toISOString() }; else d = { ...d, publishedAt: e.publishedAt };
    return d;
  },
  afterSave: async (ctx, { record, previous }) => {
    await recalcPlan(ctx, record.data.planId); if (previous?.data.planId && previous.data.planId !== record.data.planId) await recalcPlan(ctx, previous.data.planId);
    if (record.data.status === 'client_review' && previous?.data.status !== 'client_review') await tellClient(ctx, record.data.customerId, record, 'client_review');
  },
  beforeDelete: async (ctx, rec) => { if (rec.data.status !== 'new') ctx.fail(409, 'IN_USE', 'Only content that has not started can be deleted'); const p = rec.data.planId; if (p) { const items = (await ctx.find('contentItem', { planId: String(p) })).filter((x) => x.id !== rec.id); await ctx.patch(String(p), { itemCount: items.length }); } } };

/** A paid campaign: budget, what was spent and what it brought. Cost per lead / click is derived, never stored. */
export const campaign: EntityDef = { key: 'campaign', module: 'campaigns', labelEn: 'Ad campaign', labelAr: 'حملة إعلانية', titleField: 'name', subtitleField: 'platform', autoCode: 'CM-', searchFields: ['name'], filterable: ['customerId', 'status', 'platform', 'projectId'], defaultSort: { field: 'startDate', dir: 'desc' },
  fields: { name: { type: 'string', required: true, max: 160 }, customerId: { type: 'ref', entity: 'customer' }, projectId: { type: 'ref', entity: 'project' }, platform: { type: 'enum', values: ['facebook', 'instagram', 'tiktok', 'youtube', 'linkedin', 'x', 'snapchat', 'google', 'other'], required: true },
    objective: { type: 'enum', values: ['awareness', 'traffic', 'engagement', 'leads', 'sales'], default: 'leads' }, budget: { type: 'money', required: true, min: 0 }, spent: { type: 'money', min: 0, default: 0 }, startDate: { type: 'date', required: true }, endDate: { type: 'date' },
    status: { type: 'enum', values: ['planned', 'running', 'paused', 'ended'], default: 'planned' }, impressions: { type: 'int', min: 0, default: 0 }, clicks: { type: 'int', min: 0, default: 0 }, leads: { type: 'int', min: 0, default: 0 }, conversions: { type: 'int', min: 0, default: 0 }, notes: { type: 'text', max: 2000 } },
  beforeSave: async (ctx, { data }) => {
    dates(ctx, data.startDate, data.endDate); await sameClient(ctx, data.projectId, data.customerId);
    if (Number(data.clicks ?? 0) > Number(data.impressions ?? 0) && Number(data.impressions ?? 0) > 0) ctx.fail(400, 'VALIDATION_ERROR', 'Clicks cannot be more than impressions', 'clicks');
  } };

/** A photo / video shoot. A photographer cannot be booked twice at the same date and time. */
export const shootRequest: EntityDef = { key: 'shootRequest', module: 'shoots', labelEn: 'Shoot request', labelAr: 'طلب تصوير', titleField: 'title', subtitleField: 'date', autoCode: 'SH-', searchFields: ['title', 'location'], filterable: ['customerId', 'status', 'photographerId', 'date', 'projectId'], defaultSort: { field: 'date', dir: 'asc' },
  fields: { title: { type: 'string', required: true, max: 160 }, customerId: { type: 'ref', entity: 'customer', required: true }, projectId: { type: 'ref', entity: 'project' }, kind: { type: 'enum', values: ['photo', 'video', 'both'], default: 'photo' },
    date: { type: 'date' }, time: { type: 'time' }, location: { type: 'string', max: 200 }, photographerId: { type: 'ref', entity: 'employee' }, status: { type: 'enum', values: ['requested', 'scheduled', 'done', 'cancelled'], default: 'requested' }, notes: { type: 'text', max: 2000 } },
  immutableWhen: { field: 'status', values: ['done', 'cancelled'] },
  beforeSave: async (ctx, { data, existing }) => {
    await sameClient(ctx, data.projectId, data.customerId); const to = String(data.status ?? 'requested');
    if (existing) step(ctx, 'shoot request', { requested: ['scheduled', 'cancelled'], scheduled: ['done', 'cancelled', 'requested'] }, String(existing.data.status), to);
    if (to === 'scheduled' && (!data.date || !data.time || !data.photographerId)) ctx.fail(400, 'VALIDATION_ERROR', 'A scheduled shoot needs a date, a time and a photographer', ['date', 'time', 'photographerId']);
    if (data.photographerId && data.date && data.time && ['requested', 'scheduled'].includes(to) && (await ctx.find('shootRequest', { photographerId: data.photographerId, date: data.date, time: data.time })).some((x: RecordRow) => x.id !== existing?.id && ['requested', 'scheduled'].includes(String(x.data.status)))) ctx.fail(409, 'SLOT_TAKEN', 'This photographer already has a shoot at that time');
  } };

/** The conversation with a client. Staff messages are "out", messages from the client portal are "in"; neither can be edited later. */
export const clientMessage: EntityDef = { key: 'clientMessage', module: 'clientMessages', labelEn: 'Client message', labelAr: 'رسالة عميل', titleField: '$code', subtitleField: 'direction', autoCode: 'MS-', noUpdate: true, noDelete: true, searchFields: ['body'], filterable: ['customerId', 'projectId', 'direction'], defaultSort: { field: 'createdAt', dir: 'desc' },
  fields: { customerId: { type: 'ref', entity: 'customer', required: true }, projectId: { type: 'ref', entity: 'project' }, body: { type: 'text', required: true, max: 3000 }, direction: { type: 'enum', values: ['in', 'out'], readonly: true } },
  beforeSave: async (ctx, { data }) => { if (!String(data.body ?? '').trim()) ctx.fail(400, 'VALIDATION_ERROR', 'Write the message', 'body'); await sameClient(ctx, data.projectId, data.customerId); return { ...data, direction: ctx.userId ? 'out' : 'in' }; },
  afterSave: async (ctx, { record }) => { if (record.data.direction === 'out') await tellClient(ctx, record.data.customerId, record, 'new_message'); } };

export const BUSINESS_STUDIO_ENTITIES: EntityDef[] = [servicePackage, contract, socialAccount, contentPlan, contentItem, campaign, shootRequest, clientMessage];
