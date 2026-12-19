import { minorDigits } from '@codela/shared/src/money';
import { intlTag, localeDir, SUPPORTED_LOCALES, type SupportedLocale } from '@codela/shared/src/locales';
/** The languages come from one registry (packages/shared/src/locales.ts); this file is the web dictionary for them. */
export type Locale = SupportedLocale;
export const LOCALES: Locale[] = [...SUPPORTED_LOCALES];
export const dirOf = (l: Locale) => localeDir(l);

type Dict = Record<string, { ar: string; en: string }>;
const D: Dict = {
  // learning: assignments & submissions
  dueDate: { ar: 'الموعد النهائي', en: 'Due date' }, maxScore: { ar: 'الدرجة القصوى', en: 'Maximum score' }, answerText: { ar: 'إجابة الطالب', en: 'Student answer' }, feedback: { ar: 'ملاحظات المصحح', en: 'Feedback' },
  submittedAt: { ar: 'تاريخ التسليم', en: 'Submitted at' }, assignmentId: { ar: 'الواجب', en: 'Assignment' },
  // navigation / common
  home: { ar: 'الرئيسية', en: 'Home' }, products: { ar: 'المنتجات', en: 'Products' }, pricing: { ar: 'الأسعار', en: 'Pricing' }, contact: { ar: 'تواصل معنا', en: 'Contact' },
  login: { ar: 'تسجيل الدخول', en: 'Log in' }, register: { ar: 'ابدأ تجربتك المجانية', en: 'Start free trial' }, logout: { ar: 'تسجيل الخروج', en: 'Log out' },
  dashboard: { ar: 'لوحة التحكم', en: 'Dashboard' }, markRead: { ar: 'تحديد كمقروء', en: 'Mark as read' }, search: { ar: 'بحث', en: 'Search' }, searchPlaceholder: { ar: 'ابحث في كل شيء…', en: 'Search everything…' }, notifications: { ar: 'الإشعارات', en: 'Notifications' },
  // A-5 / U-2: two different money flows, two different names (never «الدفع اليدوي» for both): what a business's customers pay it, and what the business pays Codela
  customerPayments: { ar: 'مدفوعات عملائك', en: "Your customers' payments" }, subscriptionPayment: { ar: 'دفع اشتراكك في Codela', en: 'Pay your Codela subscription' }, subscriptionPayments: { ar: 'مدفوعات الاشتراكات', en: 'Subscription payments' },
  billing: { ar: 'الاشتراك والفوترة', en: 'Subscription & billing' }, website: { ar: 'الموقع والهوية', en: 'Website & branding' }, domains: { ar: 'الدومينات', en: 'Domains' }, team: { ar: 'الفريق', en: 'Team' }, audit: { ar: 'سجل النشاط', en: 'Activity log' },
  reports: { ar: 'التقارير', en: 'Reports' }, settings: { ar: 'الإعدادات', en: 'Settings' }, language: { ar: 'English', en: 'العربية' }, theme: { ar: 'الوضع', en: 'Theme' },
  loading: { ar: 'جارٍ التحميل…', en: 'Loading…' }, empty: { ar: 'لا توجد بيانات', en: 'Nothing here yet' }, error: { ar: 'حدث خطأ', en: 'Something went wrong' }, retry: { ar: 'إعادة المحاولة', en: 'Retry' },
  save: { ar: 'حفظ', en: 'Save' }, cancel: { ar: 'إلغاء', en: 'Cancel' }, create: { ar: 'إضافة', en: 'Add' }, edit: { ar: 'تعديل', en: 'Edit' }, delete: { ar: 'حذف', en: 'Delete' }, back: { ar: 'رجوع', en: 'Back' },
  confirmDelete: { ar: 'هل أنت متأكد من الحذف؟', en: 'Are you sure you want to delete this?' }, saved: { ar: 'تم الحفظ', en: 'Saved' }, actions: { ar: 'إجراءات', en: 'Actions' }, details: { ar: 'التفاصيل', en: 'Details' },
  next: { ar: 'التالي', en: 'Next' }, previous: { ar: 'السابق', en: 'Previous' }, of: { ar: 'من', en: 'of' }, results: { ar: 'نتيجة', en: 'results' }, all: { ar: 'الكل', en: 'All' }, yes: { ar: 'نعم', en: 'Yes' }, no: { ar: 'لا', en: 'No' },
  addRow: { ar: 'إضافة صف', en: 'Add row' }, remove: { ar: 'إزالة', en: 'Remove' }, select: { ar: 'اختر…', en: 'Select…' }, noResults: { ar: 'لا توجد نتائج', en: 'No results' },
  // auth
  email: { ar: 'البريد الإلكتروني', en: 'Email' }, password: { ar: 'كلمة المرور', en: 'Password' }, passwordHint: { ar: '10 أحرف على الأقل مع حروف وأرقام', en: 'At least 10 characters with letters and digits' },
  businessName: { ar: 'اسم النشاط', en: 'Business name' }, businessSlug: { ar: 'عنوان الموقع', en: 'Website address' }, yourName: { ar: 'اسمك', en: 'Your name' }, chooseProduct: { ar: 'اختر المنتج', en: 'Choose a product' },
  noAccount: { ar: 'ليس لديك حساب؟', en: "Don't have an account?" }, haveAccount: { ar: 'لديك حساب؟', en: 'Already have an account?' },
  // marketing
  heroTitle: { ar: 'نشاط واحد. موقع واحد. نظام متكامل.', en: 'One business. One website. One complete system.' },
  heroSub: { ar: 'عشرة منتجات SaaS متخصصة تمنح نشاطك موقعًا احترافيًا ولوحة إدارة كاملة باشتراك شهري أو سنوي.', en: 'Ten specialised SaaS products that give your business a professional website and a complete management system on a monthly or annual subscription.' },
  howTitle: { ar: 'كيف يعمل؟', en: 'How it works' }, features: { ar: 'المميزات', en: 'Features' }, faq: { ar: 'أسئلة شائعة', en: 'FAQ' }, freeTrial: { ar: 'تجربة مجانية', en: 'Free trial' },
  perMonth: { ar: '/ شهريًا', en: '/ month' }, perYear: { ar: '/ سنويًا', en: '/ year' }, days: { ar: 'يوم', en: 'days' }, requestDemo: { ar: 'اطلب عرضًا تجريبيًا', en: 'Request a demo' },
  name: { ar: 'الاسم', en: 'Name' }, phone: { ar: 'الهاتف', en: 'Phone' }, company: { ar: 'الشركة', en: 'Company' }, message: { ar: 'الرسالة', en: 'Message' }, send: { ar: 'إرسال', en: 'Send' }, sent: { ar: 'تم الإرسال، سنتواصل معك قريبًا.', en: "Sent — we'll be in touch soon." },
  // billing
  plan: { ar: 'الباقة', en: 'Plan' }, status: { ar: 'الحالة', en: 'Status' }, period: { ar: 'الفترة', en: 'Billing period' }, monthly: { ar: 'شهري', en: 'Monthly' }, annual: { ar: 'سنوي', en: 'Annual' },
  usage: { ar: 'الاستخدام', en: 'Usage' }, activate: { ar: 'تفعيل الاشتراك', en: 'Activate subscription' }, changePlan: { ar: 'تغيير الباقة', en: 'Change plan' }, cancelSub: { ar: 'إلغاء الاشتراك', en: 'Cancel subscription' },
  addons: { ar: 'الإضافات', en: 'Add-ons' }, sandbox: { ar: 'وضع تجريبي: هذه ليست عملية دفع حقيقية.', en: 'Sandbox mode: this is not a real payment.' }, readOnlyNote: { ar: 'اشتراكك غير نشط: الوصول للقراءة فقط وبياناتك محفوظة.', en: 'Your subscription is inactive: access is read-only and your data is safe.' },
  // site/domains/team
  brand: { ar: 'الهوية', en: 'Brand' }, primaryColor: { ar: 'اللون الأساسي', en: 'Primary color' }, secondaryColor: { ar: 'اللون الثانوي', en: 'Secondary color' }, logoUrl: { ar: 'رابط الشعار (https)', en: 'Logo URL (https)' },
  description: { ar: 'الوصف', en: 'Description' }, template: { ar: 'القالب', en: 'Template' }, sections: { ar: 'الأقسام', en: 'Sections' }, publish: { ar: 'نشر', en: 'Publish' }, preview: { ar: 'معاينة', en: 'Preview' },
  published: { ar: 'تم النشر', en: 'Published' }, draft: { ar: 'مسودة', en: 'Draft' }, hostname: { ar: 'اسم الدومين', en: 'Hostname' }, verify: { ar: 'تحقق', en: 'Verify' }, makePrimary: { ar: 'جعله أساسيًا', en: 'Make primary' },
  dnsHelp: { ar: 'أضف سجل TXT التالي ثم اضغط تحقق:', en: 'Add this TXT record, then press Verify:' }, role: { ar: 'الدور', en: 'Role' }, addMember: { ar: 'إضافة عضو', en: 'Add member' },
  // admin
  tenants: { ar: 'العملاء', en: 'Tenants' }, plans: { ar: 'الباقات', en: 'Plans' }, analytics: { ar: 'التحليلات', en: 'Analytics' }, leads: { ar: 'العملاء المحتملون', en: 'Leads' }, suspend: { ar: 'إيقاف', en: 'Suspend' }, reactivate: { ar: 'تفعيل', en: 'Activate' },
  simulatedNote: { ar: 'الأرقام مبنية على تفعيلات تجريبية (ليست دفعات حقيقية).', en: 'Figures are based on sandbox activations (not real payments).' },
  // common field labels
  code: { ar: 'الكود', en: 'Code' }, title: { ar: 'العنوان', en: 'Title' }, date: { ar: 'التاريخ', en: 'Date' }, price: { ar: 'السعر', en: 'Price' }, amount: { ar: 'المبلغ', en: 'Amount' }, total: { ar: 'الإجمالي', en: 'Total' },
  subtotal: { ar: 'المجموع الفرعي', en: 'Subtotal' }, tax: { ar: 'الضريبة', en: 'Tax' }, discount: { ar: 'الخصم', en: 'Discount' }, qty: { ar: 'الكمية', en: 'Qty' }, unitPrice: { ar: 'سعر الوحدة', en: 'Unit price' },
  address: { ar: 'العنوان', en: 'Address' }, notes: { ar: 'ملاحظات', en: 'Notes' }, type: { ar: 'النوع', en: 'Type' }, active: { ar: 'نشط', en: 'Active' }, stage: { ar: 'المرحلة', en: 'Stage' }, method: { ar: 'طريقة الدفع', en: 'Method' },
  startDate: { ar: 'تاريخ البدء', en: 'Start date' }, endDate: { ar: 'تاريخ الانتهاء', en: 'End date' }, startTime: { ar: 'وقت البدء', en: 'Start time' }, endTime: { ar: 'وقت الانتهاء', en: 'End time' }, createdAt: { ar: 'تاريخ الإنشاء', en: 'Created' },
  branchId: { ar: 'الفرع', en: 'Branch' }, fromBranchId: { ar: 'من فرع', en: 'From branch' }, toBranchId: { ar: 'إلى فرع', en: 'To branch' }, delta: { ar: 'التغيير', en: 'Change' }, note: { ar: 'ملاحظة', en: 'Note' },
  stock: { ar: 'المخزون', en: 'Stock' }, sku: { ar: 'SKU', en: 'SKU' }, category: { ar: 'التصنيف', en: 'Category' }, categoryId: { ar: 'التصنيف', en: 'Category' }, customerId: { ar: 'العميل', en: 'Customer' }, patientId: { ar: 'المريض', en: 'Patient' },
  doctorId: { ar: 'الطبيب', en: 'Doctor' }, staffId: { ar: 'الموظف', en: 'Staff' }, serviceId: { ar: 'الخدمة', en: 'Service' }, productId: { ar: 'المنتج', en: 'Product' }, projectId: { ar: 'المشروع', en: 'Project' }, driverId: { ar: 'السائق', en: 'Driver' },
  vehicleId: { ar: 'المركبة', en: 'Vehicle' }, supplierId: { ar: 'المورد', en: 'Supplier' }, courseId: { ar: 'الدورة', en: 'Course' }, studentId: { ar: 'الطالب', en: 'Student' }, brokerId: { ar: 'الوسيط', en: 'Broker' }, clientId: { ar: 'العميل', en: 'Client' },
  complaint: { ar: 'الشكوى', en: 'Complaint' }, plate: { ar: 'رقم اللوحة', en: 'Plate' }, make: { ar: 'الماركة', en: 'Make' }, model: { ar: 'الموديل', en: 'Model' }, year: { ar: 'السنة', en: 'Year' }, weekday: { ar: 'اليوم', en: 'Weekday' },
  email_: { ar: 'البريد', en: 'Email' }, paymentStatus: { ar: 'حالة الدفع', en: 'Payment status' }, carrier: { ar: 'شركة الشحن', en: 'Carrier' }, client: { ar: 'العميل', en: 'Client' }, imageUrl: { ar: 'رابط الصورة', en: 'Image URL' }, department: { ar: 'القسم', en: 'Department' }, jobId: { ar: 'الوظيفة', en: 'Job' }, cvUrl: { ar: 'رابط السيرة الذاتية', en: 'CV link' }, validUntil: { ar: 'ساري حتى', en: 'Valid until' }, minutes: { ar: 'الدقائق', en: 'Minutes' }, checkOut: { ar: 'انصراف', en: 'Check-out' }, checkIn: { ar: 'حضور', en: 'Check-in' }, photoUrl: { ar: 'رابط الصورة', en: 'Photo URL' }, contractId: { ar: 'العقد', en: 'Contract' }, preferredDate: { ar: 'التاريخ المفضل', en: 'Preferred date' }, terms: { ar: 'الشروط', en: 'Terms' }, signedDate: { ar: 'تاريخ التوقيع', en: 'Signed date' }, netAmount: { ar: 'الصافي', en: 'Net amount' }, retentionAmount: { ar: 'المحتجز', en: 'Retention' }, grossAmount: { ar: 'قيمة المستخلص', en: 'Gross amount' }, previousCumulative: { ar: 'التراكمي السابق', en: 'Previous cumulative' }, deductions: { ar: 'خصومات', en: 'Deductions' }, retentionBp: { ar: 'نسبة المحتجز', en: 'Retention (bp)' }, cumulativeValue: { ar: 'الإجمالي التراكمي', en: 'Cumulative value' }, periodTo: { ar: 'حتى تاريخ', en: 'Period to' }, comment: { ar: 'التعليق', en: 'Comment' }, answer: { ar: 'الإجابة', en: 'Answer' }, question: { ar: 'السؤال', en: 'Question' }, schedule: { ar: 'الجدول', en: 'Schedule' }, authorName: { ar: 'اسم الكاتب', en: 'Author' }, rating: { ar: 'التقييم', en: 'Rating' }, partId: { ar: 'القطعة', en: 'Part' }, kind: { ar: 'النوع', en: 'Type' }, visitorName: { ar: 'اسم الزائر', en: 'Visitor name' }, visitorPhone: { ar: 'هاتف الزائر', en: 'Visitor phone' }, nextActionDate: { ar: 'موعد الإجراء التالي', en: 'Next action date' }, wantsPurpose: { ar: 'يريد', en: 'Looking to' }, budgetMin: { ar: 'أقل ميزانية', en: 'Min budget' }, budgetMax: { ar: 'أعلى ميزانية', en: 'Max budget' }, minBedrooms: { ar: 'أقل عدد غرف', en: 'Min bedrooms' }, requirements: { ar: 'متطلبات العميل', en: 'Requirements' }, preferredLocationId: { ar: 'المنطقة المفضلة', en: 'Preferred location' }, preferredTypeId: { ar: 'النوع المفضل', en: 'Preferred type' }, mapUrl: { ar: 'رابط الخريطة', en: 'Map link' }, mapEmbedUrl: { ar: 'رابط تضمين الخريطة', en: 'Map embed URL' }, videoUrl: { ar: 'رابط الفيديو', en: 'Video link' }, trackingNumber: { ar: 'رقم التتبع', en: 'Tracking number' }, paidAmount: { ar: 'المدفوع', en: 'Paid' }, location: { ar: 'الموقع', en: 'Location' }, description_: { ar: 'الوصف', en: 'Description' },
  lineTotal: { ar: 'إجمالي البند', en: 'Line total' }, unitCost: { ar: 'تكلفة الوحدة', en: 'Unit cost' }, lines: { ar: 'البنود', en: 'Lines' }, items: { ar: 'البنود', en: 'Items' }, services: { ar: 'الخدمات', en: 'Services' }, parts: { ar: 'القطع', en: 'Parts' }, bio: { ar: 'نبذة', en: 'Bio' }, gender: { ar: 'النوع', en: 'Gender' },
  birthDate: { ar: 'تاريخ الميلاد', en: 'Birth date' }, level: { ar: 'المستوى', en: 'Level' }, capacity: { ar: 'السعة', en: 'Capacity' }, weightGrams: { ar: 'الوزن (جرام)', en: 'Weight (g)' }, codAmount: { ar: 'مبلغ التحصيل', en: 'COD amount' },
  recipientName: { ar: 'اسم المستلم', en: 'Recipient' }, recipientPhone: { ar: 'هاتف المستلم', en: 'Recipient phone' }, recipientAddress: { ar: 'عنوان المستلم', en: 'Recipient address' }, recipientCity: { ar: 'مدينة المستلم', en: 'Recipient city' },
  saleDeal: { ar: 'صفقات الشراء', en: 'Purchases' }, priceQuote: { ar: 'عروض الأسعار', en: 'Price quotes' }, rentalContract: { ar: 'عقود الإيجار', en: 'Leases' }, maintenanceRequest: { ar: 'طلبات الصيانة', en: 'Maintenance requests' },
  propertyTitle: { ar: 'الوحدة', en: 'Unit' }, monthlyRent: { ar: 'الإيجار الشهري', en: 'Monthly rent' }, listPrice: { ar: 'السعر المعلن', en: 'List price' }, netPrice: { ar: 'السعر النهائي', en: 'Final price' }, downPayment: { ar: 'المقدم', en: 'Down payment' },
  installmentsCount: { ar: 'عدد الأقساط', en: 'Instalments' }, everyMonths: { ar: 'كل (شهر)', en: 'Every (months)' }, installmentAmount: { ar: 'قيمة القسط', en: 'Instalment' }, completedAt: { ar: 'تاريخ الإتمام', en: 'Completed on' }, reportedOn: { ar: 'تاريخ البلاغ', en: 'Reported on' }, priority: { ar: 'الأولوية', en: 'Priority' },
  taxBp: { ar: 'نسبة الضريبة (نقطة أساس)', en: 'Tax (basis points)' }, serviceBp: { ar: 'نسبة الخدمة (نقطة أساس)', en: 'Service (basis points)' }, durationMin: { ar: 'المدة (دقيقة)', en: 'Duration (min)' }, bufferMin: { ar: 'فاصل (دقيقة)', en: 'Buffer (min)' },
};
/** The English source texts of the web dictionary: what a language pack for an added language has to cover (i18n-completeness test). */
export const dictionaryEnglish = (): string[] => Object.values(D).map((v) => v.en);
export function t(key: string, locale: Locale): string { return D[key]?.[locale] ?? humanize(key); }
export function humanize(key: string): string { return key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()); }
type LabelCarrier = { labelAr?: string; labelEn?: string; valueLabels?: Record<string, readonly [string, string]> };
/** Field name: the field's own label from its definition first (plan 4.1), the shared dictionary only as a fallback for UI chrome. */
export const fieldLabel = (key: string, locale: Locale, field?: LabelCarrier) => (locale === 'ar' ? field?.labelAr : field?.labelEn) ?? D[key]?.[locale] ?? humanize(key);
const ENUM_AR: Record<string, string> = { contracted: 'تم التعاقد', urgent: 'عاجل',
  converted: 'تم التحويل', quote: 'عرض سعر', hidden: 'مخفي', submitted: 'مُقدَّم', terminated: 'مفسوخ', inspection: 'معاينة', sent: 'مُرسَل', accepted: 'مقبول', expired: 'منتهي', present: 'حاضر', late: 'متأخر', absent: 'غائب', excused: 'غياب بعذر', held: 'تمت', calculated: 'محسوب', leave: 'إجازة', reviewed: 'تمت المراجعة', shortlisted: 'مرشّح', full_time: 'دوام كامل', part_time: 'دوام جزئي', contract: 'عقد', internship: 'تدريب', requested: 'مطلوب', call: 'مكالمة', whatsapp: 'واتساب', meeting: 'اجتماع', active: 'نشط', inactive: 'غير نشط', draft: 'مسودة', published: 'منشور', archived: 'مؤرشف', pending: 'قيد الانتظار', confirmed: 'مؤكد', completed: 'مكتمل', cancelled: 'ملغي', new: 'جديد', open: 'مفتوح', closed: 'مغلق',
  service: 'خدمة', product: 'منتج', part: 'قطعة', paid: 'مدفوع', unpaid: 'غير مدفوع', partial: 'جزئي', partially_paid: 'مدفوع جزئيًا', issued: 'صادرة', refunded: 'مسترد', approved: 'موافق عليه', rejected: 'مرفوض', delivered: 'تم التسليم', shipped: 'تم الشحن',
  processing: 'قيد التجهيز', preparing: 'قيد التحضير', ready: 'جاهز', served: 'تم التقديم', male: 'ذكر', female: 'أنثى', cash: 'نقدًا', card: 'بطاقة', transfer: 'تحويل', in_progress: 'قيد التنفيذ', todo: 'للتنفيذ', doing: 'جارٍ', done: 'تم',
  low: 'منخفضة', normal: 'عادية', high: 'عالية', won: 'تم الكسب', lost: 'خسارة', scheduled: 'مجدول', no_show: 'لم يحضر', available: 'متاح', sold: 'مباع', rented: 'مؤجر', reserved: 'محجوز',
};
export const enumLabel = (v: string, locale: Locale, field?: LabelCarrier) => { const own = field?.valueLabels?.[v]; if (own) return locale === 'ar' ? own[0] : own[1]; return locale === 'ar' ? ENUM_AR[v] ?? humanize(v) : humanize(v); };
export const dateFmt = (iso: string | Date, locale: Locale, opts: Intl.DateTimeFormatOptions = { dateStyle: 'medium' }) => new Intl.DateTimeFormat(intlTag(locale, 'date'), opts).format(typeof iso === 'string' ? new Date(iso) : iso);
export const numFmt = (n: number, locale: Locale) => new Intl.NumberFormat(intlTag(locale)).format(n);
export const fmtMoney = (minor: number, currency: string, locale: Locale) => {
  const d = minorDigits(currency); const neg = minor < 0; const abs = Math.abs(minor);
  const s = new Intl.NumberFormat(intlTag(locale), { minimumFractionDigits: d, maximumFractionDigits: d }).format(abs / 10 ** d);
  return `${neg ? '-' : ''}${s} ${currency}`;
};
