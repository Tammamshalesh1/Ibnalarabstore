# Secure AlayhamCell catalog gateway

> **Current architecture note (2026-12-20):** This document describes the read-only supplier products/discovery endpoints only. The separate authenticated draft/approved JSON routes can save selected products, customer prices and categories to the private `catalog-data` GitHub branch and publish the approved JSON snapshot. None of these catalog workflows reads or writes Firestore. The old Firestore `services` catalog, staging collection, and generic API-pricing screen have been retired from application code.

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


## Read-only new-product discovery

The admin route `GET /api/admin/alayhamcell/discover` compares the current supplier product feed with the approved allowlist stored on the private `catalog-data` branch. Matching uses the supplier's stable product ID only; product names are never used as identity, so duplicate names remain separate products.

- The route returns only supplier rows whose IDs are not in the approved file.
- It does not save drafts, edit the approved file, publish the storefront catalog, create Firestore documents, or query Firestore.
- The admin UI selects available discoveries for review. A product is added only after the administrator explicitly saves and publishes the selected products.
- Each manual discovery check makes one supplier products API request and one private GitHub approved-file read. It does not run automatically in the background; the administrator starts it from the catalog screen.

- The discovery response also reports valid supplier-price changes for already-approved IDs in a separate `priceChanges` array. It rounds comparisons to the catalog's six-decimal precision, ignores missing/invalid/non-positive prices, and never treats a changed price as a new product.
- Price-change findings are informational only. They do not alter supplier cost, customer price, profit margin, approval state, or publication. Applying a price refresh remains a separate explicit administrator action.
