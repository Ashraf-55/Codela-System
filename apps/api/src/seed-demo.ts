import { randomUUID } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import request from 'supertest';
import { eq, sql } from 'drizzle-orm';
import { createDb, getOne, plans, records, searchIndex, seedPlatform, subscriptions, tenants, withTransaction } from '@codela/db';
import { createApp } from './app';
import { databaseFile, loadEnv } from './env';
import { productOf } from './products/routes';
import { makeHookCtx } from './products/store';

// LOCAL DEMO DATA ONLY.   npm run seed:demo
// Never runs with NODE_ENV=production (plan rule 9). Creates one demo business per product (demo-<product>) with a few Arabic records.
// Safe to re-run: existing demo businesses are skipped. Login: demo-<product>@demo.local / DEMO_PASSWORD (default below, local use only).
loadEnv();
if (process.env.NODE_ENV === 'production') { console.error('[seed:demo] refused: NODE_ENV=production. Demo data is never created in production.'); process.exit(1); }
const PASSWORD = process.env.DEMO_PASSWORD ?? 'Demo-Pass-2026!';
const PRODUCTS = ['medical', 'realestate', 'ecommerce', 'restaurant', 'automotive', 'learning', 'construction', 'booking', 'fleet', 'business'];
const NAMES: Record<string, string> = { medical: 'عيادة النور (تجريبي)', realestate: 'عقارات الأمل (تجريبي)', ecommerce: 'متجر الزهور (تجريبي)', restaurant: 'مطعم الشام (تجريبي)', automotive: 'مركز الصيانة (تجريبي)', learning: 'أكاديمية المستقبل (تجريبي)', construction: 'مقاولات البناء (تجريبي)', booking: 'صالون الجمال (تجريبي)', fleet: 'شحن السريع (تجريبي)', business: 'شركة الأعمال (تجريبي)' };
const SAMPLES: Record<string, [string, object][]> = {
  medical: [['specialty', { name: 'باطنة' }], ['patient', { name: 'أحمد علي', phone: '01112223334', gender: 'male', birthDate: '1990-05-01' }], ['patient', { name: 'منى سعيد', phone: '01009998887', gender: 'female', birthDate: '1995-02-10' }],
    ['doctor', { name: 'د. هاني', consultationFee: 30000 }], ['noteTemplate', { name: 'باطنة (Internal medicine)', kind: 'internal', sections: [{ title: 'الشكوى' }, { title: 'الفحص الإكلينيكي' }, { title: 'الخطة والعلاج' }] }],
    ['appointmentType', { name: 'كشف جديد', color: '#1a9e8f', durationMin: 30, price: 30000 }], ['appointmentType', { name: 'متابعة', color: '#e0a800', durationMin: 15, price: 15000 }],
    ['insuranceCompany', { name: 'مصر للتأمين (تجريبي)', coverageBp: 8000 }], ['service', { name: 'حشو (تجريبي)', price: 45000, durationMin: 45 }],
    ['specialty', { name: 'أسنان', description: 'حشو وتقويم وتجميل وزراعة أسنان' }], ['specialty', { name: 'أطفال', description: 'متابعة نمو وتطعيمات وكشف حديثي الولادة' }],
    ['branch', { name: 'فرع مدينة نصر', address: 'شارع عباس العقاد، مدينة نصر', phone: '0222223333', hours: 'يوميًا 10 ص – 10 م' }],
    ['doctor', { name: 'د. ريم مصطفى', specialtyId: '@specialty#1', consultationFee: 40000, bio: 'استشاري طب وتجميل الأسنان، خبرة 12 سنة' }], ['doctor', { name: 'د. كريم عادل', specialtyId: '@specialty#2', consultationFee: 35000, bio: 'أخصائي طب الأطفال وحديثي الولادة' }],
    ['service', { name: 'تنظيف وتلميع الأسنان', price: 60000, durationMin: 40, specialtyId: '@specialty#1', description: 'جلسة تنظيف كاملة بالموجات فوق الصوتية' }], ['service', { name: 'كشف أطفال', price: 35000, durationMin: 20, specialtyId: '@specialty#2' }],
    ['faq', { question: 'هل يمكن الحجز أونلاين؟', answer: 'نعم، احجز من الموقع وسيصلك تأكيد برسالة.', position: 1 }], ['faq', { question: 'هل تقبلون التأمين؟', answer: 'نتعامل مع شركات التأمين الكبرى، اسأل الاستقبال عن شركتك.', position: 2 }],
    ['article', { title: '5 عادات يومية لأسنان أقوى', summary: 'نصائح بسيطة تحمي أسنانك من التسوس', body: 'نظّف أسنانك مرتين يوميًا، واستخدم الخيط، وقلّل السكريات، وزر طبيبك كل 6 شهور.', published: true }],
    ['appointment', { patientId: '@patient#0', doctorId: '@doctor#0', date: '@d+1', startTime: '11:00' }], ['appointment', { patientId: '@patient#1', doctorId: '@doctor#1', date: '@d+1', startTime: '12:30' }]],
  realestate: [['propertyType', { name: 'شقة' }], ['location', { name: 'التجمع الخامس', governorate: 'cairo', city: 'القاهرة الجديدة' }], ['propertyType', { name: 'فيلا' }], ['location', { name: 'الشيخ زايد', governorate: 'giza', city: 'الشيخ زايد' }],
    ['location', { name: 'مدينة نصر', governorate: 'cairo', city: 'القاهرة' }], ['location', { name: 'سموحة', governorate: 'alexandria', city: 'الإسكندرية' }],
    ['developer', { name: 'النخيل للتطوير العقاري', phone: '0221234567', about: 'مطوّر عقاري بخبرة 15 عامًا في القاهرة الجديدة' }],
    ['project', { name: 'كمبوند النخيل', locationId: '@location#0', developerId: '@developer#0', description: 'كمبوند متكامل بمساحات خضراء ونادي اجتماعي', status: 'under_construction' }],
    ['projectPhase', { projectId: '@project#0', name: 'المرحلة الأولى', deliveryDate: '@d+300', status: 'under_construction' }],
    ['building', { projectId: '@project#0', phaseId: '@projectPhase#0', name: 'عمارة A', floors: 8 }],
    ['broker', { name: 'محمود سامي', phone: '01012121212', email: 'broker@demo.local', takesLeads: true }], ['broker', { name: 'منى عادل', phone: '01013131313', email: 'rep@demo.local', takesLeads: true }],
    ['property', { purpose: 'sale', typeId: '@propertyType#0', projectId: '@project#0', buildingId: '@building#0', unitNumber: 'A-301', floor: 3, price: 450000000, area: 165, bedrooms: 3, bathrooms: 2, featured: true, description: 'تشطيب سوبر لوكس، إطلالة على الحديقة' }],
    ['property', { title: 'فيلا مستقلة بحمام سباحة', purpose: 'sale', typeId: '@propertyType#1', locationId: '@location#1', price: 1250000000, area: 420, bedrooms: 5, bathrooms: 4, featured: true, description: 'حديقة خاصة وحمام سباحة وجراج لسيارتين' }],
    ['property', { title: 'شقة مفروشة للإيجار', purpose: 'rent', typeId: '@propertyType#0', locationId: '@location#2', price: 3500000, area: 120, bedrooms: 2, bathrooms: 2, description: 'مفروشة بالكامل، متاحة فورًا' }],
    ['property', { purpose: 'sale', typeId: '@propertyType#0', projectId: '@project#0', buildingId: '@building#0', unitNumber: 'A-402', floor: 4, price: 520000000, area: 190, bedrooms: 3, bathrooms: 3, description: 'ركنية بثلاث واجهات' }],
    ['property', { purpose: 'sale', typeId: '@propertyType#0', projectId: '@project#0', buildingId: '@building#0', unitNumber: 'A-105', floor: 1, price: 380000000, area: 140, bedrooms: 2, bathrooms: 2, description: 'دور أول بحديقة خاصة' }],
    ['client', { name: 'خالد منصور', phone: '01022233344', email: 'client@demo.local', type: 'buyer' }],
    ['lead', { name: 'ياسمين فؤاد', phone: '01055566677' }]],
  ecommerce: [['category', { name: 'ملابس' }], ['category', { name: 'إكسسوارات' }],
    ['shippingMethod', { name: 'شحن عادي', fee: 5000, freeOver: 100000, etaDays: 3, active: true }], ['shippingMethod', { name: 'شحن سريع', fee: 9000, etaDays: 1, active: true }],
    ['paymentMethod', { name: 'الدفع عند الاستلام', type: 'cod', active: true }],
    ['product', { name: 'تيشيرت قطن مصري', categoryId: '@category#0', basePrice: 35000, compareAtPrice: 45000, featured: true, status: 'active', description: 'قطن 100% مريح لكل يوم' }],
    ['product', { name: 'هودي شتوي', categoryId: '@category#0', basePrice: 85000, featured: true, status: 'active', description: 'خامة ثقيلة وبطانة دافئة' }],
    ['product', { name: 'شنطة جلد يدوية', categoryId: '@category#1', basePrice: 120000, status: 'active', description: 'جلد طبيعي وخياطة يدوية' }],
    ['product', { name: 'ساعة كلاسيك', categoryId: '@category#1', basePrice: 95000, compareAtPrice: 110000, status: 'active' }],
    ['variant', { productId: '@product#0', sku: 'TS-M', stock: 25 }], ['variant', { productId: '@product#1', sku: 'HD-L', stock: 12 }], ['variant', { productId: '@product#2', sku: 'BG-1', stock: 8 }], ['variant', { productId: '@product#3', sku: 'WT-1', stock: 5 }],
    ['policy', { title: 'سياسة الاستبدال والاسترجاع', kind: 'returns', body: 'يمكنك الاستبدال أو الاسترجاع خلال 14 يومًا من الاستلام.', active: true }],
    ['customer', { name: 'نورهان أحمد', phone: '01033344455' }]],
  restaurant: [['menuCategory', { name: 'المشويات', sortOrder: 1, active: true }], ['menuCategory', { name: 'المشروبات', sortOrder: 2, active: true }],
    ['menuItem', { name: 'مشكل مشويات', categoryId: '@menuCategory#0', price: 32000, description: 'كفتة وطرب وشيش طاووق مع أرز وسلطات', prepTimeMin: 25, available: true }],
    ['menuItem', { name: 'نص فرخة مشوية', categoryId: '@menuCategory#0', price: 18000, description: 'متبلة بخلطة البيت', prepTimeMin: 20, available: true }],
    ['menuItem', { name: 'عصير مانجو فريش', categoryId: '@menuCategory#1', price: 4500, available: true }], ['menuItem', { name: 'ليمون نعناع', categoryId: '@menuCategory#1', price: 3500, available: true }],
    ['branch', { name: 'فرع المعادي', address: 'شارع 9، المعادي', phone: '0225556666', hours: 'يوميًا 12 ظ – 2 ص' }],
    ['restaurantTable', { number: 'T1', seats: 4, zone: 'الصالة', posX: 8, posY: 12, shape: 'square' }], ['restaurantTable', { number: 'T2', seats: 2, zone: 'الصالة', posX: 30, posY: 12, shape: 'round' }], ['restaurantTable', { number: 'T3', seats: 6, zone: 'الصالة', posX: 52, posY: 12, shape: 'long' }],
    ['restaurantTable', { number: 'T4', seats: 4, zone: 'الصالة', posX: 8, posY: 52, shape: 'square' }], ['restaurantTable', { number: 'T5', seats: 4, zone: 'الصالة', posX: 30, posY: 52, shape: 'square' }], ['restaurantTable', { number: 'G1', seats: 4, zone: 'الحديقة', posX: 78, posY: 20, shape: 'round' }], ['restaurantTable', { number: 'G2', seats: 8, zone: 'الحديقة', posX: 76, posY: 60, shape: 'long' }],
    ['promotion', { title: 'خصم 20% على الطلبات الأونلاين', description: 'كل يوم خميس', validUntil: '@d+30', active: true }],
    ['reservation', { name: 'عمر خالد', phone: '01077788899', date: '@d+1', time: '20:00', partySize: 4 }]],
  automotive: [['service', { name: 'تغيير زيت وفلتر', price: 60000, durationMin: 30, description: 'زيت أصلي وفحص 20 نقطة', active: true }], ['service', { name: 'صيانة فرامل', price: 90000, durationMin: 60, active: true }], ['service', { name: 'ضبط زوايا', price: 40000, durationMin: 45, active: true }],
    ['branch', { name: 'فرع الهرم', address: 'شارع الهرم الرئيسي', phone: '0233334444', hours: 'السبت – الخميس 9 ص – 9 م', active: true }],
    ['supportedMake', { make: 'تويوتا', active: true }], ['supportedMake', { make: 'هيونداي', active: true }], ['carModel', { makeId: '@supportedMake#0', name: 'كورولا', yearFrom: 2015, yearTo: 2025, active: true }],
    ['sparePart', { sku: 'OF-100', name: 'فلتر زيت', brand: 'دنسو', price: 15000, etaCode: 'EG-100000001-OF100', active: true }], ['sparePart', { sku: 'BP-200', name: 'تيل فرامل أمامي', brand: 'بوش', price: 65000, etaCode: 'EG-100000001-BP200', active: true }],
    // e-invoice registration for the Tax Authority's test system; the client secret is never seeded (the owner types it, and it is stored encrypted)
    ['etaProfile', { companyName: 'مركز الصيانة (تجريبي)', rin: '100000001', activityCode: '4520', governate: 'الجيزة', regionCity: 'الهرم', street: 'شارع الهرم الرئيسي', buildingNumber: '15', defaultItemCode: 'EG-100000001-GEN', environment: 'preprod' }],
    ['technician', { name: 'م. سيد' }], ['customer', { name: 'طارق حسن', phone: '01066677788' }], ['vehicle', { customerId: '@customer#0', plate: 'أ ب ج 1234', make: 'تويوتا', model: 'كورولا', year: 2019 }],
    ['appointment', { vehicleId: '@vehicle#0', date: '@d+2', startTime: '10:00' }], ['workOrder', { vehicleId: '@vehicle#0', complaint: 'صوت في الفرامل عند التوقف' }],
    ['customer', { name: 'شركة النيل للنقل', phone: '01099988877', taxId: '200000002', address: 'العباسية، القاهرة' }],
    ['partMovement', { partId: '@sparePart#0', type: 'in', qty: 40, reason: 'رصيد افتتاحي' }], ['partMovement', { partId: '@sparePart#1', type: 'in', qty: 12, reason: 'رصيد افتتاحي' }],
    ['partBarcode', { partId: '@sparePart#0', code: '6221000001006' }],
    ['sale', { customerId: '@customer#1', taxBp: 1400, idempotencyKey: 'demo-sale-1', lines: [{ partId: '@sparePart#0', qty: 4 }, { partId: '@sparePart#1', qty: 1 }], payments: [{ method: 'transfer', amount: 142500 }] }]],
  learning: [['category', { name: 'برمجة' }], ['category', { name: 'لغات' }],
    ['instructor', { name: 'م. أحمد شوقي', bio: 'مطوّر ويب بخبرة 10 سنوات', active: true }], ['instructor', { name: 'أ. سلمى نبيل', bio: 'مدرّبة لغة إنجليزية معتمدة', active: true }],
    ['course', { title: 'أساسيات تطوير الويب', categoryId: '@category#0', instructorId: '@instructor#0', price: 150000, level: 'beginner', durationHours: 24, description: 'HTML وCSS وJavaScript من الصفر حتى أول موقع', status: 'published' }],
    ['course', { title: 'React للمحترفين', categoryId: '@category#0', instructorId: '@instructor#0', price: 250000, level: 'advanced', durationHours: 30, status: 'published' }],
    ['course', { title: 'إنجليزي محادثة', categoryId: '@category#1', instructorId: '@instructor#1', price: 90000, level: 'beginner', durationHours: 16, status: 'published' }],
    ['lesson', { courseId: '@course#0', position: 1, title: 'مقدمة: كيف يعمل الويب' }], ['lesson', { courseId: '@course#1', position: 1, title: 'Hooks بعمق' }], ['lesson', { courseId: '@course#2', position: 1, title: 'التعارف وتقديم النفس' }],
    ['course@0', { status: 'published' }], ['course@1', { status: 'published' }], ['course@2', { status: 'published' }],
    ['faq', { question: 'هل أحصل على شهادة؟', answer: 'نعم، شهادة إتمام بعد اجتياز الاختبار النهائي.', position: 1, active: true }],
    ['student', { name: 'يوسف محمد', email: 'student@demo.local' }], ['enrollment', { studentId: '@student#0', courseId: '@course#0' }]],
  construction: [['client', { name: 'شركة الأمل للاستثمار', phone: '01022233344' }],
    ['project', { name: 'برج سكني – التجمع', clientId: '@client#0', location: 'القاهرة الجديدة', description: '12 طابقًا بتشطيب كامل' }],
    ['service', { name: 'تصميم معماري', description: 'تصميمات ثلاثية الأبعاد ورسومات تنفيذية', position: 1, active: true }], ['service', { name: 'تنفيذ وتشطيب', description: 'من الأساسات حتى التسليم', position: 2, active: true }], ['service', { name: 'إدارة مشروعات', description: 'جدولة ومتابعة وتقارير أسبوعية', position: 3, active: true }],
    ['teamMember', { name: 'م. خالد فاروق', title: 'المدير الفني', position: 1, active: true }], ['teamMember', { name: 'م. دينا عمرو', title: 'مهندسة تصميم', position: 2, active: true }],
    ['project', { name: 'فيلا سكنية – الشيخ زايد', clientId: '@client#0', location: 'الشيخ زايد', description: 'تصميم وتنفيذ فيلا 3 أدوار مع لاندسكيب', showInPortfolio: true }],
    ['project@1', { status: 'active' }], ['project@1', { status: 'completed' }], ['worker', { name: 'عم رجب', dailyRate: 40000 }], ['milestone', { projectId: '@project#0', title: 'صب الأساسات' }], ['task', { projectId: '@project#0', title: 'استلام حديد التسليح' }]],
  booking: [['branch', { name: 'فرع الزمالك', address: 'شارع 26 يوليو، الزمالك', phone: '0227778888', hours: 'يوميًا 11 ص – 11 م', active: true }],
    ['serviceCategory', { name: 'شعر' }], ['serviceCategory', { name: 'بشرة' }],
    ['service', { name: 'قص وتصفيف', categoryId: '@serviceCategory#0', durationMin: 45, price: 25000, description: 'قص احترافي مع استشوار', active: true }], ['service', { name: 'تنظيف بشرة عميق', categoryId: '@serviceCategory#1', durationMin: 60, price: 45000, active: true }],
    ['staff', { name: 'مي حسام', title: 'خبيرة تصفيف', branchId: '@branch#0', active: true, skills: [{ serviceId: '@service#0' }] }], ['staff', { name: 'هبة رامي', title: 'أخصائية بشرة', branchId: '@branch#0', active: true, skills: [{ serviceId: '@service#1' }] }],
    ...[0, 1, 2, 3, 4, 5, 6].flatMap((weekday) => [0, 1].map((i): [string, object] => ['schedule', { staffId: `@staff#${i}`, weekday, from: '11:00', to: '22:00' }])),
    ['servicePackage', { name: 'باقة 5 جلسات بشرة', serviceId: '@service#1', sessions: 5, price: 180000, validDays: 90, active: true }],
    ['customer', { name: 'سارة يحيى', phone: '01044455566' }],
    ['appointment', { customerId: '@customer#0', serviceId: '@service#0', staffId: '@staff#0', date: '@d+1', startTime: '13:00' }]],
  fleet: [['alertRecipient', { name: 'مدير العمليات', channel: 'email', address: 'ops@demo.local', onIncident: true, onEscalation: true, onSettlement: true }], ['alertRecipient', { name: 'هاتف غرفة العمليات', channel: 'whatsapp', address: '01000000000', onIncident: true, onEscalation: true, onSettlement: false }],
    ['branch', { name: 'مركز فرز القاهرة', kind: 'hub', address: 'الطريق الدائري، العبور', dailyCapacity: 5000, active: true, lat: '30.1950', lng: '31.4400' }], ['branch', { name: 'مركز فرز قنا', kind: 'hub', address: 'الطريق الصحراوي الغربي، قنا', dailyCapacity: 1500, active: true, lat: '26.1551', lng: '32.7160' }],
    ['branch', { name: 'فرع العبور', hubId: '@branch#0', address: 'المنطقة الصناعية، العبور', phone: '0244445555', active: true, lat: '30.2286', lng: '31.4778' }], ['branch', { name: 'فرع أسوان', hubId: '@branch#1', address: 'كورنيش النيل، أسوان', phone: '0972223333', active: true, lat: '24.0910', lng: '32.8990' }],
    ['transportLine', { fromHubId: '@branch#0', toHubId: '@branch#1', departureTime: '21:00', durationHours: 9, capacityKg: 800, costPerTrip: 350000, active: true }], ['transportLine', { fromHubId: '@branch#1', toHubId: '@branch#0', departureTime: '22:00', durationHours: 9, capacityKg: 800, costPerTrip: 350000, active: true }],
    ['area', { name: 'القاهرة', governorate: 'القاهرة', branchId: '@branch#2', estimatedDays: 1, active: true, lat: '30.0444', lng: '31.2357' }], ['area', { name: 'الإسكندرية', governorate: 'الإسكندرية', estimatedDays: 2, active: true, lat: '31.2001', lng: '29.9187' }],
    ['shippingFeeRule', { name: 'عادي', serviceType: 'standard', baseFee: 4500, perKgFee: 500, includedKg: 2, active: true }], ['shippingFeeRule', { name: 'سريع', serviceType: 'express', baseFee: 7500, perKgFee: 800, includedKg: 2, active: true }],
    ['customer', { name: 'متجر لمسة', phone: '01088899900' }], ['fleetVehicle', { plate: 'س ص ع 555', type: 'van', capacityKg: 800, costPerKm: 450 }], ['fleetVehicle', { plate: 'م ن ل 21', type: 'bike', capacityKg: 15, costPerKm: 120 }],
    ['area', { name: 'أسوان', governorate: 'أسوان', branchId: '@branch#3', estimatedDays: 4, active: true, lat: '24.0889', lng: '32.8998' }],
    // drivers with their zones, usual vehicle and shift (smart dispatch scores them)
    ['driver', { name: 'حسن المندوب', phone: '01099988877', branchId: '@branch#2', vehicleId: '@fleetVehicle#0', shiftStart: '08:00', shiftEnd: '20:00', zones: [{ areaId: '@area#0' }] }],
    ['driver', { name: 'سامي الموتوسيكل', phone: '01099911122', branchId: '@branch#2', vehicleId: '@fleetVehicle#1', shiftStart: '10:00', shiftEnd: '22:00', zones: [{ areaId: '@area#0' }, { areaId: '@area#1' }] }],
    ['shipment', { senderId: '@customer#0', branchId: '@branch#2', recipientName: 'منة الله', recipientPhone: '01011122233', recipientAddress: '15 شارع النصر', areaId: '@area#0', serviceType: 'standard', weightGrams: 1500 }],
    ['shipment', { senderId: '@customer#0', branchId: '@branch#2', recipientName: 'كريم علي', recipientPhone: '01022233344', recipientAddress: '3 كورنيش النيل', areaId: '@area#2', serviceType: 'express', priority: 'urgent', weightGrams: 4000, codAmount: 250000 }],
    ['shipment', { senderId: '@customer#0', branchId: '@branch#2', recipientName: 'هالة محمود', recipientPhone: '01033344455', recipientAddress: '22 شارع عباس العقاد', areaId: '@area#0', serviceType: 'express', priority: 'high', weightGrams: 900, codAmount: 45000 }],
    ['shipment', { senderId: '@customer#0', branchId: '@branch#2', recipientName: 'عمر سعيد', recipientPhone: '01044455566', recipientAddress: '7 شارع فؤاد', areaId: '@area#1', serviceType: 'standard', weightGrams: 3000 }],
    ['assignment', { shipmentId: '@shipment#0', driverId: '@driver#0' }], ['incident', { shipmentId: '@shipment#0', type: 'damaged', description: 'العميل بلّغ إن الكرتونة وصلت مفتوحة من جنب' }], ['shipment@1', { status: 'picked_up' }], ['shipment@1', { status: 'at_hub' }], ['lineTrip', { lineId: '@transportLine#0', date: '@d+0' }],
    // step 6 finance cycle: two cash deliveries by سامي already handed over (matched), one by حسن still with him (the settlement is prepared below by the cashier)
    ['shipment', { senderId: '@customer#0', branchId: '@branch#2', recipientName: 'ياسمين فاروق', recipientPhone: '01055566677', recipientAddress: '9 شارع مصدق', areaId: '@area#0', serviceType: 'standard', weightGrams: 1000, codAmount: 120000 }],
    ['shipment', { senderId: '@customer#0', branchId: '@branch#2', recipientName: 'محمود عادل', recipientPhone: '01066677788', recipientAddress: '40 شارع جامعة الدول', areaId: '@area#0', serviceType: 'standard', weightGrams: 2000, codAmount: 60000 }],
    ['shipment', { senderId: '@customer#0', branchId: '@branch#2', recipientName: 'نادين سامح', recipientPhone: '01077788899', recipientAddress: '5 شارع الثورة', areaId: '@area#0', serviceType: 'express', weightGrams: 1200, codAmount: 35000 }],
    ['assignment', { shipmentId: '@shipment#4', driverId: '@driver#1' }], ['assignment', { shipmentId: '@shipment#5', driverId: '@driver#1' }], ['assignment', { shipmentId: '@shipment#6', driverId: '@driver#0', vehicleId: '@fleetVehicle#0' }],
    ...[4, 5, 6].flatMap((i) => ['picked_up', 'out_for_delivery', 'delivered'].map((status) => [`shipment@${i}`, { status }] as [string, Record<string, unknown>])),
    ['cashHandover', { driverId: '@driver#1', countedAmount: 180000, receiptNo: '101' }], ['fleetExpense', { vehicleId: '@fleetVehicle#1', driverId: '@driver#1', type: 'fuel', amount: 15000, date: '@d+0', note: 'بنزين الموتوسيكل' }],
    // route planning: today's parcels waiting at فرع العبور, each with its drop point on the map (two with a delivery window)
    ...([['ريهام نبيل', '01110000001', '14 شارع مكرم عبيد، مدينة نصر', '30.0566', '31.3301', 1800], ['شادي فؤاد', '01110000002', '6 ميدان الكوربة، مصر الجديدة', '30.0911', '31.3225', 2500, '12:00', '15:00'],
      ['لبنى صبري', '01110000003', 'الحي الأول، التجمع الخامس', '30.0074', '31.4913', 3200], ['مروان حمدي', '01110000004', 'الحي الثالث، الشروق', '30.1210', '31.6070', 1200], ['أسماء رضا', '01110000005', 'الحي الأول، العبور', '30.2120', '31.4630', 900],
      ['زياد مجدي', '01110000006', 'B6، مدينتي', '30.0960', '31.6380', 4100, '10:00', '13:00'], ['هبة الله سمير', '01110000007', 'المرحلة الثانية، الرحاب', '30.0580', '31.4920', 2200], ['عمرو صلاح', '01110000008', 'شارع النزهة، النزهة', '30.1080', '31.3510', 1500]] as [string, string, string, string, string, number, string?, string?][])
      .map(([recipientName, recipientPhone, recipientAddress, lat, lng, weightGrams, windowFrom, windowTo]) => ['shipment', { senderId: '@customer#0', branchId: '@branch#2', recipientName, recipientPhone, recipientAddress, areaId: '@area#0', serviceType: 'standard', weightGrams, lat, lng, ...(windowFrom ? { windowFrom, windowTo } : {}) }] as [string, Record<string, unknown>]),
    ['shippingRequest', { name: 'متجر بيتي أونلاين', phone: '01155566677', pickupAddress: 'قنا، شارع الجمهورية', dropAddress: 'القاهرة، مدينة نصر، 12 شارع مكرم عبيد', weightGrams: 2000, serviceType: 'express', description: 'ملابس' }]],
};
// a sample value '@entity#n' is the id of the n-th sample row of that entity made above it; '@d+n' is the date n days from today;
// an entry named 'entity@n' updates (PATCH) that row instead of creating one, e.g. publishing a course once it has a lesson
const sampleValue = (v: unknown, made: Record<string, string[]>): unknown => {
  if (Array.isArray(v)) return v.map((x) => sampleValue(x, made));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, sampleValue(x, made)]));
  if (typeof v !== 'string' || !v.startsWith('@')) return v;
  const d = /^@d\+(\d+)$/.exec(v); if (d) return new Date(Date.now() + Number(d[1]) * 86_400_000).toISOString().slice(0, 10);
  const [entity, n] = v.slice(1).split('#'); return made[entity]?.[Number(n)] ?? v;
};

