import type { EntityDef, HookCtx, RecordRow } from '../framework';
import { mapSeq } from '../../async-seq';

/* Egyptian e-invoicing (ETA, plan 7.3): the company's registration with the Tax Authority, and one row per document sent.
 * The document itself is built from a counter sale, a sale return (credit note) or a workshop invoice by buildEtaDocument below;
 * sending it (token, signature, submission) lives in eta-routes.ts. The client secret is never stored here: see eta-routes.ts. */

export const etaProfile: EntityDef = { key: 'etaProfile', module: 'eInvoice', labelEn: 'E-invoice registration', labelAr: 'بيانات الفاتورة الإلكترونية', titleField: 'companyName', subtitleField: 'rin',
  fields: { companyName: { type: 'string', required: true, max: 200 }, rin: { type: 'string', required: true, max: 9 }, activityCode: { type: 'string', required: true, max: 4 },
    branchCode: { type: 'string', default: '0', max: 10 }, governate: { type: 'string', required: true, max: 100 }, regionCity: { type: 'string', required: true, max: 100 }, street: { type: 'string', required: true, max: 200 }, buildingNumber: { type: 'string', required: true, max: 50 },
    defaultItemCode: { type: 'string', required: true, max: 100 }, environment: { type: 'enum', values: ['preprod', 'prod'], default: 'preprod', valueLabels: { preprod: ['تجريبية (ما قبل الإنتاج)', 'Pre-production (test)'], prod: ['فعلية (الإنتاج)', 'Production'] } }, clientId: { type: 'string', max: 100 } },
  beforeSave: async (ctx, { action, data }) => {
    if (action === 'create' && (await ctx.find('etaProfile', {})).length) ctx.fail(409, 'ALREADY_EXISTS', 'The e-invoice registration already exists; edit it instead');
    if (!/^[0-9]{9}$/.test(String(data.rin ?? ''))) ctx.fail(400, 'VALIDATION_ERROR', 'The tax registration number is 9 digits', 'rin');
    if (!/^[0-9]{4}$/.test(String(data.activityCode ?? ''))) ctx.fail(400, 'VALIDATION_ERROR', 'The activity code is 4 digits', 'activityCode');
    return data;
  } };

export const etaSubmission: EntityDef = { key: 'etaSubmission', module: 'eInvoice', labelEn: 'E-invoice submission', labelAr: 'إرسال فاتورة إلكترونية', titleField: 'internalId', subtitleField: 'status', noCreate: true, noUpdate: true, noDelete: true, filterable: ['status', 'refId', 'docType'],
  fields: { refEntity: { type: 'enum', values: ['sale', 'saleReturn', 'invoice'], readonly: true, valueLabels: { sale: ['فاتورة بيع', 'Sale'], saleReturn: ['مرتجع بيع', 'Sale return'], invoice: ['فاتورة ورشة', 'Workshop invoice'] } }, refId: { type: 'string', readonly: true }, internalId: { type: 'string', readonly: true }, docType: { type: 'enum', values: ['I', 'C'], readonly: true, valueLabels: { I: ['فاتورة', 'Invoice'], C: ['إشعار دائن', 'Credit note'] } },
    total: { type: 'money', readonly: true }, status: { type: 'enum', values: ['submitted', 'valid', 'invalid', 'rejected'], readonly: true, valueLabels: { submitted: ['أُرسلت', 'Submitted'], valid: ['مقبولة', 'Valid'], invalid: ['غير صالحة', 'Invalid'], rejected: ['مرفوضة', 'Rejected'] } }, submissionId: { type: 'string', readonly: true }, uuid: { type: 'string', readonly: true },
    error: { type: 'text', readonly: true }, submittedAt: { type: 'datetime', readonly: true } } };

export const ETA_ENTITIES: EntityDef[] = [etaProfile, etaSubmission];

/** One document line before it is turned into ETA's shape: amounts in minor units (piasters). */
interface Line { description: string; itemCode: string; qty: number; unitPrice: number }
const egp = (minor: number) => Math.round(minor) / 100;
const r5 = (n: number) => Math.round(n * 100000) / 100000;

