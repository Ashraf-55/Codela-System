# فهرس الوثائق (Documentation index)

المصدر الوحيد للحقيقة (TD-7). **الحالة الحالية:** [`deliverables/STATUS_REPORT.md`](../deliverables/STATUS_REPORT.md). **الخطة وحالة التنفيذ:** `docs/CODELA_2_0/`. اختبار آلي (`apps/api/test/docs-index.test.ts`) بيفشل لو وثيقة جديدة في `docs/` مش مكتوبة هنا، أو لو فيه رابط بيودّي لملف مش موجود.

## 1. الخطة والحالة (Codela 2.0)

- [`CODELA_2_0/MASTER_ROADMAP.md`](CODELA_2_0/MASTER_ROADMAP.md) — الخطة الرئيسية: المراحل وشروط القبول
- [`CODELA_2_0/COMPLETION_PLAN.md`](CODELA_2_0/COMPLETION_PLAN.md) — خطة الإنهاء في 7 أيام: المسارات المتوازية والجدول
- [`CODELA_2_0/EXECUTION_STATE.md`](CODELA_2_0/EXECUTION_STATE.md) — حالة التنفيذ بندًا بندًا (بتتحدّث بعد كل جزء)
- [`CODELA_2_0/COMPLETION_PLAN.md`](CODELA_2_0/COMPLETION_PLAN.md) — خطة الإنهاء في 7 أيام: المسارات والجدول والموارد وما لن يكتمل
- [`CODELA_2_0/CURRENT_STATE_AUDIT.md`](CODELA_2_0/CURRENT_STATE_AUDIT.md) — فحص الوضع الحالي
- [`CODELA_2_0/ARCHITECTURE_ASSESSMENT.md`](CODELA_2_0/ARCHITECTURE_ASSESSMENT.md) — تقييم المعمارية
- [`CODELA_2_0/PRODUCTS_GAP_ANALYSIS.md`](CODELA_2_0/PRODUCTS_GAP_ANALYSIS.md) — الفجوات لكل منتج
- [`CODELA_2_0/SECURITY_AUDIT.md`](CODELA_2_0/SECURITY_AUDIT.md) — مراجعة الأمان (S1…)
- [`CODELA_2_0/TECHNICAL_DECISIONS.md`](CODELA_2_0/TECHNICAL_DECISIONS.md) — القرارات التقنية (TD-1…)
- [`CODELA_2_0/TESTING_BASELINE.md`](CODELA_2_0/TESTING_BASELINE.md) — خط الأساس للاختبارات
- [`CODELA_2_0/INDEPENDENT_AUDIT_REPORT.md`](CODELA_2_0/INDEPENDENT_AUDIT_REPORT.md) — التدقيق المستقل (17 ديسمبر 2026): النتائج بالأدلة وخطة الإصلاح بالأولوية، وسكريبتات إعادة التجربة في `CODELA_2_0/audit-probes/`
- [`CODELA_2_0/plans/COUNTRECORDS_ANALYSIS.md`](CODELA_2_0/plans/COUNTRECORDS_ANALYSIS.md) — تحليل الدالة `countRecords` (مستني قرار)
- [`CODELA_2_0/plans/H3_INDEXES_PLAN.md`](CODELA_2_0/plans/H3_INDEXES_PLAN.md) — خطة تقليل الـ indexes (H-3)
- [`CODELA_2_0/plans/M2_BACKUP_PLAN.md`](CODELA_2_0/plans/M2_BACKUP_PLAN.md) — خطة النسخ الاحتياطي الكامل والمشفّر (M-2)
- [`CODELA_2_0/plans/M3_MIGRATIONS_PLAN.md`](CODELA_2_0/plans/M3_MIGRATIONS_PLAN.md) — خطة الـ migrations الآمنة (M-3)
- [`CODELA_2_0/plans/H5_DATABASE_PLAN.md`](CODELA_2_0/plans/H5_DATABASE_PLAN.md) — خطة التوافر واستراتيجية PostgreSQL (H-5)
- [`CODELA_PLAN.md`](CODELA_PLAN.md) — خطة التطوير الأصلية (30 نوفمبر)

## 2. المعمارية والبيانات

- [`ARCHITECTURE.md`](ARCHITECTURE.md) — Architecture
- [`TENANT_ARCHITECTURE.md`](TENANT_ARCHITECTURE.md) — Tenancy model (authoritative)
- [`MULTI_TENANCY.md`](MULTI_TENANCY.md) — Tenancy, short version
- [`DATABASE.md`](DATABASE.md) — Database and migrations
- [`DATABASE_SCHEMA.md`](DATABASE_SCHEMA.md) — Schema reference
- [`DATABASE_AUDIT.md`](DATABASE_AUDIT.md) — Schema audit (checked by `packages/db/test/schema-integrity.test.ts`)
- [`API_DOCUMENTATION.md`](API_DOCUMENTATION.md) — API
- [`PORTAL.md`](PORTAL.md) — Customer portal
- [`NOTIFICATIONS.md`](NOTIFICATIONS.md) — Notifications and outbox
- [`CONNECT.md`](CONNECT.md) — Codela Connect: API keys, signed webhooks, Paymob return, messaging; what is tested against fakes vs the real services

