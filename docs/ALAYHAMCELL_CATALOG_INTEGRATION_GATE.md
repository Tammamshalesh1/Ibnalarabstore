# AlayhamCell catalog architecture and safety

Status: **legacy Firestore catalog integration retired**. This document supersedes the earlier integration-gate plan written on 2026-12-09.

## Current source of truth

- The only customer catalog source is the private approved JSON file `data/alayham-catalog/approved-products.json` on GitHub branch `catalog-data`.
- The production Render server code reads and validates that file and serves sanitized customer products through `GET /api/store/services`.
- The frontend catalog manager edits the draft/approved JSON files through authenticated Render routes. Store categories and customer-facing price settings are part of the approved JSON workflow.
- The old Firestore `services` collection, `supplierCatalogStaging`, public Firestore catalog chunks, old service import/sync/publish routes, and old category settings are not used by the application. Their historical Firestore documents were not deleted by this code cleanup.
- The unused generic API-pricing settings and the old `adminSetUserServicePrice` callable have been retired.

## Purchase and settlement

- The browser sends a product ID and the required product inputs to `POST /api/store/orders`; it does not submit a trusted price or supplier cost.
- Render resolves the product from the approved JSON snapshot, validates availability, product type, supplier parameters and quantity, then calculates the customer price using the configured customer markup.
- Render performs the existing Firebase transaction for wallet reservation, order creation, counters and idempotency. It does not read or create `services/{serviceId}`.
- Supplier purchase dispatch, status checks, ambiguous outcomes, order reconciliation and wallet settlement remain separate server-side operations. A timeout or unknown supplier response must never trigger a blind repeat purchase.
- Firestore security rules deny direct client order creation. Orders must be created through the authenticated Render API.

## Supplier API and catalog safety

- Supplier API calls remain server-side and use the existing `ALAYHAMCELL_API_TOKEN` secret. Never expose the token, supplier costs or private product metadata to the browser.
- The supplier API request shapes, endpoint paths, authentication header and payload fields are not changed by this cleanup.
- Draft products are not purchasable. Only products present in the approved JSON file and accepted by server-side validation are eligible for customer display and ordering.
- The approved JSON file is stored on a separate private GitHub branch. The repository is private; this protects current refs but cannot revoke copies, clones, caches or Git history obtained while it was public. History rewriting or deleting historical JSON/Firestore records is a separate destructive operation and is not included here.

## Validation required before production rollout

- Backend syntax and catalog/pricing/order lifecycle unit tests.
- Firestore Emulator security-rules tests, including denial of direct client order creation and denial of legacy catalog/settings access.
- HTTP-to-Firestore-Emulator order integration tests using a mocked private GitHub catalog response and no live supplier calls.
- Frontend TypeScript/Vite production build.
- Review of the resulting pull request before merge. A merge or deployment is a separate owner decision.

## Production safety state

This cleanup is source-code work on `refactor/remove-legacy-firestore-catalog-20261220`. It does not deploy to Render, Firebase Hosting or Cloud Functions, does not change production environment variables, does not contact AlayhamCell, and does not read, write or delete production Firestore data. The existing production deployment remains unchanged until a separate explicit approval.
