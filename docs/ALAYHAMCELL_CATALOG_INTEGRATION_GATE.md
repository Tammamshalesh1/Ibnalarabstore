# AlayhamCell catalog publishing: security and integration gate

Status: **blocked pending owner decision**. This document records a static review only. It does not enable catalog operations or change production.

## 1. Current data exposure

At the time of the initial review, the repository was public and `data/alayham-catalog/draft-products.json` was present on both `main` and `catalog-data` as readable JSON. It contains supplier product identifiers, supplier prices, product parameters, availability and quantity constraints.

**Owner action verified on 2026-12-09:** GitHub repository metadata now reports `visibility: private`. This protects current repository refs from unauthenticated public access. It does not revoke copies, clones, caches, or downloads made while the repository was public, and it does not remove plaintext from Git history for users who already obtained it. The `catalog-data` branch is private as part of the same repository; the branch itself is not a separate access boundary.

No supplier API token was found in the inspected JSON excerpt; the issue is exposure of supplier catalog/commercial data, not evidence that the API credential was exposed.

### Storage decision and remaining verification

The owner selected the private-repository option, and GitHub metadata confirms the repository is private. Before relying on this storage path in production, verify that Render can still fetch the private repository through its server-side `GITHUB_CATALOG_TOKEN`, and verify any required GitHub Actions access. Do not expose the token or its value in logs.

Making the repository private does not retroactively hide plaintext copies or Git history from parties that obtained them while it was public. History rewriting or deleting historical supplier data is a separate destructive operation and is not included in this maintenance change. Do not use the catalog as a live customer source until the integration gate and order flow are completed and tested.

## 2. Why the approved JSON is not yet a live storefront catalog

Static inspection confirms:

- `platform/public/catalog/approved-products.json` currently has an empty `products` array.
- The admin approval component reads/writes draft and approved JSON files, and explicitly treats approval as an internal review/export step. It does not provision Firestore services.
- The customer storefront loads its catalog from the Render `/api/store/services` endpoint, with a browser-local cache fallback.
- While `CATALOG_OPERATIONS_PAUSED` is true, the Render public catalog endpoint does not query Firestore and returns 503 if the process has no in-memory catalog snapshot. The frontend does not refresh the catalog while paused.
- In the legacy mode, the customer order gateway reads `services/{serviceId}` inside its Firestore transaction. A new approved-catalog mode can instead resolve the product from a validated private GitHub snapshot and deliberately does not read or recreate a `services` document. That mode is disabled by default.
- The order transaction also depends on the service's sale price, currency, package quantity, provider product ID/type, supplier parameter schema, quantity constraints, availability flags and optional fees/minimums. It reserves wallet funds, writes the order/counter/lock records, and only then dispatches the supplier order.

Serving approved JSON without changing the purchase gateway would be unsafe. The maintenance branch now includes a separate, disabled-by-default path that maps approved products to a server-owned private service record and uses that record in the wallet/order transaction. It does not recreate the deleted `services` collection. This implementation still requires full purchase-state emulator coverage and a future explicitly approved deployment before it can be used in production.

## 3. Safe integration architecture requirements

A future implementation must satisfy all of the following:

1. **One approved source:** only explicitly approved products are eligible; draft and live supplier responses never become purchasable automatically.
2. **Private supplier metadata:** supplier cost, supplier credentials, internal product IDs where not needed by the client, and raw supplier parameters must not be exposed in public files or customer API responses.
3. **Server-owned pricing:** the server derives the customer price from the approved sale price/markup policy. It never trusts a price, supplier cost, product ID, or margin sent by the browser.
4. **Stable identity:** map provider product IDs to deterministic, collision-resistant internal IDs; do not rely only on lossy character replacement.
5. **Versioned publication:** publish a validated catalog revision atomically. Every order must record the revision/product snapshot used for validation so later edits cannot silently change an in-flight order.
6. **Explicit activation:** catalog publication and customer visibility remain disabled until the owner explicitly activates the revision. No sync/import is triggered by reading or approving a file.
7. **Transactional purchase:** validate product enabled/available/orderable state, currency, price, package quantity, allowed quantity/amount, required parameters, user wallet, reserved balance, idempotency key and active-order lock before creating an order.
8. **Exactly-once supplier dispatch:** reserve funds and persist an idempotent order before dispatch; never blindly repeat a supplier purchase after a timeout or ambiguous response. Reconciliation must use the supplier order UUID.
9. **Settlement correctness:** accept/wait/reject/unknown outcomes must preserve or release reservations and locks according to a tested state machine. Completed/rejected transitions must be idempotent.
10. **Quota protection:** no full collection scans, no automatic listeners, no production count queries, and no import/sync during validation. Use bounded reads and local/demo emulators for tests.

