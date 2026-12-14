# تشغيل المرحلة 5 (Auto) على Windows

المتطلبات: Node.js 20 أو أحدث. PowerShell داخل مجلد المشروع بعد فك الـ zip.

```powershell
npm install
copy .env.example .env
npm run seed:demo        # يعمل شركة demo-automotive (بيانات تجريبية محلية فقط)
npm run dev:api          # http://localhost:4000   (نافذة 1)
npm run dev:web          # http://localhost:3000   (نافذة 2)
```
الدخول: `demo-automotive@demo.local` / `Demo-Pass-2026!`

لا migration جديد.

```powershell
npm run check     # المتوقع: 75 ملف اختبار و728 اختبارًا ناجحًا (كان 73 و698 بعد المرحلة 4)
```
phase-5
