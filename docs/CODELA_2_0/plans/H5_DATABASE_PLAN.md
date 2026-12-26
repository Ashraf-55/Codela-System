# خطة H-5: من سيرفر وقاعدة واحدة لتوافر أعلى (استراتيجية PostgreSQL)

**الحالة:** خطة بس. ما اتعملش أي تنفيذ، ومستنية موافقتك. **SQLite مش هيتغير في المرحلة دي.** المطلوب استراتيجية مكتوبة ومتجربة على نسخة.

## الوضع الحالي
- SQLite (WAL) على سيرفر واحد، ونسخة API واحدة بس (`docker-compose.yml:3`: «do not scale api»).
- مفيش replication، ولا failover، ولا استرجاع لنقطة زمنية معينة (PITR).
- **اللي بيساعد في النقل:**
  - كل بيانات المنتجات في جدول `records` واحد، والقراءة بـ `json_extract` محصورة في `store.ts` و`perf.ts` (قاعدة P0-9، وفيه اختبار بيحرسها).
  - drizzle بيدعم PostgreSQL.
- **اللي بيصعّب النقل:**
  - `json_extract` وتعبيرات SQLite في `store.ts`.
  - الـ partial expression indexes (H-3).
  - `better-sqlite3` متزامن: الكود كله بيفترض استدعاءات sync، وPostgreSQL async.

## الحل المقترح (على مراحل، وكل مرحلة بموافقة لوحدها)
1. **حلول مؤقتة وأنت لسه على SQLite (أصغر وأسرع):**
   - **Litestream:** نسخ مستمر لملف القاعدة لمخزن خارجي (S3). ده بيدي استرجاع لنقطة زمنية بفرق ثواني، من غير ما الكود يتغير.
   - سيرفر احتياطي بيترجع عليه من Litestream وقت الحاجة. الوقت المتوقع للرجوع (RTO) دقايق، والبيانات اللي ممكن تضيع (RPO) ثواني.
2. **طبقة وصول للبيانات async:** كل الاستعلامات اللي برة `store.ts` بتتنقل لدوال فيه، والدوال بتبقى async. ده أكبر جزء من الشغل، وبيتعمل منتج منتج والاختبارات بتغطيه.
3. **ترجمة `store.ts` لـ PostgreSQL:**
   - `json_extract` تبقى `data->>'field'` (JSONB).
   - الـ indexes تبقى expression indexes على JSONB، بالقايمة اللي طلعت من H-3.
4. **أداة نقل:** سكريبت بينقل كل جدول من SQLite لـ PostgreSQL، ويطابق عدد السجلات لكل جدول ولكل شركة، وhash لمحتوى كل شركة.
5. **تشغيل الاختبارات كلها على الاتنين:** Vitest بيشتغل على SQLite وعلى PostgreSQL (container في CI).
6. **التحويل الفعلي:** وقت صيانة قصير، ونقل، ومطابقة، وتحويل. والرجوع لـ SQLite بيفضل ممكن طول فترة مراقبة محددة.

## الملفات (للمراحل 2–5)
`packages/db` (schema لـ PostgreSQL، وclient)، و`apps/api/src/products/store.ts`، وأي ملف بيستعلم مباشرة، و`apps/api/src/perf.ts`، و`scripts/migrate-to-pg.ts` (جديد)، وCI workflow، و`docker-compose.yml`، و`docs/PRODUCTION.md`.

## المخاطر
| المخاطرة | الاحتمال | الحماية |
|---|---|---|
| فرق في السلوك بين SQLite وPostgreSQL (الترتيب، والمقارنة، والأنواع، والتواريخ) | **عالي** | الاختبارات كلها بتشتغل على الاتنين قبل أي تحويل |
| التحويل من sync لـ async بيدخّل race conditions في المخزون والحجوزات | متوسط | اختبارات التسابق الموجودة (مخزون وحجز) بتتعاد على PostgreSQL، وtransactions صريحة |
| بيانات تضيع وقت النقل | ضعيف | مطابقة الأعداد والـ hash لكل شركة، والقاعدة القديمة بتفضل للقراءة بس لحد ما يتأكد |
| الأداء بيقل بسبب الشبكة | متوسط | loadtest قبل وبعد، وconnection pooling |
| الحجم والمدة أكبر من المتوقع | **عالي** | المرحلة 1 (Litestream) لوحدها بتحل أغلب خطر ضياع البيانات، والباقي على مراحل |

