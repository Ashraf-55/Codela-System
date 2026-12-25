import { applyBasisPoints } from '@codela/shared';
import { notifyTenant } from '../../notify';
import { checkCoords, validateData, type EntityDef, type HookCtx, type ProductDef, type RecordRow } from '../framework';
import { AMENITIES, REALESTATE_EXT_ENTITIES } from './realestate-ext';
import { REALESTATE_MORE_ENTITIES, buyable, holdFor, releaseExpiredHolds } from './realestate-more';
import { GOV_LABELS, GOV_VALUES } from '../../geo';
import { mapSeq } from '../../async-seq';

const nameOnly = (key: string, module: string, en: string, ar: string, extra: EntityDef['fields'] = {}, pub = true): EntityDef => ({
  key, module, labelEn: en, labelAr: ar, titleField: 'name', searchFields: ['name'], fields: { name: { type: 'string', required: true, unique: true }, ...extra },
  ...(pub ? { public: { fields: ['name', ...Object.keys(extra)] } } : {}) });

const propertyType = nameOnly('propertyType', 'propertyTypes', 'Property type', 'نوع العقار');
// governorate -> city -> area: the area is the record (its name); the screens and the website pick a governorate, then a city, then the area
const location: EntityDef = { ...nameOnly('location', 'locations', 'Location', 'منطقة', { governorate: { type: 'enum', values: GOV_VALUES, valueLabels: GOV_LABELS, essential: true }, city: { type: 'string', max: 80, essential: true } }),
  filterable: ['governorate', 'city'], defaultSort: { field: 'name', dir: 'asc' } };
const project: EntityDef = { key: 'project', module: 'projects', labelEn: 'Project', labelAr: 'مشروع', titleField: 'name', searchFields: ['name', 'developer'], filterable: ['locationId', 'status'],
  fields: { name: { type: 'string', required: true, unique: true }, locationId: { type: 'ref', entity: 'location' }, developerId: { type: 'ref', entity: 'developer' }, developer: { type: 'string', hidden: true }, description: { type: 'text' },
    status: { type: 'enum', values: ['planning', 'under_construction', 'ready', 'delivered'], default: 'planning' }, deliveryDate: { type: 'date' } },
  public: { fields: ['name', 'locationId', 'developerId', 'developer', 'description', 'status', 'deliveryDate'], filterable: ['locationId', 'status', 'developerId'] } };

