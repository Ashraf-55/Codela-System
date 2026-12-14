# تشغيل المرحلة 0D على Windows

المتطلبات: Node.js 20 أو أحدث. PowerShell داخل مجلد المشروع بعد فك الـ zip.

```powershell
npm install
copy .env.example .env          # عدّل CSRF_SECRET لأي قيمة طويلة عشوائية
npm run seed:demo               # بيانات تجريبية محلية (10 أنشطة demo-<منتج>)
npm run dev:api                 # الخادم   http://localhost:4000  (نافذة 1)
npm run dev:web                 # الواجهة  http://localhost:3000  (نافذة 2)
```
الدخول: `demo-<المنتج>@demo.local` / `Demo-Pass-2026!` (المنتجات: medical, realestate, ecommerce, restaurant, automotive, learning, construction, booking, fleet, business).
لا يوجد migration جديد في هذه المرحلة.

لرؤية المواقع العامة الجديدة بسرعة: ادخل بحساب النشاط، افتح «الموقع والهوية» واضغط «نشر»، ثم افتح http://localhost:3000/sites/demo-<المنتج>

## فحص كامل
```powershell
npm run check        # المتوقع: 66 ملف اختبار و582 اختبارًا ناجحًا
```
## اختبارات المتصفح (اختياري)
```powershell
cd e2e; npm install; npx playwright install chromium; npm test
```
