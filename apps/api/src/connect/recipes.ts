/*
 * Ready-made integration recipes (the "marketplace" of Codela Connect): each one is a named set of events for a common link to an
 * outside system. The receiver is the customer's own program or a connector service, so a recipe only fills in the webhook
 * form; it adds no second delivery path. A recipe lists only events this business's product really has.
 */
interface Recipe { id: string; ar: string; en: string; descAr: string; descEn: string; entities: string[]; actions: string[] }
const RECIPES: Recipe[] = [
  { id: 'accounting', ar: 'مزامنة الفواتير مع نظام المحاسبة', en: 'Send invoices to accounting', descAr: 'كل فاتورة أو دفعة جديدة أو متغيرة تصل لنظام المحاسبة.', descEn: 'Every new or changed invoice and payment reaches the accounting system.', entities: ['invoice', 'payment', 'bill'], actions: ['created', 'updated', 'status_changed'] },
  { id: 'crm', ar: 'مزامنة العملاء مع CRM خارجي', en: 'Send customers to an outside CRM', descAr: 'العملاء والصفقات والعملاء المحتملون الجدد أو المعدّلون.', descEn: 'New or changed customers, deals and leads.', entities: ['customer', 'lead', 'deal', 'client'], actions: ['created', 'updated'] },
  { id: 'stock', ar: 'مزامنة المخزون والمنتجات', en: 'Send stock and products', descAr: 'تغيّر القطع والمنتجات وحركات المخزون.', descEn: 'Changes to parts, products and stock movements.', entities: ['sparePart', 'partMovement', 'product', 'item', 'stockMovement'], actions: ['created', 'updated'] },
  { id: 'orders', ar: 'الطلبات والشحن والحجوزات', en: 'Orders, shipping and bookings', descAr: 'الطلبات والشحنات والحجوزات الجديدة وتغيّر حالتها، لربطها بشركة شحن أو نظام تشغيل.', descEn: 'New orders, shipments and bookings and their status changes, for a carrier or an operations system.', entities: ['order', 'salesOrder', 'shipment', 'trip', 'booking', 'appointment'], actions: ['created', 'status_changed'] },
];
export interface RecipeView { id: string; ar: string; en: string; descAr: string; descEn: string; events: string[] }

/** The recipes that fit a business's event catalogue (see eventCatalog), each with only the events it can really subscribe to. */
export function recipesFor(catalog: { entity: string; events: string[] }[]): RecipeView[] {
  const have = new Set(catalog.flatMap((g) => g.events));
  return RECIPES.flatMap((r) => {
    const events = r.entities.flatMap((e) => r.actions.map((a) => `${e}.${a}`)).filter((ev) => have.has(ev));
    return events.length ? [{ id: r.id, ar: r.ar, en: r.en, descAr: r.descAr, descEn: r.descEn, events }] : [];
  });
}
