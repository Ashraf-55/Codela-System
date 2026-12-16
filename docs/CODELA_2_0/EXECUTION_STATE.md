# حالة التنفيذ — المرحلة 1 (Codela Core & Infrastructure)

**الفرع:** `phase-12-core`، متفرع من `codela-2-0-discovery`. `main` ما اتلمسش.
**الموافقة:** P0-1 لحد P0-9، ثم التوقف لموافقة قبل P1.

| البند | الحالة | الملفات | الاختبار (اتشغّل فعلًا) |
|---|---|---|---|
| P0-1 قفل وردية المطعم | ✅ | `apps/api/src/products/store.ts` (`cashOrdersTotalSince`)، `apps/api/src/products/defs/restaurant.ts` | `restaurant.test.ts` › «P0-1»: **قبل الإصلاح فشل بـ500 RESULT_TOO_LARGE**، وبعده نجح. الملف كله 23 من 23. قياس: 25 ألف طلب في 0.02ms، بـindex `pf_order_paidAt` |
| P0-2 «شاشة المطبخ» المكررة | ✅ | `apps/web/src/lib/boards.ts` (لوحة المطعم بقى اسمها «مسار الطلبات» زي المتجر)، `apps/web/src/app/app/page.tsx` (اختصار «شاشة المطبخ» بيروح لـ`/app/kitchen`). جديد: `e2e/tests/helpers.ts` (نسخة واحدة من أدوات الاختبار)، `e2e/tests/navigation.spec.ts` | `navigation.spec.ts`: **قبل الإصلاح 9 نجحوا وrestaurant فشل** («شاشة المطبخ → /app/board»)، وبعده 10 من 10. وفي المتصفح بحساب المطعم التجريبي: القائمة «شاشة المطبخ \| مسار الطلبات»، والاختصار بيفتح شاشة المطبخ، ومفيش أخطاء |
| P0-3 الجولة التعريفية | ✅ | `apps/web/src/components/app/AppShell.tsx` (الجولة جوه `<main>` فوق المحتوى)، `apps/web/src/components/app/Tour.tsx` (بتأشر على أول عنصر ظاهر: زرار القائمة على الموبايل)، `apps/web/src/app/design-v2.css` (`.tour` في سياق الصفحة، و`.tour-target` إطار بس). جديد: `e2e/tests/tour.spec.ts` | **قبل الإصلاح:** فشل على 1440 و390، لأن حقول الإعدادات ونموذج عرض السعر كانت تحت الصندوق. **واتلقت مشكلة أقدم:** على الموبايل `.tour-target` كان بيحوّل درج القائمة لـ`position: relative`، فأول شاشة لأي مستخدم جديد كانت **فاضية** (الاختبار فشل: «a new user sees the tour on the first screen»). **بعد الإصلاح:** `tour.spec` + `quotations.spec` (اللي كان واقع، ونجح من غير ما يتعدّل) + `responsive.spec` = 17 من 17. وصور 1440 و390 اتراجعت بالعين |
| P0-4 إعادة إرسال الرسائل | ✅ | apps/api/src/outbox.ts، packages/db/src/schema.ts، migration 0029_outbox_status (index إضافي فقط)، apps/api/test/outbox-worker.test.ts | قبل الإصلاح: الاختبار فشل (250 رسالة في دورة واحدة بدل 200، وخطة الاستعلام SCAN). بعده: 3/3، والـ Vitest كله 900/900. سلوك الانتظار بين المحاولات (2^n دقيقة) ما اتغيرش، والرسائل اللي خلصت محاولاتها ما بتتقريش تاني |
| P0-5 فتح دفاتر Business وشرائح الصالونات | ✅ | apps/api/src/products/store.ts (hasRecord، openInvoiceExists، simpleLedgerTotals، segmentMembers)، defs/business-books.ts، defs/booking-more.ts، apps/api/src/outbox.ts (enqueueMany)، اختبارات في business-phase7b.test.ts وbooking-gaps.test.ts | قبل الإصلاح: الاختباران فشلا بـ 500 RESULT_TOO_LARGE (أكتر من 20,050 قيد/عميل). بعده: فتح الدفاتر بالأرقام الصح، المعاينة 4 شرائح في ~136ms، إرسال حملة لـ 10,025 عميل أقل من 3 ثواني (كان 9.6 ثانية بسبب قراءة الباقة لكل رسالة). Vitest 902/902. ملحوظة: customerVisitStats في store.ts بقت مش مستخدمة؛ سبتها ومش هشيلها من غير موافقة |
| P0-6 اختبارات Playwright | ⏳ | | |
| P0-7 نقل فحوصات المتصفح للريبو | ⏳ | | |
| P0-8 `npm run verify` + CI | ⏳ | | |
| P0-9 الاختبار المعماري | ⏳ | | |

## الخطوة الجاية بالظبط
P0-6.