const AVAIL = ['available', 'inactive']; // the owner switches these; reserved / sold / rented come from deals and contracts, held from a timed hold
const property: EntityDef = { key: 'property', module: 'properties', labelEn: 'Property', labelAr: 'عقار', titleField: 'title', subtitleField: '$code', autoCode: 'PR-', searchFields: ['title', 'description'],
  filterable: ['purpose', 'status', 'typeId', 'locationId', 'projectId', 'buildingId', 'phaseId', 'brokerId', 'price', 'area', 'bedrooms', 'bathrooms', 'featured', 'inProject'],
  // one inventory: a resale flat and a unit in a developer's project are the same record (a unit has its project, building and unit number)
  fields: { title: { type: 'string', max: 160 }, purpose: { type: 'enum', values: ['sale', 'rent'], required: true }, typeId: { type: 'ref', entity: 'propertyType', essential: true },
    locationId: { type: 'ref', entity: 'location', essential: true }, projectId: { type: 'ref', entity: 'project', essential: true }, buildingId: { type: 'ref', entity: 'building' }, phaseId: { type: 'ref', entity: 'projectPhase' }, unitNumber: { type: 'string', max: 40 },
    brokerId: { type: 'ref', entity: 'broker' }, inProject: { type: 'bool', readonly: true, hidden: true },
    price: { type: 'money', required: true }, area: { type: 'int', min: 0 }, bedrooms: { type: 'int', min: 0, max: 50 }, bathrooms: { type: 'int', min: 0, max: 50 }, floor: { type: 'int', min: -5, max: 200 }, finishing: { type: 'enum', values: ['core_shell', 'semi_finished', 'finished', 'super_lux'] },
    description: { type: 'text' }, features: { type: 'text' }, featured: { type: 'bool', default: false },
    amenities: { type: 'lines', max: 20, fields: { item: { type: 'enum', values: AMENITIES, required: true } } },
    address: { type: 'string' }, lat: { type: 'string', max: 20 }, lng: { type: 'string', max: 20 }, mapUrl: { type: 'url' }, mapEmbedUrl: { type: 'url' }, videoUrl: { type: 'url' },
    images: { type: 'lines', max: 40, fields: { url: { type: 'url', required: true }, caption: { type: 'string' } } },
    status: { type: 'enum', values: ['available', 'held', 'reserved', 'sold', 'rented', 'inactive'], default: 'available', valueLabels: { held: ['محجوز مؤقتًا', 'On hold'] } } },
  beforeSave: async (ctx, { action, data, existing }) => {
    // a unit takes its area from its project, and its phase from its building; the building and phase must belong to the project
    const proj = data.projectId ? await ctx.get(String(data.projectId)) : undefined; if (data.projectId && proj?.entityType !== 'project') ctx.fail(400, 'REFERENCE_NOT_FOUND', 'Unknown project');
    if (!data.locationId && proj?.data.locationId) data = { ...data, locationId: proj.data.locationId };
    if (data.buildingId) { const b = await ctx.get(String(data.buildingId)); if (!proj || b?.data.projectId !== proj.id) ctx.fail(400, 'VALIDATION_ERROR', 'This building belongs to another project', 'buildingId'); if (!data.phaseId && b?.data.phaseId) data = { ...data, phaseId: b.data.phaseId }; }
    if (data.phaseId && (await ctx.get(String(data.phaseId)))?.data.projectId !== proj?.id) ctx.fail(400, 'VALIDATION_ERROR', 'This phase belongs to another project', 'phaseId');
    if (!data.locationId) ctx.fail(400, 'VALIDATION_ERROR', 'Choose the area (or a project that has one)', 'locationId');
    if (!data.typeId && !proj) ctx.fail(400, 'VALIDATION_ERROR', 'Choose the property type', 'typeId');
    // coordinates are optional decimal degrees ("30.0444"); both or neither, inside the valid range
    const pt = checkCoords(ctx, data); const lat = pt?.lat, lng = pt?.lng;
    // the advert title is built from type + area + place when left empty (the owner can still type their own); the map links come from the one map point
    const out: Record<string, unknown> = { ...data, inProject: !!proj };
    if (!String(data.title ?? '').trim()) {
      const ty = data.typeId ? await ctx.get(String(data.typeId)) : undefined, lo = await ctx.get(String(data.locationId));
      out.title = (proj && data.unitNumber ? `${proj.data.name} — ${data.unitNumber}` : [ty?.data.name, data.area ? `${data.area} m²` : '', lo?.data.name].filter(Boolean).join(' ')).slice(0, 160) || 'Property';
    }
    if (lat && lng) { out.lat = lat; out.lng = lng; out.mapUrl = `https://www.google.com/maps?q=${lat},${lng}`; out.mapEmbedUrl = `https://maps.google.com/maps?q=${lat},${lng}&z=15&output=embed`; }
    const items = ((data.amenities as { item: string }[] | undefined) ?? []).map((a) => a.item);
    if (new Set(items).size !== items.length) ctx.fail(400, 'VALIDATION_ERROR', 'Each amenity can be chosen once', 'amenities');
    const st = String(data.status ?? 'available');
    if (action === 'create' && !AVAIL.includes(st)) ctx.fail(409, 'INVALID_TRANSITION', 'New properties are available or inactive');
    if (existing && st !== existing.data.status && !(AVAIL.includes(st) && AVAIL.includes(String(existing.data.status)))) ctx.fail(409, 'IMMUTABLE', 'Availability is managed by sales and rental contracts');
    return out;
  },
  public: { fields: ['title', 'purpose', 'typeId', 'locationId', 'projectId', 'buildingId', 'phaseId', 'unitNumber', 'price', 'area', 'bedrooms', 'bathrooms', 'floor', 'finishing', 'description', 'features', 'amenities', 'images', 'featured', 'address', 'lat', 'lng', 'mapUrl', 'mapEmbedUrl', 'videoUrl'],
    filter: { status: 'available' }, filterable: ['purpose', 'typeId', 'locationId', 'projectId', 'buildingId', 'phaseId', 'price', 'area', 'bedrooms', 'bathrooms', 'featured'] } };

