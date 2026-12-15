# تشغيل المرحلة 7 (Business) على Windows

المتطلبات: Node.js 20+. PowerShell داخل مجلد المشروع بعد فك الـ zip.

```powershell
npm install
copy .env.example .env
npm run seed:demo        # بيانات تجريبية للعشر أنظمة ومواقعها منشورة (محلي فقط؛ يرفض مع NODE_ENV=production)
npm run dev:api          # http://localhost:4000   (نافذة 1)
npm run dev:web          # http://localhost:3000   (نافذة 2)
```
الدخول (مدير): `demo-business@demo.local` / `Demo-Pass-2026!`
الدخول (موظف عادي): `emp@demo.local` / `Demo-Pass-2026!`
الدخول (مديرة قسم — ترى إجازات وحضور قسمها فقط): `mona@demo.local` / `Demo-Pass-2026!`
الدخول (محاسب — الفواتير والمدفوعات والمصروفات فقط): `acc@demo.local` / `Demo-Pass-2026!`
الدخول (مصممة — ترى المحتوى المسند لها فقط): `sara@demo.local` / `Demo-Pass-2026!`
موقع الشركة: http://demo-business.localhost:3000 — بوابة العميل: http://demo-business.localhost:3000/portal بـ `client@demo.local` / `Demo-Pass-2026!`
أي نظام تاني: `demo-<النظام>@demo.local` (مثلًا `demo-restaurant@demo.local`) وموقعه `http://demo-<النظام>.localhost:3000`

لا migration جديد ولا حذف بيانات. لو كنت شغّلت `seed:demo` قبل كده الشركات الموجودة هتتخطى؛ احذف مجلد `data` المحلي (بيانات تجريبية بس) وشغّله تاني عشان تشوف بيانات الخطوة 6 (أقسام، إجازات، مسير رواتب، تقييم، صفقات، وتقرير الأداء).

```powershell
npm run check     # المتوقع: 83 ملف اختبار و824 اختبارًا ناجحًا
npm run loadtest  # اختياري (~4 دقايق): 100 ألف سجل و200 مستخدم
```

## اختياري: سيناريوهات المتصفح (موظف، مدير قسم، محاسب)
على قاعدة بيانات جديدة (`npm run seed:demo`) والـAPI والويب شغالين:
```
npm i -D playwright
npx playwright install chromium
node scripts/scenarios.cjs
```
المتوقع: التلات سيناريوهات `"ok": true`، وصورة لكل خطوة في `scenario-shots\`.
