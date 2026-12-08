# Firestore read and security audit

Scope: static source review of the Ibn Al Arab Store repository. No production Firestore documents, usage counters, Authentication users, or Storage objects were queried or changed.

## Changes in this branch

- Added explicit limits to collection listeners: customer order/deposit histories (50), wallet transactions (50), favorites (100), notifications (50), announcements (20), admin inbox (50), admin orders/deposits/users (100), services (100), and review staging (100).
- Changed the duplicate-pending-deposit check to query only the signed-in user's pending requests and stop after one match.
- Removed the admin deposits screen's full users-collection listener; it now fetches only profiles referenced by the latest 100 deposit requests.
- Filtered the background supplier-order reconciliation query to API orders in processing state.
- Disabled automatic full-collection bootstrap of the public services catalog. If its versioned cache is missing, the server fails closed unless ALLOW_PUBLIC_CATALOG_BOOTSTRAP=true is explicitly set by an operator.
- Restricted direct client reads of internal services documents to authenticated users. Client writes to services remain denied.
- Added rule tests for anonymous get/list denial and authenticated service reads.
- Added optional reCAPTCHA v3 App Check initialization and setup instructions. App Check remains inactive unless VITE_FIREBASE_APPCHECK_SITE_KEY is configured.

## Findings

- The reviewed App.tsx contains collection listeners only with explicit limits after these changes. Single-document listeners remain for settings, exchange rates, public stats, admin API pricing, and the current user's wallet.
- React data-loading effects are scoped to user/page/tab changes; no self-triggering Firestore fetch loop was found in the reviewed effects.
- Authentication uses email/password; no phone/SMS authentication code was found.
- The web app does not import Firebase Storage APIs, and platform/firebase.json does not configure Storage rules. This code review therefore found no Firebase Storage upload/download path to optimize.
- Firestore rules deny client writes to services and supplierCatalogStaging, protect user-owned records, and end with a deny-all catch-all. Public stats and selected display settings remain readable as intended.

## Operational notes

- Collection limits intentionally cap the initial admin/customer views. Older records require a future cursor-based Load More control; they are not deleted.
- The App Check site key must be configured and verified on the real domain before enforcement is enabled in Firebase Console.
- The public services catalog bootstrap now requires an explicit environment opt-in. Do not set it until a deliberate one-time catalog publication is planned.
- Firestore rules changes are only in GitHub. They have not been deployed to Firebase.
- No production deploy, Firebase read/write/delete, quota inspection, Authentication user listing, or Storage operation was performed.