async function main() {
  const db = createDb(databaseFile()); seedPlatform(db);
  // A demo that shows more than Starter allows trials a bigger plan, set before any of its data so the plan limits hold for it like for anyone:
  // the company (4 logins) and the restaurant and salon (2 branches each) Professional; the fleet (6 logins, a hub and 3 branches) Business
  const DEMO_TIER: Partial<Record<string, 'professional' | 'business'>> = { business: 'professional', restaurant: 'professional', booking: 'professional', fleet: 'business' };
  const app = createApp({ db, secureCookies: false, authRateLimitMax: 10_000, publicFormRateLimitMax: 10_000, rootDomain: process.env.ROOT_DOMAIN ?? 'localhost' });
  const rows: string[] = [];
  for (const p of PRODUCTS) {
    const slug = `demo-${p}`; const agent = request.agent(app);
    const r = await agent.post('/api/v1/auth/register-business').send({ businessName: NAMES[p], slug, productSlug: p, name: 'مدير تجريبي', email: `${slug}@demo.local`, password: PASSWORD });
    if (r.status !== 201) { rows.push(`${p}: skipped (${r.status} ${r.body?.error?.message ?? ''})`); continue; }
    const csrf = r.body.data.csrfToken as string; let ok = 0, bad = 0; const made: Record<string, string[]> = {};
    const tier = DEMO_TIER[p]; if (tier) await db.update(subscriptions).set({ planId: sql`(select id from plans where product_slug = ${p} and tier = ${tier})` }).where(eq(subscriptions.tenantId, r.body.data.tenant.id));
    for (const [entity, raw] of SAMPLES[p] ?? []) {
      const body = sampleValue(raw, made) as object; const [key, n] = entity.split('@');
      const c = n === undefined ? await agent.post(`/api/v1/tenant/p/${key}`).set('x-csrf-token', csrf).send(body) : await agent.patch(`/api/v1/tenant/p/${key}/${made[key]?.[Number(n)]}`).set('x-csrf-token', csrf).send(body);
      if (c.status === 201 || (n !== undefined && c.status === 200)) { ok++; if (n === undefined) (made[key] ??= []).push(c.body.data.id); } else { bad++; console.error(`[seed:demo] ${p}.${entity} failed: ${c.status} ${c.body?.error?.message}`); } }
    // publish the starter website (same endpoints the site builder uses) so the demo site and its portal open in the browser
    await agent.get('/api/v1/tenant/site'); const pub = await agent.post('/api/v1/tenant/site/publish').set('x-csrf-token', csrf);
    if (pub.status !== 200) console.error(`[seed:demo] ${p} site publish failed: ${pub.status}`);
    if (p === 'business') { // a project with stages, tasks, cost and a deliverable, and an employee login that sees only their own tasks
      const login = async (name: string, email: string, role: string) => { const x = await agent.post('/api/v1/tenant/employees').set('x-csrf-token', csrf).send({ name, email, password: PASSWORD, role }); if (x.status !== 201) console.error(`[seed:demo] login ${email} failed: ${x.status} ${x.body?.error?.message}`); };
      const mk = async (entity: string, body: object) => (await agent.post(`/api/v1/tenant/p/${entity}`).set('x-csrf-token', csrf).send(body)).body.data?.id as string;
      const cust = await mk('customer', { name: 'شركة النور (تجريبي)', phone: '01012345678', email: 'client@demo.local', company: 'شركة النور للتجارة' }); const mona = await mk('employee', { name: 'منى (مدير المشروع)', email: 'mona@demo.local' }); const emp = await mk('employee', { name: 'موظف تجريبي', email: 'emp@demo.local' });
      await login('موظف تجريبي', 'emp@demo.local', 'employee');
      const pj = await mk('project', { name: 'موقع شركة النور', customerId: cust, managerId: mona, status: 'active', budget: 5000000, startDate: new Date().toISOString().slice(0, 10) });
      const d1 = await mk('projectStage', { projectId: pj, name: 'التصميم', position: 1, status: 'doing' }); const d2 = await mk('projectStage', { projectId: pj, name: 'البرمجة', position: 2 });
      const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
      for (const t of [{ title: 'تصميم الصفحة الرئيسية', stageId: d1, assigneeId: emp, status: 'doing', dueDate: day(2) }, { title: 'اعتماد الألوان مع العميل', stageId: d1, assigneeId: mona, status: 'review', dueDate: day(1) }, { title: 'تحليل المتطلبات', stageId: d1, assigneeId: mona, status: 'done', dueDate: day(-3) },
        { title: 'بناء لوحة التحكم', stageId: d2, assigneeId: emp, dueDate: day(10), priority: 'high' }, { title: 'ربط الدفع', stageId: d2, assigneeId: mona, dueDate: day(14) }]) await mk('task', { projectId: pj, ...t });
      await mk('task', { title: 'مهمة بدون مشروع', assigneeId: mona, dueDate: day(5) }); await mk('projectMember', { projectId: pj, employeeId: emp, role: 'مصمم' }); await mk('projectCost', { projectId: pj, category: 'freelancer', amount: 800000, note: 'مصور' }); await mk('deliverable', { projectId: pj, stageId: d1, title: 'مسودة التصميم', status: 'submitted' });
      const till = await mk('cashAccount', { name: 'الخزينة الرئيسية', kind: 'cash', openingBalance: 1000000 }); await mk('cashAccount', { name: 'البنك الأهلي', kind: 'bank', openingBalance: 5000000 });
      await mk('expense', { category: 'rent', amount: 300000, date: new Date().toISOString().slice(0, 10), cashAccountId: till, vendor: 'إيجار المكتب' });
      const inv = await mk('invoice', { customerId: cust, projectId: pj, taxBp: 1400, lines: [{ description: 'دفعة مقدمة — تصميم الموقع', unitPrice: 2000000, qty: 1 }] });
      await agent.patch(`/api/v1/tenant/p/invoice/${inv}`).set('x-csrf-token', csrf).send({ status: 'issued' }); await mk('payment', { invoiceId: inv, amount: 1000000, method: 'transfer' });
      // step 5: services and packages, a contract waiting for the client's signature, a content plan across every state, campaigns, shoots, messages, and the client's portal login
      const ind = await mk('industry', { name: 'التجزئة والمطاعم' }); const svc = await mk('service', { name: 'إدارة السوشيال ميديا', description: 'خطة محتوى شهرية وتصميم ونشر وتقارير', industryId: ind }); const web = await mk('service', { name: 'تصميم المواقع', description: 'مواقع سريعة متجاوبة بالعربي والإنجليزي', taskTemplate: [{ title: 'اجتماع المتطلبات مع العميل', days: 1 }, { title: 'تصميم الواجهات', days: 7 }, { title: 'البرمجة والربط', days: 21 }, { title: 'الاختبار والتسليم', days: 28 }] }); await mk('service', { name: 'التصوير والمونتاج', description: 'تصوير منتجات وفيديوهات قصيرة', industryId: ind });
      await mk('servicePackage', { name: 'باقة البداية', serviceId: svc, price: 450000, billing: 'monthly', includes: '8 منشورات شهريًا\nتصميم احترافي\nتقرير أداء شهري' });
      const pkg = await mk('servicePackage', { name: 'باقة النمو', serviceId: svc, price: 900000, billing: 'monthly', featured: true, includes: '16 منشورًا و4 ريلز\nإدارة الإعلانات الممولة\nتصوير شهري\nتقرير أسبوعي' });
      await mk('servicePackage', { name: 'باقة الشركات', serviceId: svc, price: 1800000, billing: 'monthly', includes: 'محتوى يومي\nفريق مخصص\nحملات متعددة المنصات\nاجتماع أسبوعي' });
      const ct = await mk('contract', { customerId: cust, projectId: pj, packageId: pkg, startDate: day(0), endDate: day(180), terms: '1. مدة العقد ستة أشهر.\n2. يحق للعميل تعديلين على كل تصميم.\n3. تُدفع القيمة الشهرية مقدمًا.' });
      await agent.patch(`/api/v1/tenant/p/contract/${ct}`).set('x-csrf-token', csrf).send({ status: 'sent' });
      const des = await mk('employee', { name: 'سارة (مصممة)', email: 'sara@demo.local' }); await login('سارة (مصممة)', 'sara@demo.local', 'employee'); // a login that sees only her own content
      await mk('socialAccount', { customerId: cust, platform: 'instagram', handle: '@alnoor', url: 'https://instagram.com/alnoor', followers: 12400 }); await mk('socialAccount', { customerId: cust, platform: 'facebook', handle: 'AlNoor', followers: 38000 });
      const plan = await mk('contentPlan', { customerId: cust, projectId: pj, title: 'خطة هذا الشهر', startDate: day(-10), endDate: day(20), status: 'active', goal: 'زيادة الطلبات من إنستجرام' });
      const flow = ['in_progress', 'internal_review', 'client_review', 'approved', 'published'];
      const posts: [string, string, string, number, number][] = [['عرض الافتتاح', 'instagram', 'reel', -6, 5], ['صور المنتجات الجديدة', 'facebook', 'carousel', -2, 4], ['تصميم إعلان رمضان', 'instagram', 'post', 2, 3], ['فيديو آراء العملاء', 'tiktok', 'video', 4, 2], ['نصائح الأسبوع', 'facebook', 'post', 7, 1], ['ستوري المسابقة', 'instagram', 'story', 9, 0], ['مقال المدونة', 'website', 'article', 12, 0]];
      for (const [title, platform, format, d, steps] of posts) { const id = await mk('contentItem', { planId: plan, title, platform, format, publishDate: day(d), publishTime: '19:00', designerId: des, caption: `${title} — اكتشف عروضنا الآن`, finalUrl: 'https://images.unsplash.com/photo-1557804506-669a67965ba0' });
        for (const st of flow.slice(0, steps)) await agent.patch(`/api/v1/tenant/p/contentItem/${id}`).set('x-csrf-token', csrf).send({ status: st }); }
      await mk('campaign', { name: 'حملة الافتتاح', customerId: cust, platform: 'facebook', objective: 'leads', budget: 1500000, spent: 980000, startDate: day(-12), endDate: day(18), status: 'running', impressions: 184000, clicks: 5200, leads: 214, conversions: 37 });
      await mk('campaign', { name: 'زيارات الموقع', customerId: cust, platform: 'google', objective: 'traffic', budget: 600000, spent: 570000, startDate: day(-20), status: 'running', impressions: 61000, clicks: 3900, leads: 41 });
      await mk('campaign', { name: 'إطلاق المنتج الجديد', customerId: cust, platform: 'tiktok', objective: 'awareness', budget: 800000, startDate: day(10), status: 'planned' });
      await mk('shootRequest', { title: 'تصوير منتجات المجموعة الجديدة', customerId: cust, projectId: pj, kind: 'photo', date: day(3), time: '11:00', location: 'فرع المعادي', photographerId: emp, status: 'scheduled' });
      await mk('shootRequest', { title: 'فيديو تعريفي بالشركة', customerId: cust, kind: 'video', date: day(8), time: '14:00', location: 'المقر الرئيسي' });
      await mk('clientMessage', { customerId: cust, projectId: pj, body: 'أهلًا بكم، تم رفع مسودة التصميم للمراجعة.' });
      // step 6: departments, salaries, attendance, leave, a payroll draft, a review, and the automations (a service's standard tasks; an accepted offer opens its project and contract)
      const put = (entity: string, id: string, body: object) => agent.patch(`/api/v1/tenant/p/${entity}/${id}`).set('x-csrf-token', csrf).send(body);
      await login('منى (مدير المشروع)', 'mona@demo.local', 'project_manager'); // a department manager: sees her departments only
      await login('هاني (محاسب)', 'acc@demo.local', 'accountant'); // the accountant: invoices, payments, expenses and ledgers only
      const dDesign = await mk('department', { name: 'التصميم والمحتوى', managerId: mona }); const dDev = await mk('department', { name: 'البرمجة', managerId: mona });
      await put('employee', mona, { departmentId: dDev, position: 'مدير مشاريع', salary: 2200000, hireDate: '2023-02-01' }); await put('employee', emp, { departmentId: dDev, position: 'مطور', salary: 1500000, hireDate: '2024-06-15' });
      await put('employee', des, { departmentId: dDesign, position: 'مصممة جرافيك', salary: 1300000, hireDate: '2024-09-01' }); await mk('employee', { name: 'كريم (مصور مستقل)', kind: 'freelancer', position: 'مصور', departmentId: dDesign });
      for (let k = 1; k <= 8; k++) { const d = day(-k); if (new Date(`${d}T00:00:00Z`).getUTCDay() === 5) continue; // Fridays off
        await mk('attendance', { employeeId: emp, date: d, checkIn: k === 3 ? '10:20' : '09:05', checkOut: '17:10', status: k === 3 ? 'late' : 'present' }); await mk('attendance', { employeeId: des, date: d, ...(k === 5 ? { status: 'absent' } : { checkIn: '09:00', checkOut: '16:45' }) }); }
      await mk('leaveRequest', { employeeId: emp, type: 'annual', fromDate: day(12), toDate: day(14), reason: 'سفر عائلي' });
      const lv = await mk('leaveRequest', { employeeId: des, type: 'sick', fromDate: day(1), toDate: day(2), reason: 'موعد طبي' }); await put('leaveRequest', lv, { status: 'approved' });
      await mk('payrollRun', { month: day(0).slice(0, 7) });
      await mk('performanceReview', { employeeId: emp, reviewerId: mona, period: day(0).slice(0, 7), quality: 4, delivery: 3, teamwork: 5, initiative: 4, strengths: 'سريع في التنفيذ ومتعاون مع الفريق', improvements: 'الالتزام بمواعيد التسليم' });
      await mk('project', { name: 'متجر إلكتروني — شركة النور', customerId: cust, managerId: mona, serviceId: web, status: 'planning', startDate: day(0), endDate: day(2), budget: 3500000 }); // its tasks come from the service
      await put('project', pj, { serviceId: svc }); const inv2Id = await mk('invoice', { customerId: cust, projectId: pj, lines: [{ description: 'إدارة السوشيال ميديا — الشهر الأول', unitPrice: 900000, qty: 1 }] }); await put('invoice', inv2Id, { status: 'issued' });
      const lead = await mk('customer', { name: 'مطاعم الشام (تجريبي)', company: 'مطاعم الشام', phone: '01098765432' }); await mk('deal', { customerId: lead, title: 'إدارة سوشيال ميديا لـ3 فروع', value: 2700000, stage: 'negotiation', expectedClose: day(10) });
      await mk('deal', { customerId: lead, title: 'تصوير قائمة الطعام', value: 600000, stage: 'proposal', expectedClose: day(20) }); const lostDeal = await mk('deal', { customerId: lead, title: 'موقع حجوزات', value: 1500000, stage: 'qualified' }); await put('deal', lostDeal, { stage: 'lost' });
      const dl = await mk('deal', { customerId: cust, title: 'هوية بصرية كاملة', value: 1600000, stage: 'proposal' });
      const qt = await mk('quotation', { customerId: cust, dealId: dl, title: 'هوية بصرية كاملة', lines: [{ description: 'شعار ودليل استخدام', qty: 1, unitPrice: 1200000 }, { description: 'قوالب سوشيال ميديا', qty: 10, unitPrice: 40000 }], taxBp: 1400 });
      await put('quotation', qt, { status: 'sent' }); await put('quotation', qt, { status: 'accepted' }); // wins the deal, then opens one project and a draft contract by itself
      for (const [m, amount, category] of [[-1, 280000, 'utilities'], [-2, 300000, 'rent'], [-3, 450000, 'marketing'], [-4, 300000, 'rent'], [-5, 150000, 'other']] as const) await mk('expense', { category, amount, date: day(m * 30), cashAccountId: till, vendor: 'مصروفات تشغيل' });
      const portal = request.agent(app); const ph = `${slug}.${process.env.ROOT_DOMAIN ?? 'localhost'}`;
      const pr = await portal.post('/api/v1/public/portal/register').set('Host', ph).send({ name: 'عميل شركة النور', email: 'client@demo.local', password: PASSWORD, locale: 'ar' });
      if (pr.status === 201) await portal.post('/api/v1/public/portal/business/messages').set('Host', ph).set('x-csrf-token', pr.body.data.csrfToken).send({ body: 'ممتاز، متى نتوقع النسخة النهائية؟', projectId: pj });
      rows.push(`business: demo project + employee logins emp@demo.local, sara@demo.local, manager mona@demo.local + client portal client@demo.local (${pr.status === 201 ? 'created' : 'not created: ' + pr.status})`);
    }
    if (p === 'medical' && made.doctor?.length && made.patient?.length) { // a conference leave on the calendar, and an X-ray kept on a tooth of the first patient
      const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
      await agent.post('/api/v1/tenant/p/doctorLeave').set('x-csrf-token', csrf).send({ doctorId: made.doctor[0], fromDate: day(20), toDate: day(22), reason: 'conference', notes: 'مؤتمر طب الأسنان السنوي' });
      const tooth = (await agent.post('/api/v1/tenant/p/toothRecord').set('x-csrf-token', csrf).send({ patientId: made.patient[0], tooth: '36', condition: 'caries', surfaces: [{ surface: 'occlusal' }], note: 'تسوس ظاهر في الأشعة' })).body.data?.id as string | undefined;
      if (tooth) await agent.post(`/api/v1/tenant/files?purpose=medical&entityType=toothRecord&entityId=${tooth}`).set('x-csrf-token', csrf).set('content-type', 'application/octet-stream').set('x-file-name', 'xray-36.png').send(scenePng('xray', 320, 240));
      const inv = (await agent.post('/api/v1/tenant/p/invoice').set('x-csrf-token', csrf).send({ patientId: made.patient[0], lines: [{ desc: 'كشف باطنة', qty: 1, unitPrice: 30000 }, { desc: 'تحليل صورة دم كاملة', qty: 1, unitPrice: 15000 }] })).body.data?.id as string | undefined;
      if (inv) await agent.patch(`/api/v1/tenant/p/invoice/${inv}`).set('x-csrf-token', csrf).send({ status: 'issued' }); // an issued invoice to take payment on
    }
    if (p === 'restaurant' && made.menuItem?.length > 3 && made.restaurantTable?.length > 6) { // a second branch with its prices, stock with recipes, a full purchase cycle with a return, loyalty, a held QR order, a merged bill, the waitlist and the till
      const mk = async (entity: string, body: object) => { const x = await agent.post(`/api/v1/tenant/p/${entity}`).set('x-csrf-token', csrf).send(body); if (x.status !== 201) console.error(`[seed:demo] restaurant.${entity} failed: ${x.status} ${x.body?.error?.message}`); return x.body.data?.id as string | undefined; };
      const set = async (entity: string, id: string | undefined, body: object) => { if (!id) return; const x = await agent.patch(`/api/v1/tenant/p/${entity}/${id}`).set('x-csrf-token', csrf).send(body); if (x.status !== 200) console.error(`[seed:demo] restaurant.${entity} update failed: ${x.status} ${x.body?.error?.message}`); };
      const call = async (path: string, body: object) => { const x = await agent.post(`/api/v1/tenant/restaurant${path}`).set('x-csrf-token', csrf).send(body); if (x.status >= 300) console.error(`[seed:demo] restaurant${path} failed: ${x.status} ${x.body?.error?.message}`); return x.body.data; };
      const [grill, chicken, mango] = made.menuItem; const [t1, t2, t3, t4, , g1] = made.restaurantTable; const maadi = made.branch[0];
      const nasr = await mk('branch', { name: 'فرع مدينة نصر', address: 'شارع عباس العقاد، مدينة نصر', phone: '0222223333', hours: 'يوميًا 1 ظ – 1 ص' });
      await mk('branchPrice', { branchId: nasr, itemId: grill, price: 34000 }); await mk('branchPrice', { branchId: nasr, itemId: mango, available: false });
      const kofta = await mk('ingredient', { name: 'لحم مفروم', unit: 'g', reorderLevel: 2000, unitCost: 45 }); const rice = await mk('ingredient', { name: 'أرز', unit: 'g', reorderLevel: 3000, unitCost: 4 }); const chick = await mk('ingredient', { name: 'فراخ', unit: 'pcs', reorderLevel: 6, unitCost: 9000 });
      await mk('recipe', { itemId: grill, lines: [{ ingredientId: kofta, qty: 350 }, { ingredientId: rice, qty: 200 }] }); await mk('recipe', { itemId: chicken, lines: [{ ingredientId: chick, qty: 1 }, { ingredientId: rice, qty: 150 }] });
      const sup = await mk('supplier', { name: 'جزارة الأمانة', phone: '01011223344' });
      const pu = await mk('purchase', { supplierId: sup, branchId: maadi, reference: 'فاتورة 5521', lines: [{ ingredientId: kofta, qty: 12000, unitCost: 45 }, { ingredientId: rice, qty: 20000, unitCost: 4 }, { ingredientId: chick, qty: 30, unitCost: 9000 }] });
      await set('purchase', pu, { status: 'ordered' }); await set('purchase', pu, { status: 'received' });
      await mk('purchaseReturn', { purchaseId: pu, reason: 'فراخ غير مطابقة للمواصفات', lines: [{ ingredientId: chick, qty: 2 }] });
      await mk('supplierPayment', { purchaseId: pu, amount: 500000, method: 'cash' });
      await mk('purchase', { supplierId: sup, branchId: maadi, reference: 'طلب الأسبوع القادم', lines: [{ ingredientId: kofta, qty: 8000, unitCost: 46 }] });
      const acc = (await agent.get('/api/v1/tenant/p/ledgerAccount?pageSize=100')).body.data as { id: string; data: { code: string } }[]; const ac = (c: string) => acc.find((x) => x.data.code === c)?.id; // the chart opened with the first purchase
      if (ac('1000') && ac('1010') && ac('3000')) await mk('journalEntry', { memo: 'رأس المال الافتتاحي', lines: [{ accountId: ac('1000'), debit: 2000000, credit: 0 }, { accountId: ac('1010'), debit: 5000000, credit: 0 }, { accountId: ac('3000'), debit: 0, credit: 7000000 }] });
      await mk('loyaltyRule', { name: 'نقطة لكل 10 جنيه', earnPer: 1000, earnPoints: 1, pointValue: 50 });
      await mk('shift', { openingCash: 100000 }); // an open till for the cashier
      const paid = async (body: object, method = 'cash') => { const id = await mk('order', { branchId: maadi, ...body }); await set('order', id, { status: 'preparing' }); await set('order', id, { paymentStatus: 'paid', paymentMethod: method }); return id; };
      const o1 = await paid({ type: 'takeaway', customerName: 'منى سمير', customerPhone: '01066655544', lines: [{ itemId: grill, qty: 2 }, { itemId: mango, qty: 2 }] });
      await set('order', o1, { status: 'ready' }); await set('order', o1, { status: 'completed' });
      await paid({ type: 'drive_thru', carNote: 'كيا بيضاء', lines: [{ itemId: chicken, qty: 1 }] }, 'card');
      await mk('order', { type: 'pickup', branchId: maadi, customerName: 'منى سمير', customerPhone: '01066655544', pickupAt: '21:30', lines: [{ itemId: chicken, qty: 2 }] });
      const a = await mk('order', { type: 'dine_in', branchId: maadi, tableId: t1, lines: [{ itemId: grill, qty: 3 }, { itemId: mango, qty: 3 }] }); await set('order', a, { status: 'preparing' });
      if (a) await call(`/orders/${a}/void`, { index: 1, qty: 1, reason: 'العميل غيّر رأيه' });
      const b = await mk('order', { type: 'dine_in', branchId: maadi, tableId: t2, lines: [{ itemId: chicken, qty: 1 }] }); if (a && b) await call('/orders/merge', { fromId: b, intoId: a });
      await mk('order', { type: 'dine_in', branchId: maadi, tableId: t4, channel: 'qr', hold: true, customerName: 'ضيف الطاولة', notes: 'QR — T4', lines: [{ itemId: chicken, qty: 2 }, { itemId: mango, qty: 2 }] });
      await mk('order', { type: 'takeaway', branchId: nasr, lines: [{ itemId: grill, qty: 1 }] }); // the Nasr City price
      await mk('ingredientMovement', { ingredientId: rice, type: 'waste', qty: 400, reason: 'أرز محروق', branchId: maadi });
      await mk('stockCount', { ingredientId: kofta, branchId: maadi, countedQty: 9500, note: 'جرد آخر الأسبوع' });
      await call('/tables/merge', { intoId: t3, tableIds: [g1] });
      await mk('waitlistParty', { name: 'عائلة الشريف', phone: '01099988877', partySize: 5, quotedMin: 20 }); const w2 = await mk('waitlistParty', { name: 'أحمد يوسف', phone: '01055544433', partySize: 2, quotedMin: 10 }); await set('waitlistParty', w2, { status: 'notified' });
      await mk('expense', { category: 'utilities', amount: 85000, method: 'cash', note: 'فاتورة الكهرباء' }); await mk('expense', { category: 'rent', amount: 1500000, method: 'bank', note: 'إيجار الشهر' });
      rows.push('restaurant: floor plan, QR codes, two branches, purchases with a return, loyalty, a merged bill, the waitlist and the treasury');
    }
    if (p === 'booking' && made.staff?.length > 1 && made.customer?.length) { // a second branch with its own stock, a membership, a segment with a draft campaign, a received purchase, a staff login, a paid deposit rule and a completed visit
      const mk = async (entity: string, body: object) => { const x = await agent.post(`/api/v1/tenant/p/${entity}`).set('x-csrf-token', csrf).send(body); if (x.status !== 201) console.error(`[seed:demo] booking.${entity} failed: ${x.status} ${x.body?.error?.message}`); return x.body.data?.id as string | undefined; };
      const set = async (entity: string, id: string | undefined, body: object) => { if (!id) return; const x = await agent.patch(`/api/v1/tenant/p/${entity}/${id}`).set('x-csrf-token', csrf).send(body); if (x.status !== 200) console.error(`[seed:demo] booking.${entity} update failed: ${x.status} ${x.body?.error?.message}`); };
      const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
      const [zamalek] = made.branch; const maadi = await mk('branch', { name: 'فرع المعادي', address: 'شارع 9، المعادي', phone: '0225556666', hours: 'يوميًا 12 م – 10 م', active: true });
      await mk('room', { name: 'كرسي 1 — الزمالك', kind: 'chair', branchId: zamalek }); await mk('room', { name: 'غرفة البشرة — الزمالك', kind: 'room', branchId: zamalek });
      const shampoo = await mk('product', { name: 'شامبو احترافي', sku: 'SH-01', unit: 'زجاجة', price: 30000, cost: 18000, lowStockAt: 5 }); const mask = await mk('product', { name: 'ماسك بشرة', sku: 'MK-02', unit: 'عبوة', price: 15000, cost: 8000, lowStockAt: 10 });
      await mk('stockMovement', { productId: shampoo, type: 'in', qty: 12, reason: 'رصيد افتتاحي' }); await mk('stockMovement', { productId: mask, type: 'in', qty: 4, reason: 'رصيد افتتاحي', branchId: zamalek });
      const sup = await mk('supplier', { name: 'مستلزمات التجميل الحديثة', phone: '01011122233', email: 'sales@beauty-supply.example' });
      const po = await mk('purchaseOrder', { supplierId: sup, branchId: maadi, expectedOn: day(0), lines: [{ productId: shampoo, qty: 10, unitCost: 17000 }, { productId: mask, qty: 20, unitCost: 7500 }] });
      await set('purchaseOrder', po, { status: 'ordered' }); await set('purchaseOrder', po, { status: 'received' });
      await mk('purchaseOrder', { supplierId: sup, branchId: zamalek, lines: [{ productId: mask, qty: 15, unitCost: 7500 }], notes: 'طلب الشهر القادم' });
      const gold = await mk('membershipPlan', { name: 'العضوية الذهبية', monthlyPrice: 50000, discountBp: 1500, description: 'خصم 15% على كل الخدمات طوال مدة العضوية' });
      await mk('membership', { customerId: made.customer[0], planId: gold, startDate: day(0), months: 3, paidAmount: 150000, method: 'card' });
      const nour = await mk('customer', { name: 'نور الهدى', phone: '01055566677', email: 'nour@example.com' }); await mk('customer', { name: 'ريم عادل', phone: '01066677788', acceptsMarketing: false });
      const seg = await mk('customerSegment', { name: 'غير الأعضاء', membership: 'non_members', notes: 'لعرض العضوية الذهبية' });
      await mk('coupon', { code: 'WELCOME10', kind: 'percent', bp: 1000, endsOn: day(60) });
      await mk('campaign', { name: 'عرض العضوية الذهبية', segmentId: seg, channel: 'whatsapp', message: 'اشتركي في العضوية الذهبية واحصلي على خصم 15% على كل زياراتك، واستخدمي كوبون WELCOME10 لخصم 10% على زيارتك القادمة.', couponCode: 'WELCOME10' });
      await set('staff', made.staff[1], { email: 'staff@demo.local' });
      const login = await agent.post('/api/v1/tenant/employees').set('x-csrf-token', csrf).send({ name: 'هبة رامي', email: 'staff@demo.local', password: PASSWORD, role: 'service_staff' });
      if (login.status !== 201) console.error(`[seed:demo] booking staff login failed: ${login.status} ${login.body?.error?.message}`);
      const visit = await mk('appointment', { customerId: nour, serviceId: made.service[1], staffId: made.staff[1], branchId: zamalek, date: day(1), startTime: '11:00' });
      await set('appointment', visit, { status: 'confirmed' }); await set('appointment', visit, { status: 'arrived' }); await set('appointment', visit, { status: 'completed' });
      const bill = visit ? (await agent.get(`/api/v1/tenant/p/appointment/${visit}`)).body.data?.data : undefined; if (bill?.price) await mk('payment', { appointmentId: visit, amount: bill.price, method: 'cash' });
      await mk('appointment', { customerId: made.customer[0], serviceId: made.service[1], staffId: made.staff[1], branchId: zamalek, date: day(1), startTime: '15:00' }); // the member's visit: 15% off
      await mk('paymentAccount', { method: 'instapay', accountName: 'صالون الزمالك', handle: 'salon@instapay' });
      await mk('bookingRule', { name: 'عربون الحجز من الموقع', depositType: 'percent', depositBp: 3000, minNoticeMin: 60, maxAdvanceDays: 60 });
      rows.push(`booking: branches, stock, membership, campaign, purchase + staff login staff@demo.local (${login.status === 201 ? 'created' : 'not created: ' + login.status})`);
    }
    if (p === 'learning' && made.instructor?.length && made.student?.length && made.course?.length) { // a centre group with past and coming classes, the teacher's and a guardian's portal logins
      const mk = async (entity: string, body: object) => { const x = await agent.post(`/api/v1/tenant/p/${entity}`).set('x-csrf-token', csrf).send(body); if (x.status !== 201) console.error(`[seed:demo] learning.${entity} failed: ${x.status} ${x.body?.error?.message}`); return x.body.data?.id as string | undefined; };
      const set = (entity: string, id: string | undefined, body: object) => (id ? agent.patch(`/api/v1/tenant/p/${entity}/${id}`).set('x-csrf-token', csrf).send(body) : null);
      const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
      const [teacher] = made.instructor; const [yousef] = made.student; const course = made.course[0];
      await set('instructor', teacher, { email: 'teacher@demo.local' });
      const sara = await mk('student', { name: 'سارة أحمد', email: 'sara.student@demo.local' }); if (sara) await mk('enrollment', { studentId: sara, courseId: course });
      const group = await mk('studentGroup', { name: 'مجموعة السبت — تطوير الويب', courseId: course, instructorId: teacher, schedule: 'السبت والثلاثاء 6 م' });
      for (const st of [yousef, sara]) if (st && group) await mk('groupMember', { groupId: group, studentId: st });
      await mk('teacherPayRule', { instructorId: teacher, perClass: 30000, perAttendee: 2000 });
      const lesson = (date: string, time = '18:00') => mk('classSession', { kind: 'group', groupId: group, instructorId: teacher, date, startTime: time, durationMin: 90 });
      for (const [n, marks] of [[-7, ['present', 'absent']], [-3, ['present', 'late']]] as const) {
        const k = await lesson(day(n)); if (!k) continue;
        for (const [i, st] of [yousef, sara].entries()) if (st) await mk('classAttendance', { classSessionId: k, studentId: st, status: marks[i] });
        await set('classSession', k, { status: 'held' });
      }
      await lesson(day(0), '20:00'); await lesson(day(2)); await lesson(day(7));
      const parent = await mk('guardian', { name: 'نادية حسن', phone: '01012345678', email: 'parent@demo.local' });
      if (parent) await mk('guardianLink', { guardianId: parent, studentId: yousef, relation: 'mother', primary: true });
      await mk('feeInvoice', { studentId: yousef, title: 'رسوم شهر المجموعة', dueDate: day(5), lines: [{ description: 'اشتراك شهري', amount: 60000 }, { description: 'مذكرات', amount: 15000 }] });
      const ph = `${slug}.${process.env.ROOT_DOMAIN ?? 'localhost'}`; const reg = async (name: string, email: string) => (await request.agent(app).post('/api/v1/public/portal/register').set('Host', ph).send({ name, email, password: PASSWORD, locale: 'ar' })).status;
      const t = await reg('م. أحمد شوقي', 'teacher@demo.local'), g = await reg('نادية حسن', 'parent@demo.local');
      rows.push(`learning: a centre group with held and coming classes and attendance; portal logins teacher@demo.local (${t === 201 ? 'created' : 'not created: ' + t}) and parent@demo.local (${g === 201 ? 'created' : 'not created: ' + g})`);
    }
    if (p === 'realestate' && made.client?.length && made.property?.length > 4) { // a hold, an accepted quote that became a deal with its instalments, a sent quote, the month's money and targets, and the client's portal login
      const mk = async (entity: string, body: object) => { const x = await agent.post(`/api/v1/tenant/p/${entity}`).set('x-csrf-token', csrf).send(body); if (x.status !== 201) console.error(`[seed:demo] realestate.${entity} failed: ${x.status} ${x.body?.error?.message}`); return x.body.data?.id as string | undefined; };
      const set = (entity: string, id: string | undefined, body: object) => (id ? agent.patch(`/api/v1/tenant/p/${entity}/${id}`).set('x-csrf-token', csrf).send(body) : null);
      const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10); const month = day(0).slice(0, 7);
      const client = made.client[0]; const [, broker2] = made.broker;
      await mk('unitHold', { propertyId: made.property[3], clientId: client, hours: 48, note: 'ينتظر موافقة البنك على التمويل' });
      const q1 = await mk('priceQuote', { propertyId: made.property[4], clientId: client, brokerId: made.broker[0], discount: 20000000, downPayment: 60000000, installmentsCount: 8, everyMonths: 3, firstDueDate: day(0) });
      await set('priceQuote', q1, { status: 'sent' }); await set('priceQuote', q1, { status: 'accepted' });
      const q2 = await mk('priceQuote', { propertyId: made.property[1], clientId: client, brokerId: broker2, discount: 50000000, downPayment: 300000000, installmentsCount: 12, everyMonths: 3, firstDueDate: day(30) }); await set('priceQuote', q2, { status: 'sent' });
      const inst = (await agent.get(`/api/v1/tenant/p/installment?clientId=${client}&sort=dueDate&dir=asc&pageSize=3`)).body.data as { id: string; data: { amount: number } }[] | undefined;
      if (inst?.[0]) await mk('installmentPayment', { installmentId: inst[0].id, amount: inst[0].data.amount, method: 'bank_transfer', note: 'تحويل بنكي — المقدم' });
      await mk('expense', { date: day(0), category: 'marketing', amount: 2500000, paidTo: 'إعلانات فيسبوك', note: 'حملة كمبوند النخيل' });
      await mk('expense', { date: day(0), category: 'office_rent', amount: 1500000, paidTo: 'مالك المكتب' });
      await mk('salesTarget', { brokerId: made.broker[0], month, target: 500000000, dealsTarget: 2 }); await mk('salesTarget', { brokerId: broker2, month, target: 300000000, dealsTarget: 1 });
      await mk('maintenanceRequest', { propertyId: made.property[4], clientId: client, title: 'تسريب مياه في الحمام', priority: 'high' });
      const rep = await agent.post('/api/v1/tenant/employees').set('x-csrf-token', csrf).send({ name: 'منى عادل', email: 'rep@demo.local', password: PASSWORD, role: 'sales_rep' }); // sees only her own leads and viewings
      if (rep.status !== 201) console.error(`[seed:demo] login rep@demo.local failed: ${rep.status} ${rep.body?.error?.message}`);
      await mk('lead', { name: 'عمرو حسن', phone: '01066677788', brokerId: broker2, source: 'referral' });
      const ph = `${slug}.${process.env.ROOT_DOMAIN ?? 'localhost'}`;
      const pr = await request.agent(app).post('/api/v1/public/portal/register').set('Host', ph).send({ name: 'خالد منصور', email: 'client@demo.local', password: PASSWORD, locale: 'ar' });
      rows.push(`realestate: project units, a 48h hold, an accepted quote with its instalments, a sent quote, expenses and targets; sales rep login rep@demo.local; client portal client@demo.local (${pr.status === 201 ? 'created' : 'not created: ' + pr.status})`);
    }
    if (p === 'construction' && made.project?.length > 1) { // a running tower project with its whole cycle, photos for the portfolio and the portal, and the client's portal login
      const mk = async (entity: string, body: object) => (await agent.post(`/api/v1/tenant/p/${entity}`).set('x-csrf-token', csrf).send(body)).body.data?.id as string;
      const put = (entity: string, id: string, body: object) => agent.patch(`/api/v1/tenant/p/${entity}/${id}`).set('x-csrf-token', csrf).send(body);
      const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
      const up = async (name: string, kind: Scene) => (await agent.post('/api/v1/tenant/files?purpose=product').set('x-csrf-token', csrf).set('content-type', 'application/octet-stream').set('x-file-name', name).send(scenePng(kind))).body.data?.url as string;
      const [before, after, p1, p2, p3] = [await up('before.png', 'before'), await up('after.png', 'after'), await up('site-1.png', 'frame'), await up('site-2.png', 'walls'), await up('site-3.png', 'facade')];
      const [tower, villa] = made.project; const client = made.client[0];
      await put('project', villa, { images: [{ url: before, caption: 'الموقع قبل التنفيذ', kind: 'before' }, { url: after, caption: 'بعد التسليم', kind: 'after' }] });
      await put('client', client, { email: 'client@demo.local' });
      await put('project', tower, { status: 'active', startDate: day(-75), endDate: day(290) });
      for (const [svc, icon] of [[0, 'ruler'], [1, 'helmet'], [2, 'chart']] as const) if (made.service?.[svc]) await put('service', made.service[svc], { icon });
      // contract and two progress claims: the first is paid, the second waits for the client (portal / InstaPay)
      const ct = await mk('contract', { projectId: tower, title: 'عقد تنفيذ البرج السكني', value: 1_200_000_000, retentionBp: 500, signedDate: day(-80), startDate: day(-75), endDate: day(290) }); await put('contract', ct, { status: 'active' });
      for (const [cum, payIt] of [[180_000_000, true], [420_000_000, false]] as const) {
        const k = await mk('progressClaim', { projectId: tower, contractId: ct, periodTo: day(payIt ? -40 : -5), cumulativeValue: cum }); for (const st of ['submitted', 'approved']) await put('progressClaim', k, { status: st });
        const inv = (await agent.get(`/api/v1/tenant/p/progressClaim/${k}`)).body.data?.data?.invoiceId as string | undefined; if (payIt && inv) await mk('payment', { invoiceId: inv, amount: 171_000_000, method: 'transfer' });
      }
      for (const [category, amount] of [['labor', 150_000_000], ['material', 400_000_000], ['subcontract', 200_000_000], ['equipment', 50_000_000]] as const) await mk('budgetLine', { projectId: tower, category, amount });
      // one stock ledger: receipts, a transfer to the site store, issues to the project
      const main = await mk('warehouse', { name: 'المخزن الرئيسي', location: 'العبور' }), site = await mk('warehouse', { name: 'مخزن موقع التجمع', location: 'القاهرة الجديدة' });
      const cement = await mk('material', { sku: 'CEM-42', name: 'أسمنت بورتلاندي', unit: 'bag', cost: 15000, reorderLevel: 100 }), steel = await mk('material', { sku: 'STL-16', name: 'حديد تسليح 16 مم', unit: 'ton', cost: 4_500_000, reorderLevel: 5 });
      for (const b of [{ materialId: cement, type: 'in', qty: 500, warehouseId: main, reason: 'توريد' }, { materialId: steel, type: 'in', qty: 40, warehouseId: main, reason: 'توريد' }, { materialId: cement, type: 'transfer', qty: 200, warehouseId: main, toWarehouseId: site },
        { materialId: cement, type: 'out', qty: 120, warehouseId: site, projectId: tower, reason: 'صب سقف الدور الرابع' }, { materialId: steel, type: 'out', qty: 12, warehouseId: main, projectId: tower, reason: 'تسليح الأعمدة' }]) await mk('materialMovement', b);
      const plaster = await mk('supplier', { name: 'فريق النيل للمحارة', kind: 'subcontractor', phone: '01055566677' }); await mk('supplier', { name: 'مصنع السويس للأسمنت', kind: 'materials' });
      const sc = await mk('subcontract', { projectId: tower, supplierId: plaster, scope: 'أعمال المحارة للأدوار من 1 إلى 6', value: 60_000_000, startDate: day(-20), endDate: day(40) }); await put('subcontract', sc, { status: 'active' });
      await mk('expense', { projectId: tower, category: 'subcontract', amount: 25_000_000, date: day(-3), description: 'دفعة أولى للمحارة', subcontractId: sc });
      const crane = await mk('equipment', { name: 'ونش برجي', type: 'رفع', ownership: 'rented', dailyCost: 350_000 }); await mk('equipment', { name: 'خلاطة خرسانة', type: 'خرسانة', ownership: 'owned', dailyCost: 80_000 });
      await mk('equipmentLog', { equipmentId: crane, projectId: tower, date: day(-6), days: 6, note: 'رفع حديد الدور الخامس' });
      // the crew: assigned to the tower, today's attendance saved from the attendance screen
      const crew = [made.worker[0], await mk('worker', { name: 'حسن (نجار مسلح)', trade: 'نجارة', dailyRate: 45000, phone: '01066677788' }), await mk('worker', { name: 'علي (حداد)', trade: 'حدادة', dailyRate: 42000 }), await mk('worker', { name: 'م. سامح (مشرف موقع)', trade: 'إشراف', dailyRate: 90000 })];
      for (const w of crew) await mk('assignment', { workerId: w, projectId: tower, startDate: day(-30), endDate: day(60), role: 'فريق الموقع' });
      await agent.post('/api/v1/tenant/build/attendance').set('x-csrf-token', csrf).send({ projectId: tower, date: day(-1), entries: crew.map((workerId) => ({ workerId, hours: 8 })) });
      // stages, tasks (progress comes from done tasks) and the site diary with photos
      const st2 = await mk('milestone', { projectId: tower, title: 'الهيكل الخرساني', dueDate: day(60), status: 'in_progress' }); await mk('milestone', { projectId: tower, title: 'التشطيبات', dueDate: day(220) });
      if (made.milestone?.[0]) await put('milestone', made.milestone[0], { status: 'done' });
      for (const [title, status] of [['حفر وإحلال التربة', 'done'], ['صب القواعد', 'done'], ['أعمدة الدور الأرضي', 'done'], ['سقف الدور الرابع', 'doing'], ['أعمدة الدور الخامس', 'todo'], ['المباني والعزل', 'todo'], ['المحارة', 'todo'], ['التشطيبات والتسليم', 'todo']] as const) await mk('task', { projectId: tower, milestoneId: st2, title, status });
      if (made.task?.[0]) await put('task', made.task[0], { status: 'done' });
      await mk('siteReport', { projectId: tower, date: day(-14), notes: 'انتهاء صب أعمدة الدور الثالث واستلام حديد الدور الرابع.', progressPct: 28, photos: [{ url: p1, caption: 'الهيكل الخرساني' }] });
      await mk('siteReport', { projectId: tower, date: day(-2), notes: 'صب سقف الدور الرابع، وبدء أعمال المباني في الأدوار السفلية.', progressPct: 34, photos: [{ url: p2, caption: 'أعمال المباني' }, { url: p3, caption: 'الواجهة الأمامية' }] });
      await mk('siteReport', { projectId: tower, date: day(-1), notes: 'ملاحظة داخلية: تأخر توريد الرمل يومًا واحدًا.', visibleToClient: false });
      // website requests in the one inbox, and the client's portal account
      const ph = `${slug}.${process.env.ROOT_DOMAIN ?? 'localhost'}`; const form = (key: string, body: object) => request(app).post(`/api/v1/public/forms/${key}`).set('Host', ph).send(body);
      await form('inspection', { name: 'أحمد سمير', phone: '01077788899', projectType: 'تشطيب شقة 180 م', location: 'مدينة نصر', preferredDate: day(4), message: 'شقة جديدة نصف تشطيب' });
      await form('inquiry', { name: 'ريم خالد', phone: '01088899900', message: 'هل تنفذون تشطيبات المحلات التجارية؟' });
      const pr = await request.agent(app).post('/api/v1/public/portal/register').set('Host', ph).send({ name: 'شركة الأمل للاستثمار', email: 'client@demo.local', password: PASSWORD, locale: 'ar' });
      rows.push(`construction: tower project with claims, stock, subcontract, equipment and crew; client portal client@demo.local (${pr.status === 201 ? 'created' : 'not created: ' + pr.status})`);
    }
    if (p === 'ecommerce' && made.variant?.length) { // stock comes only from stock movements; InstaPay / Vodafone Cash for the order page; two sample orders
      const mk = async (entity: string, body: object) => (await agent.post(`/api/v1/tenant/p/${entity}`).set('x-csrf-token', csrf).send(body)).body.data?.id as string;
      for (const [i, qty] of [25, 12, 8, 5].entries()) if (made.variant[i]) await mk('stockMovement', { variantId: made.variant[i], type: 'in', qty, reason: 'رصيد افتتاحي' });
      await agent.patch(`/api/v1/tenant/p/shippingMethod/${made.shippingMethod[0]}`).set('x-csrf-token', csrf).send({ zones: [{ city: 'أسوان', fee: 9000 }, { city: 'الإسكندرية', fee: 6000 }] });
      const wallet = await mk('paymentMethod', { name: 'إنستا باي / فودافون كاش', type: 'wallet', active: true });
      await mk('paymentAccount', { method: 'instapay', handle: 'zohor@instapay', accountName: 'متجر الزهور' }); await mk('paymentAccount', { method: 'vodafone_cash', handle: '01012345678', accountName: 'متجر الزهور' });
      await mk('product', { name: 'كوب سيراميك', categoryId: made.category[1], basePrice: 15000, status: 'active', description: 'منتج بدون مقاسات: كميته تُكتب مع إضافته', openingStock: 30 });
      const ph = `${slug}.${process.env.ROOT_DOMAIN ?? 'localhost'}`; const buy = (body: object) => request(app).post('/api/v1/public/actions/checkout').set('Host', ph).send(body);
      const who = { customer: { name: 'نورهان أحمد', phone: '01033344455' }, address: { name: 'نورهان أحمد', phone: '01033344455', address: '12 شارع النيل', city: 'الإسكندرية' } };
      const a1 = await buy({ ...who, lines: [{ variantId: made.variant[0], qty: 2 }], shippingMethodId: made.shippingMethod[0], paymentMethodId: wallet }); // waits for her transfer + receipt
      const a2 = await buy({ ...who, lines: [{ variantId: made.variant[3], qty: 1 }], shippingMethodId: made.shippingMethod[1], paymentMethodId: made.paymentMethod[0] }); // cash on delivery
      const cod = (await agent.get('/api/v1/tenant/p/order?q=' + encodeURIComponent('نورهان') + '&pageSize=5')).body.data?.find((o: { code: string }) => o.code === a2.body.data?.orderCode);
      if (cod) await agent.patch(`/api/v1/tenant/p/order/${cod.id}`).set('x-csrf-token', csrf).send({ status: 'confirmed' });
      rows.push(`ecommerce: orders ${a1.body.data?.orderCode} (awaiting payment) and ${a2.body.data?.orderCode} (cash on delivery, confirmed); track with phone 01033344455`);
    }
    if (p === 'fleet' && made.driver?.[0]) { // the driver portal (/driver) for the first demo driver
      const x = await agent.post('/api/v1/tenant/fleet/driver-accounts').set('x-csrf-token', csrf).send({ driverId: made.driver[0], email: 'driver@demo.local', password: PASSWORD });
      rows.push(`fleet: driver portal login driver@demo.local (${x.status === 201 ? 'created' : 'not created: ' + x.status})`);
      // the job roles: the accountant reviews the settlement the owner prepared; the owner cannot review his own
      for (const [name, email, role] of [['هبة (محاسبة)', 'fleet-acc@demo.local', 'accountant'], ['طارق (مسؤول التوزيع)', 'dispatch@demo.local', 'dispatcher'], ['رامي (مشرف مركز الفرز)', 'hub@demo.local', 'hub_supervisor'], ['دينا (خدمة العملاء)', 'cs@demo.local', 'customer_service']]) {
        const r = await agent.post('/api/v1/tenant/employees').set('x-csrf-token', csrf).send({ name, email, password: PASSWORD, role }); if (r.status !== 201) console.error(`[seed:demo] login ${email} failed: ${r.status}`);
      }
      // the cashier prepares this week's settlement for the merchant: the accountant (fleet-acc) reviews it, the owner approves it, the accountant pays it
      if ((await agent.post('/api/v1/tenant/employees').set('x-csrf-token', csrf).send({ name: 'مروان (أمين الخزينة)', email: 'cashier@demo.local', password: PASSWORD, role: 'accountant' })).status === 201) {
        const cashier = request.agent(app); const c = (await cashier.post('/api/v1/auth/login').send({ email: 'cashier@demo.local', password: PASSWORD })).body.data?.csrfToken as string;
        const ms = await cashier.post('/api/v1/tenant/p/merchantSettlement').set('x-csrf-token', c).send({ customerId: made.customer[0], note: 'تسوية الأسبوع' }); if (ms.status !== 201) console.error(`[seed:demo] settlement failed: ${ms.status}`);
      }
      rows.push('fleet: staff logins fleet-acc@demo.local (accountant), cashier@demo.local (prepares settlements), dispatch@demo.local, hub@demo.local, cs@demo.local');
      // eight weeks of delivered parcels (quieter Fridays, a steady rise) so the demand forecast has a history, and this month's completed routes for the cost per kilometre
      const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
      const fx = makeHookCtx({ db, tenantId: r.body.data.tenant.id, userId: '', product: await productOf(db, r.body.data.tenant.id) }, db); let seedN = 7; const rnd = () => ((seedN = (seedN * 9301 + 49297) % 233280) / 233280);
      await withTransaction(db, async () => { for (let k = 56; k >= 1; k--) {
        const date = day(-k), wd = new Date(`${date}T00:00:00Z`).getUTCDay(); const n = Math.round((wd === 5 ? 2 : wd === 6 ? 5 : 7) * (1 + (56 - k) / 160) + rnd() * 3);
        for (let i = 0; i < n; i++) await fx.create('shipment', { senderId: made.customer[0], branchId: made.branch[2], destBranchId: made.branch[2], areaId: made.area[0], recipientName: 'عميل سابق', recipientPhone: `0111${String(k * 100 + i).padStart(7, '0')}`, recipientAddress: 'القاهرة', recipientCity: 'القاهرة',
          serviceType: 'standard', weightGrams: 1000 + Math.round(rnd() * 3000), status: 'delivered', fee: 4500, codFee: 0, attempts: 0, createdDate: date, expectedDate: day(-k + 1), deliveredDate: day(-k + 1), deliveredAt: `${day(-k + 1)}T12:00:00.000Z`, onTime: true, driverId: made.driver[i % 2], codAmount: 0 });
        if (day(-k).slice(0, 7) === day(0).slice(0, 7)) await fx.create('deliveryRoute', { date, branchId: made.branch[2], driverId: made.driver[k % 2], vehicleId: made.fleetVehicle[k % 2], stops: [], stopCount: n, km: 38 + Math.round(rnd() * 25), minutes: 240 + Math.round(rnd() * 90), cost: 0, status: 'completed' });
        // (route cost stays 0 here: the real operating cost comes from the expenses and line trips)
        if (day(-k).slice(0, 7) === day(0).slice(0, 7) && k % 3 === 0) await fx.create('fleetExpense', { vehicleId: made.fleetVehicle[0], driverId: made.driver[0], type: 'fuel', amount: 60000 + Math.round(rnd() * 20000), date, note: 'وقود الفان' });
      } });
    }
    rows.push(`${p}: created ${slug} (${ok ? `${ok} sample records` : 'its demo data is the scenario listed above'}${bad ? `, ${bad} failed` : ''})`);
  }
  // --bulk=12000 : adds that many patients to demo-medical straight into the tables, to see long lists, "10,000+" and fast search on your own machine
  const bulk = Number(process.argv.find((x) => x.startsWith('--bulk='))?.split('=')[1] ?? 0);
  if (bulk > 0) {
    const t = (await getOne(db.select({ id: tenants.id }).from(tenants).where(eq(tenants.slug, 'demo-medical'))))?.id;
    if (!t) rows.push('bulk: demo-medical not found'); else {
      for (const pl of await db.select({ id: plans.id, limits: plans.limits }).from(plans)) await db.update(plans).set({ limits: { ...pl.limits, maxRecords: 5000000 } }).where(eq(plans.id, pl.id)); // local demo database only
      const first = ['محمد', 'أحمد', 'علي', 'عمر', 'خالد', 'منى', 'سارة', 'نور'], last = ['سالم', 'حسين', 'منصور', 'جابر', 'نصار', 'فؤاد', 'رمضان', 'عثمان'];
      await withTransaction(db, async () => { for (let s0 = 0; s0 < bulk; s0 += 500) {
        const rs: (typeof records.$inferInsert)[] = []; const ss: (typeof searchIndex.$inferInsert)[] = [];
        for (let i = s0; i < Math.min(bulk, s0 + 500); i++) { const id = randomUUID(); const name = `${first[i % 8]} ${last[(i >> 3) % 8]} ${i + 1}`; const code = `PT-B${i + 1}`; const at = new Date(Date.UTC(2025, 0, 1) + i * 60000).toISOString();
          rs.push({ id, tenantId: t, entityType: 'patient', code, data: { name, phone: `0102${String(1000000 + i)}`, gender: i % 2 ? 'male' : 'female', birthDate: '1990-05-01' }, createdAt: at, updatedAt: at });
          ss.push({ tenantId: t, entityType: 'patient', entityId: id, title: name, subtitle: code, keywords: `${name} ${code}`.toLowerCase(), permissionKey: 'patients.read' }); }
        await db.insert(records).values(rs); await db.insert(searchIndex).values(ss); } });
      rows.push(`bulk: ${bulk} patients added to demo-medical`);
    }
  }
  console.log(rows.join('\n')); console.log(`\nLocal logins: demo-<product>@demo.local / ${process.env.DEMO_PASSWORD ? '(your DEMO_PASSWORD)' : PASSWORD}`);
}
main().catch((e) => { console.error('[seed:demo] failed:', (e as Error).message); process.exit(1); });

