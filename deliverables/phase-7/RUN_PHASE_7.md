# تشغيل المرحلة 7 (Business) على Windows

المتطلبات: Node.js 20+. PowerShell داخل مجلد المشروع بعد فك الـ zip.

```powershell
npm install
copy .env.example .env
npm run seed:demo        # يعمل demo-business فيه مشروع ومهام (بيانات تجريبية محلية فقط)
npm run dev:api          # http://localhost:4000   (نافذة 1)
npm run dev:web          # http://localhost:3000   (نافذة 2)
```
الدخول (مدير): `demo-business@demo.local` / `Demo-Pass-2026!`
الدخول (موظف عادي): `emp@demo.local` / `Demo-Pass-2026!`

لا migration جديد ولا حذف بيانات. لو كنت شغّلت `seed:demo` قبل كده، `demo-business` موجودة وهتتخطى؛ احذف ملف قاعدة البيانات المحلية أو سجّل شركة Business جديدة لتشوف بيانات المشروع.

```powershell
npm run check     # المتوقع: 80 ملف اختبار و791 اختبارًا ناجحًا
```
