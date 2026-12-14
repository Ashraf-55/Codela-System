# تشغيل المرحلة 3 (Booking) على Windows

المتطلبات: Node.js 20 أو أحدث. PowerShell داخل مجلد المشروع بعد فك الـ zip.

```powershell
npm install
copy .env.example .env
npm run seed:demo        # يعمل شركة demo-booking (بيانات تجريبية محلية فقط)
npm run dev:api          # http://localhost:4000   (نافذة 1)
npm run dev:web          # http://localhost:3000   (نافذة 2)
```
الدخول: `demo-booking@demo.local` / `Demo-Pass-2026!`

لا migration جديد. الأدوار الجديدة (مدير فرع، استقبال، موظف خدمة، محاسب، مدقق) تظهر تلقائيًا عند تشغيل الخادم.

```powershell
npm run check     # المتوقع: 72 ملف اختبار و680 اختبارًا ناجحًا (كان 69 و633 بعد المرحلة 2)
```
phase-3