/** Demo photos without downloading anything: small PNGs drawn here (sky, ground and a building at a stage of work). */
type Scene = 'before' | 'after' | 'frame' | 'walls' | 'facade' | 'xray';
function scenePng(kind: Scene, w = 480, h = 320): Buffer {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  const px = (x: number, y: number): [number, number, number] => {
    if (kind === 'xray') { // a periapical-style film: a pale molar crown with two roots on a dark background, a darker spot of decay
      const cx = w / 2, inCrown = ((x - cx) / (w * 0.2)) ** 2 + ((y - h * 0.32) / (h * 0.2)) ** 2 < 1, inRoot = y > h * 0.35 && y < h * 0.9 && (Math.abs(x - (cx - w * 0.09)) < w * 0.045 * (1 - (y - h * 0.35) / (h * 0.7)) + 4 || Math.abs(x - (cx + w * 0.09)) < w * 0.045 * (1 - (y - h * 0.35) / (h * 0.7)) + 4);
      const decay = ((x - cx - w * 0.06) / (w * 0.05)) ** 2 + ((y - h * 0.2) / (h * 0.06)) ** 2 < 1; const v = decay ? 70 : inCrown ? 225 : inRoot ? 185 : 28 + ((x * 7 + y * 3) % 11);
      return [v, v, v];
    }
    const sky: [number, number, number] = [150 + Math.round((y / h) * 70), 195 + Math.round((y / h) * 40), 240];
    if (y > h * 0.78) return kind === 'before' ? [176, 150, 112] : [120, 150, 90];                         // ground: sand before, garden after
    const bx0 = w * 0.25, bx1 = w * 0.75, top = { before: h, frame: h * 0.3, walls: h * 0.3, facade: h * 0.22, after: h * 0.22 }[kind];
    if (x < bx0 || x > bx1 || y < top) return kind === 'before' && y > h * 0.7 && (x + y) % 23 < 3 ? [140, 120, 90] : sky;
    const fy = (y - top) % 34, fx = (x - bx0) % 48;
    if (kind === 'frame') return fy < 6 || fx < 7 ? [150, 150, 150] : sky;                                   // concrete frame: slabs and columns only
    if (kind === 'walls') return fy < 6 || fx < 7 ? [150, 150, 150] : [181, 101, 69];                        // red-brick infill
    const win = fx > 14 && fx < 36 && fy > 10 && fy < 26;
    return win ? (kind === 'after' ? [70, 110, 150] : [60, 60, 70]) : kind === 'after' ? [232, 214, 180] : [205, 200, 190];
  };
  for (let y = 0; y < h; y++) { raw[y * (w * 3 + 1)] = 0; for (let x = 0; x < w; x++) { const [r, g, b] = px(x, y); const o = y * (w * 3 + 1) + 1 + x * 3; raw[o] = r; raw[o + 1] = g; raw[o + 2] = b; } }
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b: Buffer) => { let c = 0xffffffff; for (const v of b) c = crcTable[(c ^ v) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, d: Buffer) => { const len = Buffer.alloc(4); len.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(type), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
