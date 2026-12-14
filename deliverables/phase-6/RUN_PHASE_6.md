# تشغيل المرحلة 6 (Learn) على Windows

المتطلبات: Node.js 20 أو أحدث. PowerShell داخل مجلد المشروع بعد فك الـ zip.

```powershell
npm install
copy .env.example .env
npm run seed:demo        # يعمل شركة demo-learning (بيانات تجريبية محلية فقط)
npm run dev:api          # http://localhost:4000   (نافذة 1)
npm run dev:web          # http://localhost:3000   (نافذة 2)
```
الدخول: `demo-learning@demo.local` / `Demo-Pass-2026!`

لا migration جديد.

```powershell
npm run check     # المتوقع: 76 ملف اختبار و742 اختبارًا ناجحًا (كان 75 و728 بعد المرحلة 5)
```
phase-6