## 3. الاشتراكات والمدفوعات

- [`SUBSCRIPTION_SYSTEM.md`](SUBSCRIPTION_SYSTEM.md) — Plans, add-ons, limits
- [`SUBSCRIPTIONS_AND_BILLING.md`](SUBSCRIPTIONS_AND_BILLING.md) — Billing flow
- [`PAYMENT_WORKFLOW.md`](PAYMENT_WORKFLOW.md) — InstaPay / Vodafone Cash manual verification
- [`PAYMENTS.md`](PAYMENTS.md) — Paymob

## 4. الأمان

- [`SECURITY.md`](SECURITY.md) — Security model
- [`security/SECURITY_AUDIT_2026-11.md`](security/SECURITY_AUDIT_2026-11.md) — Security audit, November 2026 (with `security/findings.json`)

## 5. التشغيل والنشر

- [`ENVIRONMENT_SETUP.md`](ENVIRONMENT_SETUP.md) — Environment variables
- [`DEPLOYMENT.md`](DEPLOYMENT.md) — Deployment
- [`PRODUCTION.md`](PRODUCTION.md) — Production operations, backups

## 6. الاختبارات والجودة

- [`TESTING.md`](TESTING.md) — Unit and integration tests
- [`E2E.md`](E2E.md) — Browser tests (see also `e2e/README.md` and `npm run verify`)
- [`ACCESSIBILITY_REPORT.md`](ACCESSIBILITY_REPORT.md) — Accessibility
- [`qa/KNOWN_ISSUES.md`](qa/KNOWN_ISSUES.md) — Known issues
- [`qa/EXTERNAL_INTEGRATIONS_STATUS.md`](qa/EXTERNAL_INTEGRATIONS_STATUS.md) — External integrations
- [`qa/WORKFLOW_EVIDENCE.md`](qa/WORKFLOW_EVIDENCE.md) — Workflow evidence (dated)
- [`qa/TEST_RESULTS.md`](qa/TEST_RESULTS.md) — Test results (dated)
- [`qa/FINAL_QA_REPORT.md`](qa/FINAL_QA_REPORT.md) — QA report (dated; the current one is the status report)

## 7. المنتجات وشروط القبول

- [`PRODUCTS_OVERVIEW.md`](PRODUCTS_OVERVIEW.md) — Products overview
- شروط القبول لكل منتج (Acceptance criteria). بعض المنتجات ليها ملف عام وملف للموقع وملف للوحة التحكم:
  [`auto`](ACCEPTANCE_auto.md) · [`auto_management`](ACCEPTANCE_auto_management.md) · [`auto_website`](ACCEPTANCE_auto_website.md) · [`automotive`](ACCEPTANCE_automotive.md) · [`booking`](ACCEPTANCE_booking.md) · [`booking_management`](ACCEPTANCE_booking_management.md) · [`booking_website`](ACCEPTANCE_booking_website.md) · [`build`](ACCEPTANCE_build.md) · [`build_management`](ACCEPTANCE_build_management.md) · [`build_website`](ACCEPTANCE_build_website.md) · [`business`](ACCEPTANCE_business.md) · [`business_management`](ACCEPTANCE_business_management.md) · [`business_website`](ACCEPTANCE_business_website.md) · [`ecommerce`](ACCEPTANCE_ecommerce.md) · [`ecommerce_management`](ACCEPTANCE_ecommerce_management.md) · [`ecommerce_website`](ACCEPTANCE_ecommerce_website.md) · [`estate`](ACCEPTANCE_estate.md) · [`estate_management`](ACCEPTANCE_estate_management.md) · [`estate_website`](ACCEPTANCE_estate_website.md) · [`fleet`](ACCEPTANCE_fleet.md) · [`fleet_management`](ACCEPTANCE_fleet_management.md) · [`fleet_website`](ACCEPTANCE_fleet_website.md) · [`learn`](ACCEPTANCE_learn.md) · [`learn_management`](ACCEPTANCE_learn_management.md) · [`learn_website`](ACCEPTANCE_learn_website.md) · [`learning`](ACCEPTANCE_learning.md) · [`medical`](ACCEPTANCE_medical.md) · [`medical_management`](ACCEPTANCE_medical_management.md) · [`medical_website`](ACCEPTANCE_medical_website.md) · [`realestate`](ACCEPTANCE_realestate.md) · [`restaurant`](ACCEPTANCE_restaurant.md) · [`restaurant_management`](ACCEPTANCE_restaurant_management.md) · [`restaurant_website`](ACCEPTANCE_restaurant_website.md)

## 8. السجل

- [`CHANGELOG.md`](CHANGELOG.md) — Changelog

## 9. الأرشيف (للرجوع فقط)

تقارير حالة قديمة كانت متعارضة مع بعض، اتنقلت لـ[`archive/`](archive/README.md) **من غير حذف**. ما تعتمدش عليها للحالة الحالية.