## 4. Required emulator and unit test matrix

Before any production approval, add tests for:

- Empty or malformed approved catalog; duplicate IDs; invalid currency; non-positive supplier or customer price; invalid markup; unsupported product type.
- Disabled, unavailable, or non-orderable products.
- Missing required parameters; invalid quantity options; amount below minimum or above maximum.
- Missing customer, wallet or product record; insufficient prepaid balance; insufficient postpaid credit.
- Duplicate request ID, concurrent duplicate submissions, and an existing active order lock.
- Supplier accept, wait, reject, unknown response and timeout after dispatch.
- Wallet reservation release/settlement and lock cleanup on each terminal path.
- Catalog revision change while a purchase is in progress.
- Customer API response excludes supplier-only fields and credentials.

All of these tests must run against local/demo fixtures or emulators. They must not read or write the production Firebase project or call AlayhamCell.

## 5. Current safety state

- Catalog import/synchronization remains paused in code.
- Firestore background polling remains paused.
- GitHub repository visibility was changed by the owner to private and verified through repository metadata.
- No production Firestore operation, supplier API request, Firebase deployment, Render live configuration change, or PR merge was performed for this review.
- PR #36 remains an unmerged maintenance proposal. This document does not authorize merge, deployment, repository visibility changes, history rewriting, or deletion of catalog data.


## 6. Implemented behind a disabled feature flag

The maintenance branch now contains the following implementation, without enabling it on Render:

- Server-side `APPROVED_CATALOG_MODE_ENABLED` defaults to false, and frontend build-time `VITE_APPROVED_CATALOG_MODE_ENABLED` also defaults to false. Both must be explicitly enabled for customers to load this catalog. No Render environment variable or frontend build secret was changed.
- When explicitly enabled, `GET /api/store/services` reads only the validated approved file from the private GitHub repository, caches the parsed snapshot in memory for 60 seconds, and returns a sanitized customer view. This branch does not query or write Firestore's `services` collection.
- Approved supplier product IDs map to deterministic SHA-256 internal service IDs. Supplier product IDs and supplier costs stay in the server-side record; they are not returned to customers.
- The order gateway resolves the same approved snapshot and uses its private product record inside the existing Firestore wallet/order transaction. In this mode it does not read or create `services/{serviceId}`; it records the approved catalog revision on each order.
- A per-customer custom sale price cannot undercut the approved supplier cost in this mode. Existing reservation, idempotency, active-order lock, and supplier dispatch paths remain in place.
- Supplier currency defaults to TRY when no explicit supported Render currency is configured. Approved records must be TRY-priced.
- `amount` product types remain visible only as disabled/unorderable entries (`pricing_model_unverified`) until AlayhamCell confirms whether its price is per unit or per 1,000 and the customer checkout math is corrected and tested. `package` and `specificPackage` are the only orderable types in this mapping.
- Saving a new approved file invalidates the process-local snapshot after GitHub confirms the write.

**Important limitation:** when this flag is enabled, the customer catalog endpoint returns the approved AlayhamCell catalog as the complete catalog response. It does not merge legacy/manual services or other providers. Do not enable both flags until the approved file contains every product intended for customer visibility, or a separately designed multi-source catalog is implemented. With only the frontend flag enabled, the client receives the server pause response (503) and no Firestore access occurs. With only the server flag enabled, the client continues using its existing paused-mode behavior. Neither flag is enabled and production remains unchanged.

The mapper and validation logic have unit tests. The maintenance branch now also has 37 pure lifecycle/catalog tests and three Firestore Emulator lifecycle scenarios covering reserve/wait/accept/capture, reject/release, and timeout/idempotency. These tests exercise the shared wallet/status/settlement helpers used by the server and admin UI plus the Firestore transactional invariants. They do not call the live supplier or production Firebase. Additional end-to-end HTTP-to-emulator tests and a private-GitHub fetch check from Render remain prerequisites before production activation.
