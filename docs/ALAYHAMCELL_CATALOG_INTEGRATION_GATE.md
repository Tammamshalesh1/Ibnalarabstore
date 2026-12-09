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
- The customer order gateway reads `services/{serviceId}` inside its Firestore transaction. It refuses the order if the service document, customer profile, or wallet is missing.
- The order transaction also depends on the service's sale price, currency, package quantity, provider product ID/type, supplier parameter schema, quantity constraints, availability flags and optional fees/minimums. It reserves wallet funds, writes the order/counter/lock records, and only then dispatches the supplier order.

Therefore, simply serving approved JSON to customers would make products visible without making the existing purchase transaction capable of safely validating and charging for them. Automatically recreating the deleted `services` collection from the approval file is not an acceptable implicit side effect.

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
