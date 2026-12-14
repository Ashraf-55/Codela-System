# تشغيل المرحلة 1 (Medical) على Windows

المتطلبات: Node.js 20 أو أحدث. PowerShell داخل مجلد المشروع بعد فك الـ zip.

```powershell
npm install
copy .env.example .env          # عدّل CSRF_SECRET لأي قيمة طويلة عشوائية
npm run seed:demo               # بيانات تجريبية محلية (عيادة demo-medical فيها مرضى وأطباء وأنواع مواعيد وقالب ملاحظات وشركة تأمين)
npm run dev:api                 # الخادم   http://localhost:4000  (نافذة 1)
npm run dev:web                 # الواجهة  http://localhost:3000  (نافذة 2)
```
الدخول: `demo-medical@demo.local` / `Demo-Pass-2026!`

لا يوجد migration جديد (الكيانات الجديدة تعريفات داخل الإطار، والفهارس تُنشأ تلقائيًا عند التشغيل). الصلاحيات والأدوار الجديدة تُضاف تلقائيًا للعيادات الموجودة عند تشغيل الخادم.

## فحص كامل
```powershell
npm run check        # المتوقع: 68 ملف اختبار و619 اختبارًا ناجحًا (كان 66 و582)
```
## اختبارات المتصفح (اختياري)
```powershell
cd e2e; npm install; npx playwright install chromium; npm test
```

phase-1
