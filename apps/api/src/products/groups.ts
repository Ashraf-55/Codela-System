// Sidebar groups by workflow (plan 3.4 / 4.3): the menu follows how people work, not how tables are named.
export const GROUPS = {
  customers: { order: 1, icon: '🤝', ar: 'العملاء والمبيعات', en: 'Customers & sales' },
  operations: { order: 2, icon: '⚙️', ar: 'العمليات اليومية', en: 'Daily operations' },
  catalog: { order: 3, icon: '🗂️', ar: 'الخدمات والمنتجات', en: 'Services & products' },
  inventory: { order: 4, icon: '📦', ar: 'المخزون والمشتريات', en: 'Stock & purchasing' },
  finance: { order: 5, icon: '💰', ar: 'المالية', en: 'Finance' },
  people: { order: 6, icon: '👥', ar: 'الفريق والموظفون', en: 'Team & staff' },
  setup: { order: 7, icon: '🛠️', ar: 'الإعداد والمحتوى', en: 'Setup & content' },
} as const;
export type GroupKey = keyof typeof GROUPS;

const BY_KEY: Record<string, GroupKey> = {
  membershipPlan: 'customers', membership: 'customers', customerSegment: 'customers', campaign: 'customers', // salon memberships and marketing
  // customers & sales
  patient: 'customers', customer: 'customers', client: 'customers', lead: 'customers', deal: 'customers', followUp: 'customers', saleDeal: 'customers', installment: 'customers', installmentPayment: 'customers', maintenanceRequest: 'operations', waitlistEntry: 'customers', bookingHold: 'operations', staffCommission: 'finance', commissionRule: 'finance', room: 'setup', bookingRule: 'setup', rentalContract: 'customers', commission: 'customers', order: 'customers',
  stage: 'setup', gradeLevel: 'setup', subject: 'setup', holiday: 'setup', guardian: 'people', guardianLink: 'people', classSession: 'operations', classAttendance: 'operations', feeInvoice: 'finance', feePayment: 'finance',
  teacherPayRule: 'people', teacherPayout: 'finance', feeStructure: 'finance', feeDiscountRule: 'finance', feeRefund: 'finance', centerExpense: 'finance', bankQuestion: 'catalog', generatedExam: 'catalog', gradeLog: 'operations',
  partSupplier: 'inventory', supplierBill: 'finance', supplierBillPayment: 'finance', purchaseReturn: 'inventory', blindReturn: 'operations', discountApproval: 'finance', transferReceipt: 'inventory', ledgerAccount: 'finance', journalEntry: 'finance',
  partBranchLedger: 'inventory', partCount: 'inventory', partTransfer: 'inventory', poReceipt: 'inventory',
  carModel: 'catalog', partBarcode: 'catalog', partFit: 'catalog', sale: 'operations', salePayment: 'finance', saleReturn: 'operations',
  station: 'setup', modifierGroup: 'catalog', kitchenTicket: 'operations', stockCount: 'inventory',
  servicePackage: 'customers', customerPackage: 'customers', loyaltyRule: 'customers', loyaltyEntry: 'customers',
  coupon: 'customers', promotion: 'customers', quotation: 'customers', quoteRequest: 'customers', inquiry: 'customers', appointmentRequest: 'customers', bookingRequest: 'customers', shippingRequest: 'customers', viewing: 'customers',
  contract: 'customers', insuranceClaim: 'customers', treatmentCase: 'customers', vehicle: 'customers', student: 'customers', jobApplication: 'customers', review: 'customers',
  // daily operations
  appointment: 'operations', medicalRecord: 'operations', medicalHistory: 'operations', prescription: 'operations', labRequest: 'operations', imagingRequest: 'operations', dispense: 'operations', reservation: 'operations',
  toothRecord: 'operations', dentalPlan: 'operations', dentalProcedure: 'operations', dentalSession: 'operations', dentalLabOrder: 'operations', workOrder: 'operations', warranty: 'operations', enrollment: 'operations', lessonProgress: 'operations', attempt: 'operations', submission: 'operations', certificate: 'operations', shipment: 'operations', trackingEvent: 'operations', lineTrip: 'operations', incident: 'operations',
  assignment: 'operations', project: 'operations', milestone: 'operations', task: 'operations', workLog: 'operations', progressClaim: 'operations', boqEstimate: 'operations', shift: 'operations', liveSession: 'operations', timeOff: 'operations',
  // services & products
  service: 'catalog', appointmentType: 'catalog', noteTemplate: 'catalog', serviceCategory: 'catalog', specialty: 'catalog', category: 'catalog', menuCategory: 'catalog', menuItem: 'catalog', recipe: 'catalog', course: 'catalog', lesson: 'catalog', exam: 'catalog', question: 'catalog',
  labTest: 'catalog', propertyType: 'catalog', property: 'catalog', unit: 'catalog', product: 'catalog', variant: 'catalog', sparePart: 'catalog', supportedMake: 'catalog', material: 'catalog', shippingFeeRule: 'catalog', shippingMethod: 'catalog',
  // stock & purchasing
  medication: 'inventory', medicationMovement: 'inventory', stockMovement: 'inventory', ingredient: 'inventory', ingredientMovement: 'inventory', branchStockLedger: 'inventory', ingredientTransfer: 'inventory', purchase: 'inventory',
  purchaseOrder: 'inventory', partMovement: 'inventory', materialMovement: 'inventory', warehouseStockLedger: 'inventory', materialTransfer: 'inventory', warehouse: 'inventory', transfer: 'inventory', supplier: 'inventory',
  // finance
  invoice: 'finance', payment: 'finance', paymentRequest: 'finance', refund: 'finance', returnRequest: 'finance', paymentAccount: 'finance', paymentMethod: 'finance', expense: 'finance', budgetLine: 'finance', ledgerEntry: 'finance',
  fleetExpense: 'finance', cashCollection: 'finance', cashHandover: 'finance', merchantSettlement: 'finance', supplierPayment: 'finance', orderPayment: 'finance',
  // team & staff
  doctor: 'people', doctorSchedule: 'people', doctorLeave: 'people', technician: 'people', instructor: 'people', staff: 'people', schedule: 'people', worker: 'people', driver: 'people', employee: 'people', teamMember: 'people', broker: 'people',
  studentGroup: 'people', groupMember: 'people',
  // setup & content
  branch: 'setup', insuranceCompany: 'setup', location: 'setup', area: 'setup', transportLine: 'setup', restaurantTable: 'setup', fleetVehicle: 'setup', policy: 'setup', faq: 'setup', article: 'setup', document: 'setup', industry: 'setup', portfolioItem: 'setup', job: 'setup',
};
// the same key can mean something different in one product
const BY_PRODUCT: Record<string, Record<string, GroupKey>> = {
  realestate: { project: 'catalog' },
  learning: { attendance: 'operations' },
  automotive: { etaProfile: 'finance', etaSubmission: 'finance' },
  fleet: { alertRecipient: 'setup', deliveryRoute: 'operations' },
  restaurant: { waitlistParty: 'operations', branchPrice: 'catalog', purchaseReturn: 'inventory' },
  business: { attendance: 'people' },
};
/** Business has its own sections (plan 7.7): sales, projects & services, production & marketing, finance, purchasing & stock, HR, settings. Dashboard and reports are fixed links; empty sections stay hidden until their entities exist. */
export const PRODUCT_GROUPS: Record<string, Record<string, { order: number; icon: string; ar: string; en: string }>> = {
  business: {
    sales: { order: 1, icon: '🤝', ar: 'العملاء والمبيعات', en: 'Customers & sales' },
    projects: { order: 2, icon: '📁', ar: 'المشاريع والخدمات', en: 'Projects & services' },
    production: { order: 3, icon: '🎬', ar: 'الإنتاج والتسويق', en: 'Production & marketing' },
    finance: { order: 4, icon: '💰', ar: 'الإدارة المالية', en: 'Finance' },
    stock: { order: 5, icon: '📦', ar: 'المشتريات والمخزون', en: 'Purchasing & stock' },
    people: { order: 6, icon: '👥', ar: 'الموارد البشرية', en: 'Human resources' },
    admin: { order: 7, icon: '🛠️', ar: 'الإعدادات ومحتوى الشركة', en: 'Settings & company content' },
  },
  // Build (plan 7.10): request -> quotation -> contract; the site; every cost in one path; one stock ledger; the crew
  construction: {
    sales: { order: 1, icon: '🤝', ar: 'العملاء والعروض والعقود', en: 'Clients, quotes & contracts' },
    projects: { order: 2, icon: '🏗️', ar: 'المشروعات والموقع', en: 'Projects & site' },
    costs: { order: 3, icon: '💰', ar: 'التكاليف والمستخلصات والتحصيل', en: 'Costs, claims & collections' },
    stock: { order: 4, icon: '📦', ar: 'المخزن والمشتريات والمعدات', en: 'Stock, purchasing & equipment' },
    people: { order: 5, icon: '👷', ar: 'العمالة', en: 'Crew' },
    admin: { order: 6, icon: '🛠️', ar: 'الموقع الإلكتروني والإعداد', en: 'Website & setup' },
  },
  // Estate (plan 7.5): lead -> viewing -> hold -> quote -> deal; one inventory of properties and project units; collections and expenses; the team and its targets
  realestate: {
    sales: { order: 1, icon: '🤝', ar: 'العملاء والمبيعات', en: 'Clients & sales' },
    stock: { order: 2, icon: '🏢', ar: 'العقارات والمشروعات', en: 'Properties & projects' },
    money: { order: 3, icon: '💰', ar: 'التحصيل والمالية', en: 'Collections & finance' },
    team: { order: 4, icon: '👥', ar: 'الفريق والتارجت', en: 'Team & targets' },
    admin: { order: 5, icon: '🛠️', ar: 'الإعداد', en: 'Setup' },
  },
};
/** Estate: units live with properties now (one inventory); the old unit screen is kept for links only. */
const ESTATE_GROUP_OF: Record<string, string> = {
  lead: 'sales', client: 'sales', followUp: 'sales', inquiry: 'sales', viewing: 'sales', unitHold: 'sales', priceQuote: 'sales', saleDeal: 'sales', rentalContract: 'sales', document: 'sales',
  property: 'stock', project: 'stock', projectPhase: 'stock', building: 'stock', developer: 'stock', maintenanceRequest: 'stock',
  installment: 'money', installmentPayment: 'money', commission: 'money', expense: 'money',
  broker: 'team', salesTarget: 'team',
  propertyType: 'admin', location: 'admin',
  unit: 'kept',
};
/** Build: where each entity sits. Older screens replaced by a newer one (inquiries -> requests, transfers and the raw ledger -> material movements) are kept but left out of the menu. */
const BUILD_GROUP_OF: Record<string, string> = {
  client: 'sales', quoteRequest: 'sales', boqEstimate: 'sales', quotation: 'sales', contract: 'sales',
  project: 'projects', milestone: 'projects', task: 'projects', siteReport: 'projects',
  budgetLine: 'costs', expense: 'costs', subcontract: 'costs', progressClaim: 'costs', invoice: 'costs', payment: 'costs', paymentRequest: 'costs', paymentAccount: 'costs',
  material: 'stock', materialMovement: 'stock', warehouse: 'stock', purchaseOrder: 'stock', supplier: 'stock', equipment: 'stock', equipmentLog: 'stock',
  worker: 'people', workLog: 'people', assignment: 'people',
  service: 'admin', teamMember: 'admin',
  inquiry: 'kept', warehouseStockLedger: 'kept', materialTransfer: 'kept',
};
const BUSINESS_GROUP_OF: Record<string, string> = {
  customer: 'sales', lead: 'sales', deal: 'sales', quotation: 'sales', contract: 'sales', invoice: 'sales', payment: 'sales', paymentReversal: 'sales', inquiry: 'sales', clientMessage: 'sales',
  project: 'projects', projectStage: 'projects', projectMember: 'projects', projectCost: 'projects', deliverable: 'projects', task: 'projects', service: 'projects', servicePackage: 'projects', industry: 'projects', portfolioItem: 'projects',
  contentPlan: 'production', contentItem: 'production', campaign: 'production', socialAccount: 'production', shootRequest: 'production',
  expense: 'finance', ledgerEntry: 'finance', cashAccount: 'finance', supplierPayment: 'finance', ledgerAccount: 'finance', journalEntry: 'finance',
  product: 'stock', supplier: 'stock', warehouse: 'stock', purchaseOrder: 'stock', stockMovement: 'stock', transfer: 'stock',
  employee: 'people', attendance: 'people', job: 'people', jobApplication: 'people', department: 'people', leaveRequest: 'people', payrollRun: 'people', performanceReview: 'people',
  teamMember: 'admin',
};
export const groupsFor = (product: string): Record<string, { order: number; icon: string; ar: string; en: string }> => PRODUCT_GROUPS[product] ?? GROUPS;
export function groupOf(product: string, entity: string): string | undefined {
  if (product === 'business') { const g = BUSINESS_GROUP_OF[entity]; if (g) return g; const generic = BY_KEY[entity]; return generic ? ({ customers: 'sales', operations: 'projects', catalog: 'projects', inventory: 'stock', finance: 'finance', people: 'people', setup: 'admin' } as Record<string, string>)[generic] : undefined; } // platform-added entities (payment accounts and requests...) land in the matching section
  if (product === 'construction') return BUILD_GROUP_OF[entity];
  if (product === 'realestate') return ESTATE_GROUP_OF[entity];
  return BY_PRODUCT[product]?.[entity] ?? BY_KEY[entity] ?? (entity === 'attendance' ? 'operations' : undefined);
}
