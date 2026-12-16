/**
 * P1-1: the essential side menu. For each product, the daily-work pages in the order they are used. A role sees only the
 * ones its permissions already show in the full menu; when fewer than the cap are left, the role's own screens fill the rest
 * in menu order. Nothing is removed: every other page stays under «كل الأقسام» (all sections).
 */
export const ESSENTIAL_MAX = 12;

export const ESSENTIAL: Record<string, string[]> = {
  medical: ['/app/today', '/app/board', '/app/calendar', '/app/inbox', '/app/e/patient', '/app/e/invoice', '/app/pharmacy', '/app/lab', '/app/radiology', '/app/dental', '/app/clinic-reports'],
  realestate: ['/app/board', '/app/board?b=leads', '/app/board?b=viewings', '/app/property-new', '/app/e/property', '/app/collections', '/app/contracts', '/app/e/client', '/app/estate-money', '/app/commissions', '/app/lead-performance'],
  ecommerce: ['/app/board', '/app/e/order', '/app/e/product', '/app/e/customer', '/app/payments', '/app/e/stockMovement', '/app/e/returnRequest', '/app/e/coupon', '/app/e/invoice', '/app/e/category'],
  restaurant: ['/app/pos', '/app/floor', '/app/kitchen', '/app/board', '/app/e/reservation', '/app/e/shift', '/app/treasury', '/app/e/menuItem', '/app/e/ingredient', '/app/e/purchase', '/app/food-cost'],
  automotive: ['/app/board', '/app/workorders', '/app/counter', '/app/board?b=requests', '/app/e/customer', '/app/e/vehicle', '/app/e/sparePart', '/app/e/invoice', '/app/e/appointment', '/app/warranties', '/app/e-invoice'],
  learning: ['/app/timetable', '/app/board', '/app/course-builder', '/app/e/student', '/app/e/enrollment', '/app/e/classAttendance', '/app/e/feeInvoice', '/app/e/feePayment', '/app/e/studentGroup', '/app/e/course', '/app/e/exam'],
  construction: ['/app/projects', '/app/board', '/app/crew', '/app/estimates', '/app/e/project', '/app/e/siteReport', '/app/e/expense', '/app/e/materialMovement', '/app/e/invoice', '/app/e/purchaseOrder', '/app/e/client'],
  booking: ['/app/book', '/app/board', '/app/calendar', '/app/e/appointment', '/app/e/customer', '/app/e/service', '/app/e/staff', '/app/e/payment', '/app/salon-stock', '/app/e/campaign', '/app/e/membership'],
  fleet: ['/app/board', '/app/e/shipment', '/app/routes', '/app/cash', '/app/e/shippingRequest', '/app/e/customer', '/app/e/driver', '/app/proofs', '/app/e/incident', '/app/e/merchantSettlement', '/app/driver-accounts'],
  business: ['/app/board', '/app/work', '/app/quotations', '/app/e/customer', '/app/e/invoice', '/app/finance', '/app/studio', '/app/reports', '/app/attendance', '/app/e/leaveRequest', '/app/stock'],
};

export interface MenuItem { href: string; text: string; exact?: boolean; settings?: boolean }

/**
 * The essential links out of the role's full menu (already permission-filtered and free of duplicates):
 * the dashboard, then the product's list, then the role's other non-settings pages in menu order, up to the cap.
 * Returns null when the whole menu already fits, so there is nothing to hide.
 */
export function essentialOf(product: string, items: MenuItem[], max = ESSENTIAL_MAX): Set<string> | null {
  if (items.length <= max) return null;
  const has = new Map(items.map((i) => [i.href, i])); const out = new Set<string>();
  const add = (h: string) => { const i = has.get(h); if (i && !i.settings && out.size < max) out.add(h); };
  add('/app'); for (const h of ESSENTIAL[product] ?? []) add(h); for (const i of items) add(i.href);
  return out;
}