// Units are properties now (migration 0028 moved them, same ids). The definition stays so older links and exports keep working; new ones are not made here.
const unit: EntityDef = { key: 'unit', module: 'units', labelEn: 'Unit', labelAr: 'وحدة', titleField: 'unitNumber', subtitleField: '$code', autoCode: 'UN-', noCreate: true, searchFields: ['unitNumber'], filterable: ['projectId', 'status', 'bedrooms', 'price'],
  fields: { projectId: { type: 'ref', entity: 'project', required: true }, unitNumber: { type: 'string', required: true }, floor: { type: 'int', min: -5, max: 200 }, area: { type: 'int', min: 0 },
    bedrooms: { type: 'int', min: 0, max: 50 }, bathrooms: { type: 'int', min: 0, max: 50 }, price: { type: 'money' }, status: { type: 'enum', values: ['available', 'reserved', 'sold'], default: 'available' } },
  beforeSave: (ctx, { action, data, existing }) => { if ((action === 'create' && data.status !== 'available') || (existing && data.status !== existing.data.status && existing.data.status !== 'available' && data.status !== 'available')) ctx.fail(409, 'IMMUTABLE', 'Unit availability is managed by sales'); },
  public: { fields: ['projectId', 'unitNumber', 'floor', 'area', 'bedrooms', 'bathrooms', 'price'], filter: { status: 'available' }, filterable: ['projectId', 'bedrooms', 'price', 'area'] } };

const broker: EntityDef = { key: 'broker', module: 'brokers', labelEn: 'Broker', labelAr: 'وسيط', titleField: 'name', searchFields: ['name', 'phone', 'email'], filterable: ['active'],
  fields: { name: { type: 'string', required: true }, phone: { type: 'phone' }, email: { type: 'email' }, commissionBp: { type: 'int', min: 0, max: 10000, default: 250 }, active: { type: 'bool', default: true }, takesLeads: { type: 'bool', default: false } },
  public: { fields: ['name', 'phone', 'email'], filter: { active: true } } };
const client: EntityDef = { key: 'client', module: 'clients', labelEn: 'Client', labelAr: 'عميل', titleField: 'name', subtitleField: '$code', autoCode: 'CL-', searchFields: ['name', 'phone', 'email'], filterable: ['type'],
  fields: { name: { type: 'string', required: true }, phone: { type: 'phone' }, email: { type: 'email' }, type: { type: 'enum', values: ['buyer', 'tenant', 'investor', 'seller', 'landlord'], default: 'buyer' }, notes: { type: 'text' },
    // what the client is looking for (customer requirements)
    wantsPurpose: { type: 'enum', values: ['sale', 'rent'] }, preferredLocationId: { type: 'ref', entity: 'location' }, preferredTypeId: { type: 'ref', entity: 'propertyType' },
    budgetMin: { type: 'money' }, budgetMax: { type: 'money' }, minBedrooms: { type: 'int', min: 0, max: 50 }, requirements: { type: 'text' } } };
const OPEN_LEAD = ['new', 'contacted', 'viewing', 'negotiation'];
/** A new lead with nobody on it goes to the active broker who takes leads and has the fewest open ones (ties: the one who had a lead longest ago). */
async function nextBroker(ctx: HookCtx): Promise<string | undefined> {
  const brokers = (await ctx.find('broker', { active: true })).filter((b) => b.data.takesLeads === true); if (!brokers.length) return undefined;
  const load = await mapSeq(brokers, async (b) => { const ls = await ctx.find('lead', { brokerId: b.id }); return { id: b.id, open: ls.filter((l) => OPEN_LEAD.includes(String(l.data.stage))).length, last: ls.reduce((m, l) => (l.createdAt > m ? l.createdAt : m), '') }; });
  load.sort((a, b) => a.open - b.open || a.last.localeCompare(b.last) || a.id.localeCompare(b.id)); return load[0].id;
}
const OWN = { roles: ['sales_rep', 'broker'], field: 'brokerId', from: 'broker' }; // a salesperson works their own leads, viewings and follow-ups (their broker record has their login e-mail)
const lead: EntityDef = { key: 'lead', module: 'leads', labelEn: 'Lead', labelAr: 'عميل محتمل', titleField: 'name', subtitleField: '$code', autoCode: 'LD-', searchFields: ['name', 'phone', 'email'], filterable: ['stage', 'brokerId', 'source'],
  immutableWhen: { field: 'stage', values: ['won', 'lost'] }, ownRows: OWN,
  beforeSave: async (ctx, { action, data }) => { if (action === 'create' && !data.brokerId) { const b = await nextBroker(ctx); if (b) return { ...data, brokerId: b }; } },
  fields: { name: { type: 'string', required: true }, phone: { type: 'phone' }, email: { type: 'email' }, source: { type: 'enum', values: ['website', 'referral', 'walk_in', 'call', 'social', 'other'], default: 'other' },
    propertyId: { type: 'ref', entity: 'property' }, brokerId: { type: 'ref', entity: 'broker' }, stage: { type: 'enum', values: ['new', 'contacted', 'viewing', 'negotiation', 'won', 'lost'], default: 'new' }, budget: { type: 'money' }, notes: { type: 'text' } } };
