# Firebase App Check setup

App Check client initialization is optional and uses the public reCAPTCHA Enterprise site key:

`VITE_RECAPTCHA_ENTERPRISE_SITE_KEY`

## Safe activation sequence

1. In Firebase Console, open the existing project `ibnalarabstore-d92cf`.
2. Open App Check and register the existing Web app with reCAPTCHA Enterprise.
3. Copy the public site key into the local `platform/.env.local` file or the frontend build environment as `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY`. Never put a secret key in a Vite variable.
4. Build and test the frontend with App Check enabled, first without enforcing Firestore.
5. Review App Check request metrics and confirm legitimate storefront/admin traffic is receiving valid tokens.
6. Only after a separate owner approval, enable Firestore enforcement in Firebase Console. Do not enable enforcement before valid clients have been verified; doing so can block legitimate customer traffic.

The site key is intentionally not committed. No Firebase Console setting or production enforcement was changed by this code change.
