# Secure AlayhamCell catalog gateway

The admin catalog screen reads supplier products through the Render server only:

- Browser route: `GET /api/admin/alayhamcell/products`
- Supplier route used by the server: `GET https://api.alayhamcell.net/client/api/products`
- Supplier credential: existing Render secret `ALAYHAMCELL_API_TOKEN`; never copy it into GitHub, frontend variables, or browser requests.
- Admin authentication: Firebase ID token verified by Firebase Admin Auth, plus an explicit UID allowlist.
- Firestore: this gateway does not read, write, query, or delete Firestore documents. It does not invoke supplier synchronization or order APIs.
- Access: GET only, fixed supplier path, exact store-origin CORS, no-store responses, 2.5-second per-UID throttle, 20-second upstream timeout, 12 MB response ceiling, and a 5,000-product result ceiling.
- Data handling: products are returned to the admin browser for review only. They are not saved, approved, published, or made purchasable by this endpoint.

## Required Render configuration

On Render service `ibnalarabstore-telegram`, add:

- Key: `ALAYHAMCELL_ADMIN_UIDS`
- Value: the Firebase Authentication UID of each authorized store administrator, comma-separated if more than one.

Get the UID from Firebase Console > Authentication > Users > select the administrator account > User UID. This is Firebase Authentication data, not a Firestore document. Do not use an email address or Telegram numeric ID here.

Keep the existing `ALAYHAMCELL_API_TOKEN` secret unchanged. Do not add it to GitHub or any `VITE_*` frontend variable.

The new route will return HTTP 503 until `ALAYHAMCELL_ADMIN_UIDS` is configured on Render and the updated server code is deployed. A deployment is not performed by this PR. After deployment and configuration, the administrator can press **جلب كتالوج المورد مباشرة** in the admin catalog screen. That action performs a supplier read request; do not use it until the owner is ready to contact AlayhamCell.

## Explicitly out of scope

No Firestore production operation, catalog sync, import, product approval, customer storefront publication, supplier order, wallet reservation, or production deployment is performed by this gateway change.
