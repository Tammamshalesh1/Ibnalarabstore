# Firebase App Check rollout

The web client supports optional reCAPTCHA v3 App Check initialization through
`VITE_FIREBASE_APPCHECK_SITE_KEY`.

1. Create or select a reCAPTCHA v3 site key for the exact production storefront
   domain in the Google reCAPTCHA console.
2. Add the site key as `VITE_FIREBASE_APPCHECK_SITE_KEY` to the frontend build
   environment. The site key is public and must not be treated as a secret.
3. Deploy a preview and verify App Check tokens are accepted in Firebase
   App Check metrics before enabling enforcement.
4. Enable enforcement for Cloud Firestore only after legitimate traffic is
   verified. Do not enforce Auth or other Firebase products as part of this
   code change.
5. Keep a rollback plan: remove the environment variable to disable client
   initialization, then disable enforcement in Firebase Console if legitimate
   clients are blocked.

This repository change does not create a reCAPTCHA key, change Firebase Console
settings, enable enforcement, contact production Firestore, or deploy the app.
