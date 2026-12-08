# Firebase App Check rollout

The web client supports optional Firebase App Check using reCAPTCHA v3.

1. In Firebase Console, open App Check and register the exact web app used by Ibn Al Arab Store.
2. Select reCAPTCHA v3 and copy its site key. The site key is public; never put a secret key in Vite variables.
3. Add VITE_FIREBASE_APPCHECK_SITE_KEY to the Hosting build environment. For local development, add it to the local .env file. Do not commit secret reCAPTCHA keys.
4. Build and test the site on the real production domain while App Check metrics are in monitoring mode.
5. After valid traffic is receiving App Check tokens, enable enforcement in Firebase Console only for Firebase products the project actually uses and supports.

Important:
- This code does not enable enforcement in Firebase Console.
- If the variable is empty, App Check initialization is skipped and the application continues to work as before.
- Do not enable enforcement before validating the deployed domain and real client traffic; otherwise legitimate customers may be blocked.
- Firebase Storage is not currently configured or used by this application, so do not enable Storage enforcement based only on this code review.
