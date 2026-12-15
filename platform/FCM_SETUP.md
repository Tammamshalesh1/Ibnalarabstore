# Firebase Cloud Messaging (Web Push)

## Current implementation
- The storefront requests browser permission only after the customer presses **تفعيل إشعارات الهاتف**.
- The browser registers `/firebase-messaging-sw.js`, obtains an FCM token with the project's public VAPID key, and saves it under `users/{uid}/pushTokens`.
- Foreground messages are handled by the open storefront. Background messages are displayed by the Firebase messaging service worker.
- The existing Render service (`bot.js`) sends Web Push with its already-configured Firebase Admin SDK and `FIREBASE_SERVICE_ACCOUNT`. No new Cloud Function is needed.
- The Render endpoint `POST /api/notifications/push` verifies the Firebase ID token and administrator role, then sends only the referenced customer's notification to that customer's registered devices.
- Deposit approval/rejection, manual order completion/rejection, supplier auto-completion/rejection, and administrator wallet credits are connected to push delivery.
- The sender uses data-only FCM payloads to avoid duplicate browser notifications, caps each customer lookup at 500 device tokens, and removes invalid/expired tokens reported by FCM.
- Delivery is event-driven. There is no scheduled polling, catalog scan, or additional permanent Firestore listener.

## Firebase and Render configuration
1. In Firebase Console > Project settings > Cloud Messaging > Web Push certificates, confirm that the public VAPID key matches `VITE_FIREBASE_VAPID_KEY`.
2. The current public key is configured in `platform/.env.production`; `platform/src/firebase.ts` also retains the existing public-key fallback for local compatibility.
3. The Render service must retain its existing `FIREBASE_SERVICE_ACCOUNT` environment variable. It is a private server credential and must never be placed in browser code, committed files, or logs.
4. No Cloud Functions deployment or Blaze upgrade is required for this Render-based push sender. FCM/Web Push delivery itself is subject to Firebase/Google service terms and platform limits.

## Local validation
- Run `npm ci && npm run check` at the repository root to validate the Render service syntax and existing Node checks.
- Run `npm ci && npm run test:rules && npm run build` from `platform/`.
- Test actual push delivery only on an HTTPS test deployment and a device/browser where Web Push is supported. A local build alone cannot prove delivery.
- Do not test by writing to the production Firestore database. No production deployment is part of this change.

## Browser and installation notes
- Web Push requires HTTPS and explicit customer permission.
- Chrome, Edge, and Firefox support depends on browser version and platform support for the Push API.
- On iPhone/iPad, Web Push is available to Home Screen web apps on iOS/iPadOS 16.4 or later; the customer must add the store to the Home Screen first.
- Embedded browsers inside social apps may not support Web Push. Ask the customer to open the store in a supported browser.
- The web app manifest enables browser installation where supported. Use the browser's Install / Add to Home Screen command.
