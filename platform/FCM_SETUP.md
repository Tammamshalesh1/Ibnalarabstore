# Firebase Cloud Messaging (Web Push)

## Current implementation
- The storefront requests permission only after the customer presses **تفعيل إشعارات الهاتف**.
- The browser registers `/firebase-messaging-sw.js` and obtains an FCM registration token using the project's public VAPID key.
- The token is saved under `users/{uid}/pushTokens`; Firestore rules limit each customer to their own tokens.
- The Cloud Function `deliverCustomerWebPush` sends a data-only FCM message whenever a new in-app notification is created under `users/{uid}/notifications/{notificationId}`.
- Data-only messages are displayed by the service worker in the background and by the page while foregrounded. Invalid/expired tokens are deleted after FCM reports them as unregistered.
- No scheduled polling or extra Firestore listeners are used for push delivery.

## Required Firebase configuration
1. In Firebase Console > Project settings > Cloud Messaging > Web Push certificates, confirm the public VAPID key matches `VITE_FIREBASE_VAPID_KEY`.
2. The current public key is stored in `platform/.env.production` and used by `platform/src/firebase.ts`. It is a public browser key, not a private secret.
3. Never put a service-account private key or private VAPID key in browser code or a committed environment file.
4. Deploying the new `deliverCustomerWebPush` Cloud Function requires a billing-enabled Firebase project (Blaze). Do not enable billing or deploy it without the owner's separate approval. Until that function is deployed, the existing in-app notifications and device registration continue to work, but automatic Web Push delivery is not active.

## Local validation
- Build the Vite app with `npm run build` from `platform/`.
- Build functions with `npm ci && npm run build` from `platform/functions/`.
- Test actual push delivery only on an HTTPS test deployment and a device/browser where Web Push is supported. A local build alone cannot prove delivery.
- Do not test by writing to the production Firestore database.

## Browser and installation notes
- Web Push requires HTTPS and explicit customer permission.
- Chrome, Edge, and Firefox support depends on browser version and platform support for the Push API.
- On iPhone/iPad, Web Push is available to Home Screen web apps on iOS/iPadOS 16.4 or later; the customer must add the store to the Home Screen first.
- Embedded browsers inside social apps may not support Web Push. Ask the customer to open the store in a supported browser.
- The web app manifest enables browser installation where supported. The browser's own Install / Add to Home Screen command may be used.
