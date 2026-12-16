# CODELA 2.0 — تقييم المعمارية (Architecture Assessment)

التصنيف بنفس مفتاح `CURRENT_STATE_AUDIT.md`. **الحكم العام:** المعمارية الحالية **Modular Monolith سليم في أساسه**. المطلوب تحديد حدود الوحدات بوضوح، مش تغيير المعمارية.

## 1) اللي موجود فعلًا

```
apps/web (Next.js 16)  ──HTTP /api/v1──▶  apps/api (Express, عملية واحدة)
                                            ├─ المنصة: auth، وroles، وbilling، وsite، وportal، وuploads، وnotify، وoutbox
                                            ├─ إطار المنتجات: products/framework.ts + store.ts + routes.ts
                                            │     └─ defs/*.ts  (10 منتجات = تعريفات كيانات + hooks + مؤشرات)
                                            └─ routes خاصة لكل منتج: *-routes.ts، وmedical.ts، وfleet-driver.ts …
                                          packages/db (Drizzle + better-sqlite3): الجداول، والـmigrations، و scoped()
                                          packages/shared: الصلاحيات، والفلوس، والمراقبة
```

## 2) الوحدات المطلوبة في التوجيه، مقابل الموجود

| الوحدة | الموجود | الملفات | الحالة | المطلوب |
|---|---|---|---|---|
| Platform Core | `app.ts` بيركّب كل الـrouters، و`env.ts`، و`errors.ts` | `apps/api/src/app.ts` (472 سطر) | ✅ | يفضل زي ما هو |
| Identity & Access | جلسات، وCSRF، وTOTP، وRBAC، وأدوار مخصصة | `auth.ts`، و`login-gate.ts`، و`totp.ts`، و`roles.ts` | ✅ (الـMFA اختياري) | فرض الـMFA على فريق المنصة، ومهلة خمول للجلسة |
| Tenancy | `tenantId` من الجلسة، و`scoped()`، والاستعلامات المركزية في `store.ts` | `packages/db/src/scoped.ts`، و`products/store.ts` | ✅ | — |
| Subscription & Billing | خطط وإضافات واشتراكات وفواتير، وPaymob | `billing.ts`، و`entitlements.ts`، و`addon-lifecycle.ts` | ✅ | — |
| Shared Business Services | جهات الاتصال (parties)، والعناوين، والدفتر المحاسبي، والولاء، والدفع | `parties.ts`، و`products/customer-payments.ts`، و`defs/automotive-books.ts`، و`defs/loyalty.ts` | 🏗️ | الخدمات المشتركة متخزنة في ملفات **باسم منتج** (F9). تتنقل لمجلد `products/shared/` بالاسم الصح، **من غير تغيير في السلوك** |
| Product Domains | 35 ملف تعريفات | `products/defs/` | ✅ | — |
| AI Platform / Agents | — | — | ⬜ | المرحلة 2 |
| Integration Platform | Paymob، ومزوّدين إشعارات، وETA، وwebhooks للتوصيل | `providers/`، و`eta-routes.ts`، و`delivery-webhooks.ts` | 🟠 | مفيش واجهة موحدة للتكاملات، ولا API keys للشركات، ولا webhooks طالعة |
| Automation Engine | تنبيهات وقواعد ثابتة بالكود (تصعيد، وتذكير، ورسائل حالة) | `business-alerts.ts`، و`reminders.ts`، و`products/status-notify.ts` | 🟠 | مفيش قواعد يكتبها المستخدم |
| Business Intelligence | مؤشرات لكل منتج بتخزين مؤقت (rollups)، وتقارير، وتصدير Excel | `products/store.ts` (kpi)، و`business-insights.ts`، و`xlsx.ts` | 🟠 | مفيش لوحات يبنيها المستخدم |
| Customization Studio | محرك المواقع، وإعدادات لكل منتج، وأدوار مخصصة | `site.ts`، و`products/framework.ts` (settings) | 🟠 | مفيش حقول مخصصة يضيفها المستخدم |
| Notifications | داخل التطبيق + outbox | `notify.ts`، و`outbox.ts` | ✅ | تحديد حد للاستعلام (F3) |
| Files & Documents | فحص محتوى، وروابط موقّعة | `uploads.ts`، و`file-validation.ts` | ✅ | — |
| Background Jobs | `setInterval` في نفس العملية | `outbox.ts`، و`addon-lifecycle.ts`، و`realestate.ts` | 🏗️ | قفل يضمن إن مهمة واحدة بس تشتغل، وسجل تشغيل لكل مهمة |
| Audit & Observability | `audit_logs`، وSentry اختياري، و`/health` | `monitoring.ts` | 🟠 | سجلات منظمة (JSON) بـrequest-id، وقياس زمن كل route |