## معايير القبول
- **المرحلة 1:** تجربة استرجاع من Litestream لنقطة زمنية معينة على سيرفر نضيف، والأعداد بتطابق، وRPO أقل من دقيقة متقاس.
- **المراحل 2–5:**
  1. Vitest كله والـ e2e بينجحوا على PostgreSQL.
  2. نقل تجريبي لنسخة من قاعدة demo: نفس عدد السجلات لكل جدول ولكل شركة، ونفس الـ hash.
  3. `loadtest` 9/9، ومتوسط الزمن مش أسوأ من 20%.
  4. خطة رجوع لـ SQLite اتجربت.

## الاختبارات المطلوبة
تشغيل Vitest على قاعدتين في CI، واختبارات التسابق، وسكريبت المطابقة، و`loadtest`، وتجربة استرجاع Litestream.

## الرجوع
- **المرحلة 1:** إيقاف Litestream ما بيغيّرش حاجة في التطبيق.
- **المراحل 2–5:** SQLite بيفضل شغال ومدعوم لحد ما التحويل يتقفل وفترة المراقبة تعدّي.

## محتاج منك
- قرار: المرحلة 1 (Litestream) لوحدها دلوقتي، ولا الاستراتيجية كلها.
- مخزن خارجي (ممكن نفس مخزن M-2).
- لما نوصل للتحويل: مكان PostgreSQL (خدمة مُدارة ولا سيرفر).

## Stage 2 design (طبقة البيانات async — منفّذة على فرع `c20/t1-db`)
**الهدف:** كل وصول للقاعدة في `apps/api` بقى `await`، وهو لسه شغال على better-sqlite3 بنفس السلوك بالظبط، علشان PostgreSQL (اليوم 3) يتحط ورا نفس الكود.

- **الاستعلامات:** query builders بتاعة drizzle نفسها awaitable. القوائم بقت `await db.select()…`، والكتابة اللي نتيجتها مش مستخدمة بقت `await db.insert()…`.
- **المساعدات (`packages/db/src/query.ts`، مصدر واحد):** `getOne(q)` بدل `.get()`، و`runQuery(q)` بدل `.run().changes` (بترجع `{ changes }` بس)، و`rawGet/rawAll/rawRun(db, sql)` بدل `db.get/all/run(sql)`، و`jsonKey(column, key)` لقراءة مفتاح من عمود JSON برة جدول `records`. دي الحاجات الوحيدة اللي عارفة إن الـ driver متزامن، وفي اليوم 3 جسمها بس اللي بيتغير.
- **Transactions:** `withTransaction(db, async (tx) => …)`. على SQLite: `BEGIN IMMEDIATE … COMMIT` على الاتصال الواحد. الـ transactions اللي على المستوى الأعلى بتستنى دورها (طابور لكل اتصال)، فطلبين ما يتداخلوش جوه transaction واحدة. ولو transaction جوه transaction في نفس سلسلة الاستدعاء (`AsyncLocalStorage`) بتبقى `SAVEPOINT` زي الأول. وأي خطأ بيعمل rollback وبيترمي تاني. **القاعدة:** جسم الـ transaction ما يستناش حاجة غير القاعدة (شبكة أو timer)، وفيه فحص بيمسك ده (بيرمي error في الاختبارات، وبيسجّل تحذير في الإنتاج). على PostgreSQL بتبقى `db.transaction(async (tx) => …)` حقيقية، وجسمها لازم يستخدم `tx`.
- **الترتيب:** `items.map(async …)` كانت هتشغّل كل الـ callbacks مع بعض. علشان كده `mapSeq/filterSeq/someSeq/findSeq/reduceSeq/forEachSeq/flatMapSeq` (`apps/api/src/async-seq.ts`) بتشغّلهم واحد ورا التاني بنفس الترتيب القديم.
- **Express 4:** `apps/api/src/async-routes.ts` بيخلّي الـ promise المرفوض من handler يوصل لـ `next(err)`، يعني نفس معالج الأخطاء (ده سلوك Express 5).
- **الـ hooks:** `HookCtx` (`get/find/create/createFull/byCode/patch/remove`) بقى بيرجّع Promise، والـ hooks (`beforeSave/afterSave/beforeDelete`، والـ public actions) ممكن تكون async، والـ store دايمًا بيعمل لها `await`.
- **تشغيل التطبيق:** `createApp` لسه متزامنة. شغل البداية (`syncRolePermissions`) بقى promise في `app.locals.ready`، وكل طلب بيستناه، و`server.ts` مش بيبدأ يستقبل طلبات غير لما ينجح.
- **SQL الخاص بـ SQLite:**
  - `json_extract` على `records` في `store.ts` بس.
  - `jsonKey` لباقي أعمدة JSON.
  - FTS5 في `search.ts`.
  - الـ indexes و`PRAGMA` في `perf.ts` و`server.ts`.
  - القراءات التقيلة في worker في `heavy.ts`.
  - النسخ في `backup.ts`.
  - البذرة في `packages/db/src/seed.ts` (لسه متزامنة: بتشتغل مرة واحدة وقت التشغيل).
