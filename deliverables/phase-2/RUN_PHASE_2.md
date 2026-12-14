# تشغيل المرحلة 2 (Estate) على Windows

المتطلبات: Node.js 20 أو أحدث. PowerShell داخل مجلد المشروع بعد فك الـ zip.

```powershell
npm install
copy .env.example .env
npm run seed:demo        # يعمل شركة demo-realestate (بيانات تجريبية محلية فقط)
npm run dev:api          # http://localhost:4000   (نافذة 1)
npm run dev:web          # http://localhost:3000   (نافذة 2)
```
الدخول: `demo-realestate@demo.local` / `Demo-Pass-2026!`

لا migration جديد. الأدوار الجديدة (مدير مبيعات، مندوب، محاسب، مدير مشروع، وسيط) تظهر تلقائيًا عند تشغيل الخادم.

```powershell
npm run check     # المتوقع: 69 ملف اختبار و633 اختبارًا ناجحًا (كان 68 و619 بعد المرحلة 1)
```
phase-2
