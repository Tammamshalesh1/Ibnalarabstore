# Firebase Cloud Messaging (Web Push) and PWA

## What is implemented

- The signed-in customer can enable browser notifications from the bell panel.
- The browser registers `/firebase-messaging-sw.js` and stores its FCM registration token under `users/{uid}/pushTokens`.
- The service worker displays data-only push messages while the site is in the background.
- Foreground messages display an operating-system notification through the active service worker; if that is unavailable, the storefront falls back to its in-app notice. Background messages are displayed by the service worker.
- The existing Render backend sends pushes after an order status changes, a deposit request is approved/rejected, or an administrator credits a wallet.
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

Push delivery runs through the existing `ibnalarabstore-telegram` Render service, which already initializes Firebase Admin with the `FIREBASE_SERVICE_ACCOUNT` environment variable. No new service account, Cloud Function, Firestore listener, or Render environment variable is required.

The existing Render backend sends data-only Web Push messages for:

- Manual order receipt and administrator status changes (processing, completed, rejected), after the authenticated event is verified.
- AlayhamCell order completion or rejection, immediately after the server commits the status change.
- Deposit request receipt and administrator approval/rejection, after the authenticated event is verified.
- Administrator wallet credits, using the existing authenticated `/api/notifications/admin-credit` event.

The backend reads only the target customer's `users/{uid}/pushTokens` subcollection for each event. It never scans all customers. Invalid FCM tokens are removed, and a small event marker prevents duplicate pushes when the client retries a request. Customer browsers do not add any new Firestore listeners.

Administrator direct messages now use the existing Render + Firebase Cloud Messaging pipeline. A message to one customer sends only to that customer's saved `pushTokens`; a message to all users sends in bounded FCM batches to unique, valid opted-in tokens from the `pushTokens` collection group. The broadcast reads device-token documents only (not every customer profile), removes invalid registrations, and uses an event marker to avoid duplicate pushes on retries. The announcement is still written to the in-store announcements collection so signed-in customers can also see it in the notification panel. Customers without an opted-in device continue to see the in-store message but cannot receive a browser push.

## PWA install

The app now publishes `/manifest.webmanifest`, links it from the HTML document, and includes 192px and 512px raster icons plus the existing SVG fallback for Chromium installability. The service worker caches only the app document and static app metadata for a basic offline fallback; it deliberately does not cache Firestore, Authentication, wallet, order, supplier, or API responses.

Browsers expose their own install action (for example, Chrome's **Install app** or **Add to Home screen**). Availability and wording vary by browser and device.

## Deployment and safety

- Pull-request CI builds the frontend and runs the existing Render notifier's Node.js syntax checks.
- No production deploy is performed by this branch or its pull-request workflow. Render PR preview instances explicitly keep the Telegram webhook pointed at the production service.
- This implementation uses the existing Render service and Firebase Admin credentials; it does not require Cloud Functions deployment or a Firebase Blaze upgrade for push delivery. The Render production service remains on its existing main-branch deployment path; this pull request does not deploy it.
- Keep service-account credentials in the trusted runtime's secret manager/environment only.
