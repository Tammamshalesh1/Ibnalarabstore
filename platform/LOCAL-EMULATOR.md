# تشغيل ابن العرب ستور على Firebase Emulator محلياً

هذا المسار مخصص للتطوير والاختبار دون الاتصال بمشروع Firebase الإنتاجي.

## المتطلبات
- Node.js 20 أو أحدث.
- Java حديثة متوافقة مع Firebase Emulator.
- Firebase CLI: `npm install -g firebase-tools`.

## التثبيت والتشغيل على Windows 10

1. افتح PowerShell داخل مجلد `platform`.
2. ثبّت الحزم: `npm ci`.
3. انسخ `.env.example` إلى `.env.local` عند الحاجة. لا تضع مفاتيح الإنتاج في ملف التطوير.
4. في نافذة PowerShell الأولى شغّل: `npm run emulators`.
5. اترك المحاكيات تعمل. Auth يعمل على `127.0.0.1:9099` وFirestore على `127.0.0.1:8080`.
6. افتح نافذة PowerShell ثانية في مجلد `platform` وشغّل: `npm run dev`.
7. افتح عنوان Vite المحلي الذي يظهر في الطرفية.

## ضمان العزل
- وضع Vite development يفرض تلقائياً مشروعاً تجريبياً باسم `demo-ibnalarabstore-local` ويحوّل Auth وFirestore إلى المحاكي المحلي.
- لا تُستخدم مفاتيح Firebase الحقيقية في وضع التطوير.
- طلبات الشراء، فحص/حذف خدمات الإنتاج، تدقيق كتالوج الإنتاج، وطلبات المورد الخارجي محجوبة في وضع المحاكي.
- إشعارات Firebase Push معطّلة محلياً لأنها لا تعمل عبر محاكي Firestore/Auth.
- لتشغيل `vite preview` على المحاكي، أضف `VITE_USE_FIREBASE_EMULATOR=true` إلى `.env.local` قبل بناء نسخة التطوير/المعاينة.
- اختبارات القواعد تستخدم مشروعاً تجريبياً منفصلاً `demo-ibnalarabstore-rules` مع `firebase emulators:exec --only firestore`.

**ممنوع** تشغيل أي أمر `firebase deploy` أثناء العمل المحلي. لا تستخدم معرّف المشروع الحقيقي مع أوامر المحاكي.

## تشغيل اختبارات قواعد Firestore

من مجلد `platform`:
```powershell
npm run test:rules
npm run build
```

هذه الاختبارات تشغّل محاكي Firestore محلياً وتستخدم بيانات اختبار مؤقتة، ثم توقف المحاكي.