const inquiry: EntityDef = { key: 'inquiry', module: 'inquiries', labelEn: 'Inquiry', labelAr: 'استفسار', titleField: 'name', searchFields: ['name', 'phone', 'email', 'message'], filterable: ['status', 'propertyId'],
  fields: { name: { type: 'string', required: true }, phone: { type: 'phone', required: true }, email: { type: 'email' }, propertyId: { type: 'ref', entity: 'property' }, message: { type: 'text' }, status: { type: 'enum', values: ['new', 'handled'], default: 'new' } } };

const VIEW_NEXT: Record<string, string[]> = { requested: ['scheduled', 'cancelled'], scheduled: ['done', 'no_show', 'cancelled'] };
const viewing: EntityDef = { key: 'viewing', module: 'viewings', labelEn: 'Viewing', labelAr: 'معاينة', titleField: '$code', subtitleField: 'status', autoCode: 'VW-', searchFields: ['visitorName', 'visitorPhone'],
  filterable: ['status', 'propertyId', 'unitId', 'brokerId', 'leadId', 'date'], immutableWhen: { field: 'status', values: ['done', 'cancelled', 'no_show'] }, ownRows: OWN,
  fields: { propertyId: { type: 'ref', entity: 'property' }, unitId: { type: 'ref', entity: 'unit' }, leadId: { type: 'ref', entity: 'lead', required: true }, clientId: { type: 'ref', entity: 'client' }, brokerId: { type: 'ref', entity: 'broker' },
    date: { type: 'date', required: true }, startTime: { type: 'time' }, visitorName: { type: 'string' }, visitorPhone: { type: 'phone' }, notes: { type: 'text' },
    status: { type: 'enum', values: ['requested', 'scheduled', 'done', 'no_show', 'cancelled'], default: 'requested' } },
  beforeSave: async (ctx, { action, data, existing }) => {
    if (action === 'create') {
      if (!!data.propertyId === !!data.unitId) ctx.fail(400, 'VALIDATION_ERROR', 'Provide exactly one of propertyId or unitId', ['propertyId', 'unitId']);
      const t = (await ctx.get(String(data.propertyId ?? data.unitId)))!; if (t.entityType === 'property') await releaseExpiredHolds(ctx, t.id);
      if (!['available', 'held'].includes(String((await ctx.get(t.id))!.data.status))) ctx.fail(409, 'NOT_AVAILABLE', 'This property/unit is not available for viewing');
      if (!['requested', 'scheduled'].includes(String(data.status ?? 'requested'))) ctx.fail(409, 'INVALID_TRANSITION', 'New viewings are requested or scheduled');
    } else {
      const prev = String(existing!.data.status), next = String(data.status);
      if (next !== prev && !VIEW_NEXT[prev]?.includes(next)) ctx.fail(409, 'INVALID_TRANSITION', `Cannot change viewing from ${prev} to ${next}`);
      if (data.propertyId !== existing!.data.propertyId || data.unitId !== existing!.data.unitId) ctx.fail(409, 'IMMUTABLE', 'The viewed property cannot be changed');
    }
    if (data.status === 'scheduled') { // a scheduled viewing needs a broker and a time, and a broker cannot be in two places at once
      if (!data.brokerId || !data.startTime) ctx.fail(400, 'VALIDATION_ERROR', 'A scheduled viewing needs a broker and a start time', ['brokerId', 'startTime']);
      const clash = (await ctx.find('viewing', { brokerId: data.brokerId, date: data.date, startTime: data.startTime, status: 'scheduled' })).filter((v) => v.id !== existing?.id);
      if (clash.length) ctx.fail(409, 'BROKER_BUSY', 'This broker already has a viewing at that time');
    }
  },
  afterSave: async (ctx, { record, previous }) => {
    if (record.data.status !== 'scheduled' || previous?.data.status === 'scheduled' || !record.data.leadId) return;
    const lead = await ctx.get(String(record.data.leadId)); if (lead && ['new', 'contacted'].includes(String(lead.data.stage))) await ctx.patch(lead.id, { stage: 'viewing' });
  } };

