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

## Stage 3 design (PostgreSQL — على فرع `c20/t1-pg`)
- **مصدر واحد للجداول:** `packages/db/src/schema.ts` لسه هو المكان الوحيد اللي الجداول بتتعرّف فيه.
  - `schema.pg.ts` بيتولّد منه آليًا بـ `npm run gen:pg-schema -w @codela/db` (السكربت `packages/db/scripts/gen-pg-schema.mjs`).
  - اختبار `schema-pg.test.ts` بيفشل لو الملف المتولّد قديم.
  - التحويلات: `json` ← `json` (مش `jsonb`؛ شوف القرار تحت)، و`integer boolean` ← `boolean`، و`integer` ← `bigint` (بيرجع رقم JS)، والتواريخ والـ ids فاضلين `text` بنفس القيم ونفس الترتيب.
  - الـ default الخاص بـ `created_at` بيكتب نفس نص ISO بالملّي ثانية.
- **migrations منفصلة:** `packages/db/migrations-pg` (اتعملت بـ `drizzle-kit generate --config drizzle.pg.config.ts`). أول ملف هو baseline بالـ 51 جدول، واتجرّب على PostgreSQL 16.
- **الاتصال:** `createPgDb(url)` في `client.pg.ts`.
  - بيستخدم `pg.Pool` و drizzle node-postgres.
  - `count(*)` و `numeric` بيرجعوا أرقام زي SQLite.
  - الـ db اللي بيرجع بيوجّه أي query جوه `withTransaction` لاتصال الـ transaction نفسه (AsyncLocalStorage)، فالكود اللي بيكتب `db.…` جوه transaction بيفضل جواها.
- **نفس الـ primitives:** `getOne` و `runQuery` و `raw*` و `withTransaction` و `closeDb` بيشتغلوا على الاتنين، والكود اللي بيناديهم مش بيتغير.
  - transaction في PostgreSQL = `SERIALIZABLE` مع إعادة المحاولة عند 40001/40P01. ده المقابل لكاتب واحد في نفس الوقت في SQLite.
  - إعادة المحاولة آمنة لأن جسم الـ transaction مش بيعمل غير شغل قاعدة بيانات. ده متضمون من المرحلة 2، والـ probe بيفحصه في كل اختبار على SQLite.
  - الـ transaction المتداخلة = savepoint.
- **اختيار القاعدة:** `DATABASE_URL=postgres://…` يعني PostgreSQL، وغير كده SQLite (`DATABASE_FILE`).
- **اللي اتعمل (فرع `c20/t1-pg`، كل بند اتجرّب على PostgreSQL 16 محلي):**
  1. `@codela/db` بيدّي جداول pg لما `DATABASE_URL` يكون postgres، و`createDb` فاضل متزامن (الـ pool بيستنى الإعداد قبل أول query).
  2. SQL الخاص بـ SQLite بقى في مكان واحد (`json.ts` و`query.ts`): `json_extract`، و`LIKE`/`ILIKE`، وFTS5 ← pg_trgm، و`insert or replace` ← `on conflict`، وترتيب NULL، وفهارس `perf.ts`، وفحص الـ unique (`isUniqueViolation`).
  3. Vitest كله على الاتنين: SQLite ‏1164 نجح / 0 فشل، وPostgreSQL ‏1125 نجح / 0 فشل. اللي اتخطّى على PostgreSQL هو فحوص خاصة بـ SQLite بس: نسخ الملف، والـ snapshots القديمة، وخطط الاستعلام، والـ pragmas، وملفات migrations بتاعة SQLite.
  4. التطابق للمنتجات العشرة (`apps/api/test/equivalence`): 10/10 بصفر فروق على SQLite وعلى PostgreSQL، **وترتيب المفاتيح جوه الردود بقى جزء من المقارنة**. الـ baseline اتسجّل على `4401a09` قبل التغييرات.
  5. نقل البيانات: `DATABASE_URL=postgres://… npm run db:to-pg -- <codela.db>`.
     - بينسخ كل الجداول لقاعدة PostgreSQL فاضية، في transaction واحدة.
     - بعدها بيقارن الاتنين جدول جدول ونشاط نشاط: عدد الصفوف وSHA-256 لكل الصفوف.
     - لو فيه أي فرق بيفشل. والمصدر بيتفتح للقراءة بس.
  6. النسخ الاحتياطي على PostgreSQL من نفس المسار (`backup.ts` و`restore-drill.mts`):
     - الأرشيف فيه `db.pgdump` (pg_dump من snapshot واحد مع العدّ وقائمة الملفات)، بنفس التشفير ونفس الفحوص.
     - الاسترجاع بيكتب في قاعدة **جديدة** بس، وبيمسحها تاني لو أي عدد اختلف.
     - `npm run dr:drill` بيشتغل على PostgreSQL كمان.
  7. نسخة قبل أي migration جديدة على PostgreSQL (`codela-premigrate-…pgdump`). لو النسخة فشلت، مفيش migration بتتطبّق والسيرفر بيقف.
  8. أكتر من instance على نفس القاعدة: `multi-instance.test` مع `MULTI_INSTANCE_DATABASE_URL` وCaddy نجح 3/3.
- **متبقي:** تشغيل الأداة دي على قاعدة الإنتاج الحقيقية وقت النقل. ده محتاج قاعدة PostgreSQL مُدارة، وقرار وقت نقل منك.
- **قرار المالك (اتّخذ):** أعمدة JSON على PostgreSQL نوعها `json` مش `jsonb`، فالـ JSON بيتخزن زي ما اتكتب بالظبط، وترتيب المفاتيح في ردود الـ API هو نفسه اللي في SQLite.
  - فهارس H-3 هي فهارس btree تعبيرية على `(data ->> 'key')`. مفيش GIN على الـ JSON.
  - فهرس pg_trgm GIN على `search_index.keywords` (عمود نصي للبحث) فاضل زي ما هو.
- **قراءة مفاتيح JSON في مكان واحد:** `packages/db/src/json.ts`.
  - `val` / `text` / `num` / `eq` / `oneOf` / `cmp` / `sort` / `lineRef`، ومعاهم `order` (ترتيب NULL زي SQLite)، و`likeCi` (ILIKE)، و`greater`، و`searchHits` / `keywordsMatch` (FTS5 ← ILIKE + pg_trgm)، و`noIndex`.
  - على SQLite بيكتبوا نفس الـ SQL القديم بالظبط.
  - على PostgreSQL بيستخدموا `->>` والدالتين `codela_val` / `codela_num` (`migrations-pg/0001`). الدالتين دول بيدّوا نفس القيمة اللي `json_extract` بيديها: true = 1، ونص رقمي = رقم.
  - الـ triggers بتاعة `rollups` اتنقلت هي كمان.