## 3) اتجاه الاعتماد بين الوحدات (اتفحص بالكود)

| القاعدة | الواقع | الحالة |
|---|---|---|
| الويب بيكلم الـAPI عن طريق HTTP بس | ✅ مفيش import من `apps/api` في الويب | ✅ |
| تعريفات المنتجات بتستخدم الإطار والخدمات المشتركة (notify وoutbox) | ✅ الاتجاه صح | ✅ |
| منتج ما يستوردش من منتج تاني | ❌ في 10 حالات: `business` و`restaurant` بيستوردوا `automotive-books`، و`booking-more` بيستورد `estate-math`، و`restaurant` بيستورد `loyalty`، و`automotive` بيستورد `eta`. كلها **خدمات مشتركة متسمية غلط**، مش تكرار | 🏗️ (F9) |
| الوصول المباشر لقاعدة البيانات من التعريفات | 32 استخدام لـ`ctx.db` في `defs/` (تجميعات SQL) | 🟠 مقبول للأداء، لكن مكانه المفروض `store.ts` |
| `json_extract` الخام في `products/store.ts` بس (قاعدة متفق عليها) | ❌ موجود كمان في `reminders.ts` و`platform-admin.ts` | 🏗️ |

**الحل المقترح:**
- اختبار معماري (architecture test) في Vitest بيفشل لو ملف منتج استورد من منتج تاني، أو لو `json_extract` ظهر برّه `store.ts`.
- ده بيمنع رجوع المشكلة، من غير أي مكتبة جديدة.

## 4) قاعدة البيانات

| البند | الواقع |
|---|---|
| **التصميم** | جدول `records` واحد بعمود JSON لكل كيانات المنتجات (328 كيان)، مع indexes تعبيرية بتتعمل لوحدها للحقول القابلة للفلترة (`perf.ts`)، وFTS5 للبحث، وجدول `rollups` بيتمسح بـtriggers |
| **الأداء المقاس** | 100 ألف سجل لشركة واحدة، و200 مستخدم في نفس الوقت: أبطأ قراءة p95 حوالي 12ms، والإضافة 181ms |
| **الحدود** | عملية كتابة واحدة في نفس اللحظة (SQLite)، ونسخة API واحدة بس |
| **السلامة** | الفلوس والمخزون جوه transactions. `foreign_keys=ON` للجداول العادية. سجلات JSON ما عليهاش foreign keys، والإطار هو اللي بيتحقق من الروابط |
| **الإطار متزامن (synchronous) بالكامل** | `HookCtx.get/find/create` كلها متزامنة فوق better-sqlite3. **ده أهم عائق قدام PostgreSQL**: الانتقال محتاج تحويل كل الـhooks (حوالي 256 استدعاء `find` غير `get` و`create`) لـasync |

**قرار PostgreSQL:** في `TECHNICAL_DECISIONS.md` (TD-2). **الملخص:** نفضل على SQLite دلوقتي، ونحضّر طبقة وصول للبيانات، ونحدد شروط واضحة للانتقال.

## 5) الويب

| البند | الواقع | الحالة |
|---|---|---|
| **الشاشات** | شاشة عامة لكل كيان (`app/e/[entity]`) + حوالي 50 شاشة مخصصة | ✅ |
| **القائمة الجانبية** | بتتبني من الصلاحيات والمجموعات (`groups.ts`). فيها من 29 لـ67 رابط للمالك. واتلقى اسم متكرر في المطاعم (F2) | 🏗️ قابلية استخدام |
| **الأداء** | Lighthouse أداء من 90 لـ97، وفتح الصفحة 0.7 ثانية في المتوسط | ✅ |
| **إمكانية الوصول** | Lighthouse 100، وaxe في e2e | ✅ |

## 6) المخاطر المعمارية بالترتيب

1. **مهام خلفية في نفس العملية من غير قفل:** آمنة دلوقتي لأن فيه نسخة واحدة، وتبقى خطر لو حد شغّل نسختين.
2. **الإطار المتزامن:** بيقفل الطريق لـPostgreSQL من غير مشروع تحويل.
3. **سجلات غير منظمة:** صعب نتتبع مشكلة في الإنتاج.
4. **مفيش CI:** أي تعديل ممكن يكسر حاجة والاختبارات ما تتشغلش.
5. **حدود الوحدات مش متقفلة باختبار:** ممكن التشابك يزيد مع الوقت.