const followUp: EntityDef = { key: 'followUp', module: 'followUps', labelEn: 'Follow-up', labelAr: 'متابعة', titleField: 'type', subtitleField: 'nextActionDate', searchFields: ['note'], filterable: ['leadId', 'type', 'brokerId'], noDelete: true, ownRows: OWN,
  fields: { leadId: { type: 'ref', entity: 'lead', required: true }, type: { type: 'enum', values: ['call', 'whatsapp', 'meeting', 'email', 'note'], required: true }, note: { type: 'text', required: true }, nextActionDate: { type: 'date' },
    brokerId: { type: 'ref', entity: 'broker', readonly: true, hidden: true } },
  beforeSave: async (ctx, { data }) => ({ ...data, brokerId: (await ctx.get(String(data.leadId)))?.data.brokerId ?? data.brokerId }) }; // the follow-up belongs to whoever works the lead

async function target(ctx: HookCtx, d: Record<string, unknown>): Promise<RecordRow> {
  const id = String(d.propertyId ?? d.unitId);
  return (await ctx.get(id))!;
}
const DEAL_NEXT: Record<string, string[]> = { reserved: ['contracted', 'cancelled'], contracted: ['completed', 'cancelled'] };
const saleDeal: EntityDef = { key: 'saleDeal', module: 'sales', labelEn: 'Sale deal', labelAr: 'صفقة بيع', titleField: '$code', subtitleField: 'status', autoCode: 'SD-', filterable: ['status', 'brokerId', 'clientId'],
  immutableWhen: { field: 'status', values: ['completed', 'cancelled'] },
  fields: { propertyId: { type: 'ref', entity: 'property' }, unitId: { type: 'ref', entity: 'unit' }, clientId: { type: 'ref', entity: 'client', required: true }, brokerId: { type: 'ref', entity: 'broker', required: true },
    price: { type: 'money', min: 1, required: true }, status: { type: 'enum', values: ['reserved', 'contracted', 'completed', 'cancelled'], default: 'reserved' }, completedAt: { type: 'datetime', readonly: true }, notes: { type: 'text' } },
  beforeSave: async (ctx, { action, data, existing }) => {
    if (action === 'create') {
      if (!!data.propertyId === !!data.unitId) ctx.fail(400, 'VALIDATION_ERROR', 'Provide exactly one of propertyId or unitId', ['propertyId', 'unitId']);
      const t = await target(ctx, data);
      if (t.entityType === 'property') await buyable(ctx, t.id, data.clientId); // available, or held for this same client
      else if (t.data.status !== 'available') ctx.fail(409, 'NOT_AVAILABLE', 'This property/unit is not available for sale');
      return { ...data, status: 'reserved' };
    }
    const prev = String(existing!.data.status), next = String(data.status);
    if (next !== prev && !DEAL_NEXT[prev]?.includes(next)) ctx.fail(409, 'INVALID_TRANSITION', `Cannot change deal from ${prev} to ${next}`);
    return { ...data, propertyId: existing!.data.propertyId, unitId: existing!.data.unitId };
  },
  afterSave: async (ctx, { action, record, previous }) => {
    const t = await target(ctx, record.data);
    if (action === 'create') { const h = t.entityType === 'property' ? await holdFor(ctx, t.id, record.data.clientId) : undefined; if (h) await ctx.patch(h.id, { status: 'converted' }); return void await ctx.patch(t.id, { status: 'reserved' }); }
    if (record.data.status === previous!.data.status) return;
    if (record.data.status === 'cancelled') await ctx.patch(t.id, { status: 'available' });
    if (record.data.status === 'completed') {
      await ctx.patch(t.id, { status: 'sold' }); await ctx.patch(record.id, { completedAt: ctx.now.toISOString() });
      const broker = (await ctx.get(String(record.data.brokerId)))!;
      await ctx.create('commission', { dealId: record.id, brokerId: broker.id, amount: applyBasisPoints(Number(record.data.price), Number(broker.data.commissionBp ?? 0)), status: 'pending' });
    }
  } };