export interface EtaIssue { field: string; en: string; ar: string }
export interface EtaBuilt { document: Record<string, unknown>; issues: EtaIssue[]; internalId: string; total: number; docType: 'I' | 'C' }

/** Builds ETA document v1.0 (or 0.9 unsigned for the pre-production test system) for a sale, a sale return or a workshop invoice, and lists every reason the Tax Authority would refuse it. */
export async function buildEtaDocument(ctx: HookCtx, profile: RecordRow | undefined, entity: 'sale' | 'saleReturn' | 'invoice', src: RecordRow, version: '1.0' | '0.9'): Promise<EtaBuilt> {
  const issues: EtaIssue[] = []; const p = profile?.data ?? {};
  if (!profile) issues.push({ field: 'profile', en: 'Fill in the e-invoice registration first', ar: 'أكمل بيانات التسجيل في الفاتورة الإلكترونية أولًا' });
  const codeOf = async (id: unknown) => String((await ctx.get(String(id ?? '')))?.data.etaCode ?? p.defaultItemCode ?? '');
  const internalId = src.code ?? src.id;
  let lines: Line[] = [], discount = 0, taxBp = 0, customerId: unknown, issuedAt = String(src.data.soldAt ?? src.data.issuedAt ?? src.createdAt), docType: 'I' | 'C' = 'I', refUuid: string | undefined;
  if (entity === 'sale') {
    const d = src.data; lines = await mapSeq((d.items as { partId: string; name: string; qty: number; unitPrice: number }[]), async (i) => ({ description: i.name, itemCode: await codeOf(i.partId), qty: i.qty, unitPrice: i.unitPrice }));
    discount = Number(d.discount ?? 0); taxBp = Number(d.taxBp ?? 0); customerId = d.customerId;
  } else if (entity === 'saleReturn') {
    const s = await ctx.get(String(src.data.saleId)); if (!s) ctx.fail(404, 'NOT_FOUND', 'Sale not found'); const items = s!.data.items as { partId: string; name: string; unitPrice: number }[];
    lines = await mapSeq((src.data.lines as { partId: string; qty: number }[]), async (l) => { const it = items.find((i) => i.partId === l.partId)!; return { description: it.name, itemCode: await codeOf(l.partId), qty: l.qty, unitPrice: it.unitPrice }; });
    const sub = Number(s!.data.subtotal); discount = sub > 0 ? Math.round((lines.reduce((a, l) => a + l.qty * l.unitPrice, 0) * Number(s!.data.discount ?? 0)) / sub) : 0; taxBp = Number(s!.data.taxBp ?? 0); customerId = s!.data.customerId; docType = 'C'; issuedAt = src.createdAt;
    refUuid = (await ctx.find('etaSubmission', { refId: s!.id })).find((x) => x.data.uuid && x.data.status !== 'rejected')?.data.uuid as string | undefined;
    if (!refUuid) issues.push({ field: 'reference', en: 'Send the original sale to the Tax Authority before its return', ar: 'أرسل فاتورة البيع الأصلية لمصلحة الضرائب قبل مرتجعها' });
  } else {
    const w = await ctx.get(String(src.data.workOrderId)); if (!w) ctx.fail(404, 'NOT_FOUND', 'Work order not found'); const d = w!.data;
    lines = [...await mapSeq(((d.serviceItems as { serviceId: string; name: string; qty: number; unitPrice: number }[]) ?? []), async (i) => ({ description: i.name, itemCode: await codeOf(i.serviceId), qty: i.qty, unitPrice: i.unitPrice })),
      ...await mapSeq(((d.partItems as { partId: string; name: string; qty: number; unitPrice: number }[]) ?? []), async (i) => ({ description: i.name, itemCode: await codeOf(i.partId), qty: i.qty, unitPrice: i.unitPrice }))];
    discount = Number(d.discount ?? 0); taxBp = Number(d.taxBp ?? 0); const v = await ctx.get(String(d.vehicleId)); customerId = v?.data.customerId;
  }
  if (!lines.length) issues.push({ field: 'lines', en: 'The document has no lines', ar: 'المستند بدون أصناف' });
  lines.forEach((l, i) => { if (!l.itemCode) issues.push({ field: `lines.${i}`, en: `Line ${i + 1} has no item code`, ar: `الصنف ${i + 1} بدون كود ضريبي` }); });
  // the discount is spread over the lines in proportion to their value, so every line's net and tax add up to the document totals
  const gross = lines.reduce((a, l) => a + l.qty * l.unitPrice, 0); let left = discount;
  const rate = taxBp / 100; let sales = 0, disc = 0, net = 0, tax = 0;
  const invoiceLines = lines.map((l, i) => {
    const salesTotal = l.qty * l.unitPrice; const d = i === lines.length - 1 ? left : gross > 0 ? Math.round((salesTotal * discount) / gross) : 0; left -= d;
    const netTotal = salesTotal - d; const t = Math.round((netTotal * taxBp) / 10000); sales += salesTotal; disc += d; net += netTotal; tax += t;
    return { description: l.description, itemType: 'EGS', itemCode: l.itemCode, unitType: 'EA', quantity: l.qty, internalCode: String(i + 1),
      unitValue: { currencySold: 'EGP', amountEGP: r5(egp(l.unitPrice)) }, salesTotal: r5(egp(salesTotal)), discount: { rate: 0, amount: r5(egp(d)) }, netTotal: r5(egp(netTotal)),
      taxableItems: taxBp ? [{ taxType: 'T1', amount: r5(egp(t)), subType: 'V009', rate }] : [], valueDifference: 0, totalTaxableFees: 0, itemsDiscount: 0, total: r5(egp(netTotal + t)) };
  });
  const c = customerId ? await ctx.get(String(customerId)) : undefined; const taxId = String(c?.data.taxId ?? '').trim(); const total = net + tax;
  const receiver = taxId ? { type: 'B', id: taxId, name: String(c!.data.name), address: { country: 'EG', governate: String(p.governate ?? ''), regionCity: String(p.regionCity ?? ''), street: String(c!.data.address ?? '-'), buildingNumber: '-' } }
    : { type: 'P', id: '', name: String(c?.data.name ?? 'عميل نقدي'), address: { country: 'EG', governate: '', regionCity: '', street: '', buildingNumber: '' } };
  // a person buying for 50,000 EGP or more must be identified by national ID (ETA rule)
  if (!taxId && total >= 5_000_000) issues.push({ field: 'receiver', en: 'A document of 50,000 EGP or more needs the buyer\'s tax or national ID', ar: 'فاتورة بقيمة 50,000 جنيه أو أكثر تحتاج الرقم الضريبي أو القومي للمشتري' });
  const document: Record<string, unknown> = {
    issuer: { type: 'B', id: String(p.rin ?? ''), name: String(p.companyName ?? ''), address: { branchID: String(p.branchCode ?? '0'), country: 'EG', governate: String(p.governate ?? ''), regionCity: String(p.regionCity ?? ''), street: String(p.street ?? ''), buildingNumber: String(p.buildingNumber ?? '') } },
    receiver, documentType: docType, documentTypeVersion: version, dateTimeIssued: new Date(issuedAt).toISOString().replace(/\.\d{3}Z$/, 'Z'), taxpayerActivityCode: String(p.activityCode ?? ''), internalID: internalId,
    ...(refUuid ? { references: [refUuid] } : {}),
    invoiceLines, totalSalesAmount: r5(egp(sales)), totalDiscountAmount: r5(egp(disc)), netAmount: r5(egp(net)), taxTotals: taxBp ? [{ taxType: 'T1', amount: r5(egp(tax)) }] : [], totalAmount: r5(egp(total)), extraDiscountAmount: 0, totalItemsDiscountAmount: 0,
  };
  return { document, issues, internalId, total, docType };
}
