import { CORE_TOOLS, readable, type AiToolDef, type ToolCtx } from './tools';
import { USE_CASE_TOOLS } from './use-cases';

/**
 * Codela AI agents: a NARROWER view of the one assistant, not a second engine. An agent limits which record kinds the existing
 * core tools see and which use-case tools are offered; permissions, consent, confirmation, budget and audit stay the assistant's.
 * The business can switch any agent off (ai_settings.disabled_agents).
 */
export interface Agent { id: string; ar: string; en: string; product?: string; entities?: string[]; useCases?: string[]; dashboard: boolean }
const words = (s: string) => s.split(' ');
const sector = (id: string, product: string, ar: string, en: string): Agent => ({ id, product, ar, en, dashboard: true });

export const AGENTS: Agent[] = [
  { id: 'finance', ar: 'وكيل المالية', en: 'Finance agent', dashboard: true, useCases: ['business_overdue_summary'],
    entities: words('invoice payment paymentReversal expense cashAccount ledgerAccount journalEntry ledgerEntry installment installmentPayment commission supplierPayment supplierBill supplierBillPayment refund feeInvoice feePayment feeRefund teacherPayout centerExpense payrollRun cashCollection cashHandover fleetExpense merchantSettlement sale salePayment orderPayment shift insuranceClaim progressClaim budgetLine projectCost') },
  { id: 'sales', ar: 'وكيل المبيعات', en: 'Sales agent', dashboard: false, useCases: ['business_sales_pipeline', 'estate_match_listings'],
    entities: words('lead deal client customer quotation priceQuote saleDeal salesTarget followUp inquiry order sale coupon viewing quoteRequest') },
  { id: 'marketing', ar: 'وكيل التسويق', en: 'Marketing agent', dashboard: false,
    entities: words('campaign contentPlan contentItem socialAccount customerSegment coupon promotion loyaltyEntry inquiry lead') },
  { id: 'hr', ar: 'وكيل الموارد البشرية', en: 'HR agent', dashboard: false, useCases: ['business_leave_overview'],
    entities: words('employee department leaveRequest attendance payrollRun performanceReview job jobApplication staff timeOff schedule technician worker instructor doctor doctorLeave teacherPayRule') },
  { id: 'inventory', ar: 'وكيل المخزون', en: 'Inventory agent', dashboard: false, useCases: ['auto_low_stock', 'restaurant_purchase_forecast'],
    entities: words('product variant stockMovement sparePart partMovement partTransfer partCount purchaseOrder purchase supplier warehouse material materialMovement materialTransfer warehouseStockLedger ingredient ingredientMovement ingredientTransfer branchStockLedger medication medicationMovement transfer stockCount') },
  { id: 'operations', ar: 'وكيل العمليات', en: 'Operations agent', dashboard: true,
    entities: words('appointment order shipment lineTrip deliveryRoute incident workOrder project task reservation kitchenTicket maintenanceRequest classSession milestone siteReport') },
  sector('medical', 'medical', 'الوكيل الطبي', 'Medical agent'),
  sector('restaurant', 'restaurant', 'وكيل المطعم', 'Restaurant agent'),
  sector('estate', 'realestate', 'وكيل العقارات', 'Estate agent'),
  sector('auto', 'automotive', 'وكيل السيارات', 'Auto agent'),
];

/** The context an agent's core tools run in: the same user, a product narrowed to the agent's record kinds. */
const scoped = (ctx: ToolCtx, a: Agent): ToolCtx => (a.entities ? { ...ctx, product: { ...ctx.product, entities: ctx.product.entities.filter((e) => a.entities!.includes(e.key)) } } : ctx);

/** Agents this user can use on this product: a sector agent only on its product, a role agent only if the user can read something of it. */
export const agentsFor = (ctx: ToolCtx): Agent[] => AGENTS.filter((a) => (!a.product || a.product === ctx.product.slug) && readable(scoped(ctx, a)).length > 0);

export function agentTools(ctx: ToolCtx, a: Agent): { tools: AiToolDef[]; view: ToolCtx } {
  const view = scoped(ctx, a);
  // `proposals` is the same array in both contexts, so suggestions made through an agent reach the response
  const core = CORE_TOOLS.filter((t) => a.dashboard || (t.name !== 'dashboard' && t.name !== 'outlook')).map((t): AiToolDef => ({
    ...t, applies: () => t.applies(view), schema: () => t.schema(view), run: (_c, i) => t.run(view, i),
  }));
  // use cases already name their product and permission; they keep the full product so referenced names still resolve
  return { tools: [...core, ...USE_CASE_TOOLS.filter((t) => !a.useCases ? !!a.product : a.useCases.includes(t.name))], view };
}