const rentalContract: EntityDef = { key: 'rentalContract', module: 'rentals', labelEn: 'Rental contract', labelAr: 'عقد إيجار', titleField: '$code', subtitleField: 'status', autoCode: 'RC-', filterable: ['status', 'propertyId', 'clientId'],
  immutableWhen: { field: 'status', values: ['ended', 'terminated'] },
  fields: { propertyId: { type: 'ref', entity: 'property', required: true }, clientId: { type: 'ref', entity: 'client', required: true }, brokerId: { type: 'ref', entity: 'broker' },
    monthlyRent: { type: 'money', min: 1, required: true }, deposit: { type: 'money', default: 0 }, startDate: { type: 'date', required: true }, endDate: { type: 'date', required: true },
    status: { type: 'enum', values: ['active', 'ended', 'terminated'], default: 'active' } },
  beforeSave: async (ctx, { action, data, existing }) => {
    if (String(data.endDate) <= String(data.startDate)) ctx.fail(400, 'VALIDATION_ERROR', 'endDate must be after startDate', 'endDate');
    if (action === 'create') {
      const p = (await ctx.get(String(data.propertyId)))!;
      if (p.data.purpose !== 'rent' || p.data.status !== 'available') ctx.fail(409, 'NOT_AVAILABLE', 'This property is not available for rent');
      return { ...data, status: 'active' };
    }
    return { ...data, propertyId: existing!.data.propertyId };
  },
  afterSave: async (ctx, { action, record }) => {
    if (action === 'create') await ctx.patch(String(record.data.propertyId), { status: 'rented' });
    else if (record.data.status !== 'active') await ctx.patch(String(record.data.propertyId), { status: 'available' });
  } };

const commission: EntityDef = { key: 'commission', module: 'commissions', labelEn: 'Commission', labelAr: 'عمولة', titleField: '$code', subtitleField: 'status', autoCode: 'CM-', noCreate: true, noDelete: true,
  filterable: ['status', 'brokerId'], immutableWhen: { field: 'status', values: ['paid'] },
  fields: { dealId: { type: 'ref', entity: 'saleDeal', readonly: true }, brokerId: { type: 'ref', entity: 'broker', readonly: true }, amount: { type: 'money', readonly: true },
    status: { type: 'enum', values: ['pending', 'paid'], default: 'pending' }, paidAt: { type: 'datetime', readonly: true } },
  beforeSave: (ctx, { data, existing }) => { if (data.status === 'paid' && existing!.data.status !== 'paid') return { ...data, paidAt: ctx.now.toISOString() }; },
  afterSave: async (ctx, { record, previous }) => { // paying the broker is an office expense, written once
    if (record.data.status === 'paid' && previous?.data.status !== 'paid' && !(await ctx.find('expense', { commissionId: record.id })).length) await ctx.createFull('expense', { category: 'commission', amount: record.data.amount, commissionId: record.id, paidTo: (await ctx.get(String(record.data.brokerId)))?.data.name, note: record.code });
  } };

const document: EntityDef = { key: 'document', module: 'documents', labelEn: 'Document', labelAr: 'مستند', titleField: 'title', searchFields: ['title'], filterable: ['type', 'dealId', 'clientId', 'propertyId'],
  fields: { title: { type: 'string', required: true }, type: { type: 'enum', values: ['contract', 'id', 'deed', 'other'], default: 'other' }, url: { type: 'url', required: true },
    dealId: { type: 'ref', entity: 'saleDeal' }, clientId: { type: 'ref', entity: 'client' }, propertyId: { type: 'ref', entity: 'property' } } };

