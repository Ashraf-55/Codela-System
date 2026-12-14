# تشغيل المرحلة 4 (Restaurant) على Windows

المتطلبات: Node.js 20 أو أحدث. PowerShell داخل مجلد المشروع بعد فك الـ zip.

```powershell
npm install
copy .env.example .env
npm run seed:demo        # يعمل شركة demo-restaurant (بيانات تجريبية محلية فقط)
npm run dev:api          # http://localhost:4000   (نافذة 1)
npm run dev:web          # http://localhost:3000   (نافذة 2)
```
الدخول: `demo-restaurant@demo.local` / `Demo-Pass-2026!`

لا migration جديد.

```powershell
npm run check     # المتوقع: 73 ملف اختبار و698 اختبارًا ناجحًا (كان 72 و680 بعد المرحلة 3)
```
phase-4
