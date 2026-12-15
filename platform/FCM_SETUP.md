# Firebase Cloud Messaging (Web Push) and PWA

## What is implemented

- The signed-in customer can enable browser notifications from the bell panel.
- The browser registers `/firebase-messaging-sw.js` and stores its FCM registration token under `users/{uid}/pushTokens`.
- The service worker displays data-only push messages while the site is in the background.
- Foreground messages use the storefront's in-app notice and do not create duplicate operating-system notifications.
- Trusted Firebase Functions send pushes after an order status changes, a deposit request is approved/rejected, or an administrator credits a wallet.
- Invalid/unregistered FCM tokens are removed from that customer's token subcollection.
- The web app manifest and service worker provide the installable app shell and a basic offline fallback for the main document.

## Firebase Console prerequisites

1. Open Firebase Console > Project settings > Cloud Messaging.
2. Confirm Cloud Messaging API (HTTP v1) is enabled.
3. Under Web Push certificates, confirm the public VAPID key configured in the app belongs to this Firebase project. If it was rotated, set `VITE_FIREBASE_VAPID_KEY` in the local production build environment to the new **public** key.
4. Never place the VAPID private key or a service-account JSON file in browser code, Git, or a public build.

The app retains its existing public VAPID key as a fallback so current builds do not depend on a newly-created GitHub secret. An environment value can override it when the Firebase Console key is rotated.

## Browser setup and test

1. Open the production site over HTTPS in a browser that supports the Push API.
2. Sign in to a customer account.
3. Open the bell panel and press **تفعيل إشعارات الهاتف**.
4. Allow notifications in the browser prompt.
5. Confirm that a document appears under `users/{uid}/pushTokens`.
6. With the site in the foreground, verify a test message appears as an in-app notice.
7. Put the site in the background and send a test message from Firebase Console > Messaging to that device's FCM registration token. Verify the system notification and click-through.

For iPhone/iPad, Web Push is supported for web apps added to the Home Screen on supported iOS/iPadOS versions. The user must add the site to the Home Screen and grant notification permission from the installed web app. In-app browsers may not support Web Push; ask the customer to open the site in a supported browser.

## Automatic event notifications

The trusted server-side functions are:

- `notifyCustomerOrderStatus`: sends when an existing order changes status.
- `notifyCustomerDepositStatus`: sends when a deposit changes to `approved` or `rejected`.
- `notifyCustomerWalletCredit`: sends for `admin_credit` wallet transactions.

These functions send data-only messages so the service worker owns background notification display. They do not add Firestore listeners to customer browsers. For each event, the server reads only that customer's push-token subcollection. Stale tokens are deleted.

Global announcements remain available in the in-store announcements panel. Automatic push fan-out for every announcement is intentionally not enabled in this change because it would require scanning all customers' token documents and could create avoidable Firestore reads. A future targeted campaign sender should use explicit audience selection and bounded batches.

## PWA install

The app now publishes `/manifest.webmanifest`, links it from the HTML document, and includes 192px and 512px raster icons plus the existing SVG fallback for Chromium installability. The service worker caches only the app document and static app metadata for a basic offline fallback; it deliberately does not cache Firestore, Authentication, wallet, order, supplier, or API responses.

Browsers expose their own install action (for example, Chrome's **Install app** or **Add to Home screen**). Availability and wording vary by browser and device.

## Deployment and safety

- Pull-request CI builds the frontend and validates the Functions TypeScript package.
- No production deploy is performed by this branch or its pull-request workflow.
- Deploying these Firestore-triggered Cloud Functions requires the Firebase project to meet the current Cloud Functions billing requirements (Blaze). Do not upgrade billing or deploy Functions without the project owner's separate approval.
- Keep service-account credentials in the trusted runtime's secret manager/environment only.