- **قاعدة معمارية:** `architecture.test.ts` بيفشل لو ظهر `.get()/.all()/.run()` أو `.transaction(` أو `db.get(sql…)` أو `$client` برة ملفات طبقة البيانات المذكورة.
- **إثبات تطابق السلوك:** `apps/api/test/equivalence/snapshot.ts` بيبذر بيانات demo للمنتجات العشرة، وبيسجل أكتر من 3900 إجابة API، وبيقارنها بالـ baseline اللي اتسجل على الكود قبل التحويل.
  - الإجابات دي فيها: القوائم كاملة، وأول السجلات، ولوحة المؤشرات، وكل التقارير، وشاشات كل منتج، والبحث، وتعديل مرفوض، وتعديل حقيقي، وحذف لكل كيان، وصلاحيات موظف، والوصول من غير تسجيل دخول.
  - **الفرق المسموح بيه: صفر.**

> **26 ديسمبر 2026: PostgreSQL بقى قاعدة الإنتاج.** `DATABASE_URL` لوحده بيشغّله، و`PG_EXPERIMENTAL` و`archive` اتشالوا (النسخ المشفّر بقى `npm run backup` على القاعدتين). الخطوات الحالية في `docs/PRODUCTION.md` ‏3b و5.4، واللي تحت سجل للمراحل.

## تنفيذ أداة النقل والـ schema (24 ديسمبر 2026)
- `packages/db/src/pg-migrate.ts`: الـ schema بتتولد من قاعدة SQLite نفسها (من غير schema تانية)، والنقل في transaction واحدة، والمطابقة بعدد السجلات وhash لكل جدول ولكل شركة.
- التشغيل: `PG_URL=... npm run db:to-pg -- data/codela.db` (والمطابقة بس: `--verify-only`). وقّف الـ API أو اشتغل على نسخة backup.
- متجرب على PGlite (محرك PostgreSQL): بيانات demo للمنتجات العشرة، 54 جدول و4621 سجل متطابقين، ومتطابقين بعد backup واسترجاع، وملف SQLite ما اتغيرش.
- **لسه:** التطبيق ما بيشتغلش على PostgreSQL. فاضل: driver، وترجمة استعلامات SQLite (`json_extract`, `rowid`)، والبحث (FTS5)، وtriggers الـ rollups، و`heavy.ts` و`backup.ts`، وتشغيل كل الاختبارات على PostgreSQL، وتجربة على سيرفر PostgreSQL حقيقي.
- SQLite يفضل المسار المعتمد. ما يتحولش الإنتاج قبل ما البنود دي تخلص.

## المرحلة 2: تشغيل التطبيق على PostgreSQL (تجريبي، لسه مش للإنتاج)
- `packages/db/src/pg-db.ts` و`pg-dialect.ts`: نفس استعلامات drizzle، ومترجم لفروق SQLite.
- القياس على PostgreSQL 16: `TEST_PG_URL=postgres://... npx vitest run --testTimeout=20000 --shard=1/12`. النتيجة: 1159 ناجح، 17 فاشل، 8 متخطّين. (SQLite: كل الاختبارات ناجحة.)
- الفاشل: `backup` (7، النسخ الاحتياطي للتطبيق مش موجود على PostgreSQL)، `performance` (5)، `upgrade` (2)، `schema-integrity`، `pg-migrate`، `tenant-scope` (خاصة بمحرك SQLite أو بالـ harness)، و`entity-defs` (اتحدّث مرجعه بعد القياس).
- تشغيل السيرفر: `DATABASE_URL` + `PG_EXPERIMENTAL=1` بعد `db:to-pg`. متجرب بـ demo للمنتجات العشرة: دخول، وقراءة، وبحث، وإنشاء سجل.
- **لسه قبل الإنتاج:** ترقيات الـ schema على PostgreSQL، وبذرة الباقات الجديدة، ونسخ احتياطي (استخدم `pg_dump`)، ومراجعة قراءة قيم JSON بـ raw SQL، واختبار حمل، وتشغيل PostgreSQL في CI.

