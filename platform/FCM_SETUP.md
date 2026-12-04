# Firebase Cloud Messaging (Web Push)

## Firebase Console setup
1. Open https://console.firebase.google.com/project/ibnalarabstore-d92cf/settings/cloudmessaging
2. In the Web configuration section, open Web Push certificates.
3. Select Generate Key Pair.
4. Copy only the Public key. Never share or commit the private key.

## Configure this Vite app
1. Open `platform/.env.production`.
2. Set `VITE_FIREBASE_VAPID_KEY=` to the public key copied above (no quotes required).
3. Keep the value on one line.
4. Commit and push to branch `ibnalarabstore-platform`; GitHub Actions rebuilds and deploys Hosting.

The app registers `/firebase-messaging-sw.js`, requests browser permission only after the user presses the enable button, obtains an FCM token, and stores it under `users/{uid}/pushTokens`. Firestore rules restrict each token to its owner.

## Test
1. Open the deployed site in Chrome on Android using HTTPS.
2. Sign in, open the bell icon, and press **تفعيل إشعارات الهاتف**.
3. Allow notifications when Chrome asks.
4. Use Firebase Console > Messaging to send a test notification to the registered device token (copy the token from that user's `pushTokens` subcollection only for testing).

## Important delivery limitation
This config enables device registration and foreground/background reception. Automatically sending pushes when deposits/orders change or when an admin broadcasts requires a trusted server sender using Firebase Admin SDK / FCM HTTP v1. Do not put service-account credentials or private VAPID keys in browser code. Firebase Cloud Functions deployment may require the project's billing plan; do not enable billing without the owner's approval. Until a trusted sender is deployed, existing in-site Firestore notifications continue to work, but event-triggered push delivery is not active.