export const realestate: ProductDef = {
  slug: 'realestate',
  entities: [propertyType, location, project, property, unit, broker, client, lead, followUp, inquiry, viewing, saleDeal, rentalContract, commission, document, ...REALESTATE_EXT_ENTITIES, ...REALESTATE_MORE_ENTITIES],
  roles: {
    sales_manager: { labelEn: 'Sales manager', labelAr: 'مدير مبيعات', modules: { properties: ['read', 'create', 'update'], units: ['read', 'create', 'update'], projects: ['read'], clients: ['read', 'create', 'update'], leads: ['read', 'create', 'update'], followUps: ['read', 'create'], inquiries: ['read', 'update'], viewings: ['read', 'create', 'update'], sales: ['read', 'create', 'update'], rentals: ['read', 'create', 'update'], commissions: ['read'], brokers: ['read', 'create', 'update'], documents: ['read', 'create'], installments: ['read'], reports: ['read'], holds: ['read', 'create', 'update'], quotes: ['read', 'create', 'update', 'approve'], expenses: ['read'] } },
    sales_rep: { labelEn: 'Sales representative', labelAr: 'مندوب مبيعات', modules: { properties: ['read'], units: ['read'], projects: ['read'], clients: ['read', 'create', 'update'], leads: ['read', 'create', 'update'], followUps: ['read', 'create'], inquiries: ['read', 'update'], viewings: ['read', 'create', 'update'], brokers: ['read'], holds: ['read', 'create', 'update'], quotes: ['read', 'create', 'update'] } },
    accountant: { labelEn: 'Accountant', labelAr: 'محاسب', modules: { installments: ['read', 'create', 'update'], sales: ['read'], rentals: ['read'], clients: ['read'], commissions: ['read', 'update'], properties: ['read'], units: ['read'], documents: ['read'], reports: ['read'], expenses: ['read', 'create'], quotes: ['read'] } },
    project_manager: { labelEn: 'Project manager', labelAr: 'مدير مشروع', modules: { projects: ['read', 'create', 'update'], units: ['read', 'create', 'update'], properties: ['read'], maintenance: ['read', 'create', 'update'], documents: ['read', 'create'], clients: ['read'] } },
    broker: { labelEn: 'Broker', labelAr: 'وسيط', modules: { properties: ['read'], units: ['read'], projects: ['read'], leads: ['read', 'create', 'update'], followUps: ['read', 'create'], viewings: ['read', 'create'], quotes: ['read', 'create'] } },
  },
  kpis: [
    { key: 'propertiesAvailable', labelEn: 'Available properties', labelAr: 'عقارات متاحة', entity: 'property', agg: 'count', where: { status: 'available' } },
    { key: 'unitsAvailable', labelEn: 'Available project units', labelAr: 'وحدات مشروعات متاحة', entity: 'property', agg: 'count', where: { status: 'available', inProject: true } },
    { key: 'leadsOpen', labelEn: 'Open leads', labelAr: 'عملاء محتملون', entity: 'lead', agg: 'count', where: { stage: ['new', 'contacted', 'viewing', 'negotiation'] } },
    { key: 'salesValueMonth', labelEn: 'Sales this month', labelAr: 'مبيعات الشهر', entity: 'saleDeal', agg: 'sum', field: 'price', where: { status: 'completed' }, period: 'month', dateField: 'completedAt', money: true },
    { key: 'rentalsActive', labelEn: 'Active rentals', labelAr: 'إيجارات سارية', entity: 'rentalContract', agg: 'count', where: { status: 'active' } },
    { key: 'receivables', labelEn: 'Outstanding instalments', labelAr: 'أقساط مستحقة', entity: 'installment', agg: 'sum', field: 'amount', minusField: 'paidAmount', where: { status: ['pending', 'partial'] }, money: true },
    { key: 'maintenanceOpen', labelEn: 'Open maintenance', labelAr: 'صيانة مفتوحة', entity: 'maintenanceRequest', agg: 'count', where: { status: ['open', 'assigned', 'in_progress'] } },
    { key: 'commissionsPending', labelEn: 'Pending commissions', labelAr: 'عمولات مستحقة', entity: 'commission', agg: 'sum', field: 'amount', where: { status: 'pending' }, money: true },
  ],
  reports: [
    { key: 'propertiesByStatus', labelEn: 'Properties by status', labelAr: 'العقارات حسب الحالة', entity: 'property', groupBy: 'status', agg: 'count' },
    { key: 'leadsByStage', labelEn: 'Leads by stage', labelAr: 'العملاء المحتملون حسب المرحلة', entity: 'lead', groupBy: 'stage', agg: 'count' },
    // lead performance: totals and outcomes per source and per broker (the screen turns these into win rates)
    { key: 'leadsBySource', labelEn: 'Leads by source', labelAr: 'العملاء المحتملون حسب المصدر', entity: 'lead', groupBy: 'source', agg: 'count' },
    { key: 'leadsWonBySource', labelEn: 'Won leads by source', labelAr: 'العملاء المكسوبون حسب المصدر', entity: 'lead', groupBy: 'source', agg: 'count', where: { stage: 'won' } },
    { key: 'leadsLostBySource', labelEn: 'Lost leads by source', labelAr: 'العملاء الخاسرون حسب المصدر', entity: 'lead', groupBy: 'source', agg: 'count', where: { stage: 'lost' } },
    { key: 'leadsByBroker', labelEn: 'Leads by broker', labelAr: 'العملاء المحتملون حسب الوسيط', entity: 'lead', groupBy: 'brokerId', agg: 'count' },
    { key: 'leadsWonByBroker', labelEn: 'Won leads by broker', labelAr: 'العملاء المكسوبون حسب الوسيط', entity: 'lead', groupBy: 'brokerId', agg: 'count', where: { stage: 'won' } },
    { key: 'leadsLostByBroker', labelEn: 'Lost leads by broker', labelAr: 'العملاء الخاسرون حسب الوسيط', entity: 'lead', groupBy: 'brokerId', agg: 'count', where: { stage: 'lost' } },
    { key: 'installmentsByStatus', labelEn: 'Instalments by status', labelAr: 'الأقساط حسب الحالة', entity: 'installment', groupBy: 'status', agg: 'count' },
    { key: 'maintenanceByStatus', labelEn: 'Maintenance by status', labelAr: 'الصيانة حسب الحالة', entity: 'maintenanceRequest', groupBy: 'status', agg: 'count' },
    { key: 'dealsByStatus', labelEn: 'Deals by status', labelAr: 'الصفقات حسب الحالة', entity: 'saleDeal', groupBy: 'status', agg: 'count' },
    { key: 'salesByBroker', labelEn: 'Broker performance (sales value)', labelAr: 'أداء الوسطاء', entity: 'saleDeal', groupBy: 'brokerId', agg: 'sum', field: 'price', where: { status: 'completed' } },
  ],
  publicForms: [{ key: 'propertyInquiry', entity: 'inquiry', fields: ['name', 'phone', 'email', 'propertyId', 'message'] }],
  publicActions: [
    /** A visitor asks to view a property: creates (or reuses, by phone) a website lead and a `requested` viewing the sales team confirms. */
    { key: 'viewingRequest', method: 'POST', write: true, status: 201, handler: async (ctx, b) => {
      const v = validateData({ fields: { name: { type: 'string', required: true }, phone: { type: 'phone', required: true }, email: { type: 'email' } } }, b.visitor, { partial: false });
      if (Object.keys(v.errors).length) ctx.fail(400, 'VALIDATION_ERROR', Object.entries(v.errors).map(([k, m]) => `${k} ${m}`).join('; '));
      const t = await ctx.get(String(b.propertyId ?? b.unitId ?? ''));
      if (!t || !['property', 'unit'].includes(t.entityType) || t.data.status !== 'available') ctx.fail(409, 'NOT_AVAILABLE', 'This property is not available for viewing');
      const lead = (await ctx.find('lead', { phone: v.data.phone })).find((l) => !['won', 'lost'].includes(String(l.data.stage)))
        ?? await ctx.createFull('lead', { name: v.data.name, phone: v.data.phone, email: v.data.email, source: 'website', propertyId: t!.entityType === 'property' ? t!.id : undefined });
      const vw = await ctx.createFull('viewing', { [t!.entityType === 'property' ? 'propertyId' : 'unitId']: t!.id, leadId: lead.id, date: b.date, startTime: b.startTime || undefined, visitorName: v.data.name, visitorPhone: v.data.phone, notes: b.message || undefined, status: 'requested' });
      await notifyTenant(ctx.db, ctx.tenantId, 'viewing', `New viewing request ${vw.code}`, `${v.data.name} — ${String(b.date)}`);
      return { code: vw.code, status: vw.data.status, date: vw.data.date };
    } },
  ],
  employeeModules: { properties: ['read', 'create', 'update'], units: ['read', 'create', 'update'], projects: ['read'], propertyTypes: ['read'], locations: ['read'], brokers: ['read'], clients: ['read', 'create', 'update'],
    leads: ['read', 'create', 'update'], followUps: ['read', 'create', 'update'], viewings: ['read', 'create', 'update'], inquiries: ['read', 'update'], sales: ['read', 'create', 'update'], rentals: ['read', 'create', 'update'], documents: ['read', 'create'], holds: ['read', 'create', 'update'], quotes: ['read', 'create', 'update'] },
};