## النسخ الاحتياطي والرجوع والترقية (PostgreSQL)
- `PG_URL=... npm run db:pg -- backup <file.db>`: ملف SQLite متحقق من مطابقته (ده كمان طريق الرجوع لـ SQLite). **مش مشفّر**: شفّره واحفظه بره السيرفر.
- الاسترجاع: `npm run db:to-pg -- <file.db>` على قاعدة PostgreSQL فاضية.
- الترقية بعد نشر كود جديد: وقّف الـ API، وبعدين `npm run db:pg -- upgrade <work.db>`. الـ schema القديمة بتفضل `codela_old_*` لحد ما تمسحها. السيرفر بيرفض يقوم لو الـ schema قديمة.
- متجرب على PostgreSQL 16 بمستخدم عادي: نقل → نسخة → استرجاع → ترقية → المنتجات العشرة. الترقية اتجربت كمان من قبل migration 0041 (في PGlite).
- لسه: جدولة النسخ تلقائيًا، واختبار حمل، ومدة التوقف على بيانات كبيرة (الترقية بتنقل القاعدة كلها).

## المقارنة واختبار الحمل
- مقارنة 1449 رد API (كل المنتجات، بيانات demo، مستخدم admin) بين SQLite وPostgreSQL: متطابقين بعد إضافة ترتيب ثابت لتقرير وقايمة الموظفين.
- حمل 20 ثانية، 6 شركات، حوالي 80% قراءة و20% إضافة عميل، على جهاز نواة واحدة (المولّد والسيرفر وPostgreSQL عليها)، فالأرقام للمقارنة بس:

| | مستخدمين | طلب/ث | p95 | أخطاء |
|---|---|---|---|---|
| SQLite | 5 | 233 | 36ms | 0 |
| SQLite | 25 | 260 | 130ms | 0 |
| PostgreSQL | 5 | 112 | 145ms | 0 |
| PostgreSQL | 25 | 131 | 482ms | 0 |

- PostgreSQL أبطأ هنا. الأسباب المحتملة (ما اتقاستش): رحلات الشبكة، وsavepoint لكل كتابة، وقفل بيخلي الـ transactions بالدور. لازم يتقاس على سيرفر شبه الإنتاج.

## السرعة والنسخ المشفّر
- قفل الكتابة بقى لكل شركة (مع قفل عام للعمليات غير التابعة لشركة)، وفهرس `rowid` و`pg_trgm` للبحث، وحد 30 ثانية للاستعلام.
- **قياس على السيرفر (staging)، على قاعدة PostgreSQL فاضية ومؤقتة:**
  `LOAD_PG_URL=postgres://.../empty npm run loadtest -- --label=pg --records=100000 --users=200`
  ونفس الأمر من غير `LOAD_PG_URL` لـ SQLite.
- على جهاز التطوير (نواة واحدة، 5000 سجل، 20 مستخدم) PostgreSQL لسه أبطأ من SQLite تحت التزامن (p95 لقايمة المرضى حوالي 950ms مقابل 37ms). مستخدم واحد: 10–45ms.
- **نسخ مشفّر:** `npm run db:pg -- archive now` (لازم `BACKUP_AGE_RECIPIENT`)، والجدولة في `deploy/pg-backup.cron`، وتجربة الاسترجاع `scripts/pg-backup-drill.sh` (نجحت محليًا من غير S3).
- الاسترجاع الفعلي: `npm run restore -- <archive> restored.db --identity <key> --uploads <dir>` وبعدين `npm run db:to-pg -- restored.db`.
- الاختبارات على PostgreSQL: 1163 ناجح، 16 فاشل (خاصة بـ SQLite)، 10 متخطّين.
