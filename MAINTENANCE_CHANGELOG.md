# Store maintenance changes (2026-12-20)

## 2026-12-20 — Remove the legacy Firestore catalog

- The storefront now has one catalog source: the private approved JSON file on the separate `catalog-data` branch. Render always reads and validates this file for `GET /api/store/services`; the Firestore `services` collection is no longer a fallback.
- Removed the old Firestore catalog cache/chunk publisher, service administration/listing/deletion endpoints, legacy SamaCard staging cleanup command, and the old Firestore service-document order fallback.
- Removed the legacy Firestore service-management screen, category settings listeners/writers, and the unused generic API-pricing settings screen. The JSON-based approved catalog and JSON category manager remain.
- Removed the unused `adminSetUserServicePrice` Cloud Function. Firestore rules no longer expose `services`, `supplierCatalogStaging`, or old catalog-control settings. Direct client order creation is denied; Render creates orders after checking the approved JSON product and performs the existing wallet/order transaction.
- Kept the AlayhamCell supplier API purchase/status flow, approved JSON draft/approval/publish routes, customer-specific markup, price readiness checks, wallet reservation, order history, deposits, accounts, and notifications.
- Deleted only the unused static placeholder files under `platform/public/catalog`. The real approved JSON source on `catalog-data` was not modified.
- No Firestore production documents were read, written, or deleted. Historical catalog documents remain untouched; no Firebase deployment, Render deployment, PR merge, or production configuration change was performed.
- Work is isolated on `refactor/remove-legacy-firestore-catalog-20261220`; all tests and a code review must pass before any merge or deployment.

Historical entries below record the repository state and decisions at the time they were written; later entries supersede earlier operational instructions.


This branch contains source-code changes only. It does not deploy, merge to `main`, read or write production Firestore, call the supplier API, run catalog synchronization, or alter customer data.

## Implemented in this branch

- Server-side hard stop for every `/api/admin/services/deletion/*` route by default (requires a separate explicit `ALLOW_IRREVERSIBLE_SERVICE_DELETE=true` opt-in even if catalog pause is later lifted), and for every `/api/admin/services/import/*` route while catalog operations are paused. The stop runs before administrator authentication reads, so blocked requests do not query Firestore.
- Client-side guards prevent the admin UI from requesting service counts or deletions while the pause flag is enabled.
- The public catalog response now excludes supplier product IDs, supplier costs, internal supplier status, and other buy-side metadata. It retains only the provider flags and parameter/quantity schema required by the customer checkout UI.
- Firestore service documents are readable only by administrators. Customer order creation still validates the service document inside the security rules.
- Service schema validation accepts documented legacy fields (`sourceCatalog`, `pricingNote`, supplier image metadata) and safe zero-priced entries only when disabled or explicitly configured for custom amounts.
- The admin services screen now loads service documents manually in pages of 50 through an authenticated server endpoint; no full-collection listener or automatic scan is used.
- Wallet documents are restricted to known fields and bounded nonnegative TRY/USD/SYP balance, debt, and reservation maps. Wallet ledger writes are restricted to an explicit schema and validated amount/currency/actor fields; ledger records remain immutable.
- Supplier order locks can only be deleted by an administrator in the same transaction that moves the corresponding order to a terminal state. The admin completion flow releases the lock atomically.
- Customers can manually request a status check for their own in-progress supplier orders; each order check is limited to once every 30 seconds. General customer API throttling occurs before the profile document read. Background polling remains disabled, so supplier checks and their associated reads happen only on an explicit click.
- Public exchange-rate and daily-stat documents are fetched once per browser session rather than held as global snapshot listeners.
- Customer favorites and pending-deposit listeners are active only on the pages that need them.
- New supplier services use the configured global margin (20% fallback) or per-service margin. Existing customer sale prices are preserved during sync, so manual prices are not overwritten.
- Heavy Telegram-wide audit, user enumeration, and full backup commands are disabled by default. They require the explicit Render environment variable `ALLOW_HEAVY_ADMIN_READS=true` for a planned maintenance window.
- Telegram administrative commands are restricted to the configured private chat; group chats are rejected.
- Catalog JSON writes are directed to the separate `catalog-data` branch instead of `main`, preventing each catalog edit from triggering Render's main-branch auto-deploy.
- Added optional reCAPTCHA Enterprise App Check initialization and setup instructions; Firebase Console enforcement remains a separate owner action.
- Pinned the backend and storefront Node.js runtime to 22.x.
- Split the storefront production bundle into React and Firebase chunks; a follow-up splits Firebase further into Firestore, Auth, App Check, and core chunks to address the remaining oversized Firebase bundle.
- Added a CI dependency-audit report that lists npm advisories without applying forced or potentially breaking upgrades.
- Added a validation workflow for backend syntax, Firestore rules emulator tests, dependency advisories, and the storefront build. It has no production deploy step.

## Safety state

- `CATALOG_OPERATIONS_PAUSED` remains enabled in the app and server.
- `FIRESTORE_BACKGROUND_POLLING_PAUSED` remains enabled.
- No supplier import or synchronization was run.
- No Firestore production operation was run.
- No Firebase Rules, Hosting, or Functions deployment was run.
- No Render environment variable or live service configuration was changed.
- Render's latest live deployment remains the existing `main` commit `fe092a6c3a7ab3e5af14cc5dfd49778503a58b5a`; no maintenance-branch deploy occurred.
- No pull request was merged.

## Validation still required

The new pull-request workflow has not run on this PR because GitHub only activates a newly introduced workflow after it exists on the default branch. The first Vercel preview build found a TypeScript initialization-order issue, which was corrected in a later commit; later queued preview builds were canceled to avoid consuming the project's limited Vercel deployment allowance. The latest branch therefore still needs a fresh build and Firestore emulator run before merge. The emulator suite is intentionally local/demo-only. A successful CI run is not a production deployment.

## Known follow-up work

- Optional reCAPTCHA Enterprise App Check initialization is now wired into the frontend. The owner must provide the public site key, verify token metrics, and separately enable Firebase Console enforcement only after validation.
- The file-based approved catalog remains a review/export artifact and is not yet the customer storefront's source of truth. The Firestore `services` catalog and the GitHub approval JSON workflow still need one deliberate, tested publishing path.
- The storefront has no proof of a current production catalog after the owner's earlier deletion of `services`; production data was not queried to avoid consuming quota.
- The customer storefront still relies on its last local cache while catalog operations are paused. A new browser with no saved catalog cannot load products until a safe, approved catalog source is restored.
- The separate `catalog-data` branch avoids Render's main-branch auto-deploy, but Vercel may still queue preview builds for branch pushes unless its Git deployment settings exclude that branch.
- Deployment and rules publication require a separate, explicit production approval after review.


## Catalog integration gate (2026-12-09)

- Static review found that `data/alayham-catalog/draft-products.json` is readable plaintext on the public repository's `main` and `catalog-data` branches. The separate branch avoids Render auto-deploys but does not provide privacy. Existing Git history may retain previous copies.
- The approved catalog JSON is currently empty and remains a review artifact; it is not connected to customer catalog delivery or the order transaction.
- The order gateway still requires a matching Firestore `services/{serviceId}` document and validates sale price, currency, supplier product metadata, wallet reservation, idempotency and supplier-order lock in a transaction. Serving the approved JSON directly would bypass this established source-of-truth contract.
- Added `docs/ALAYHAMCELL_CATALOG_INTEGRATION_GATE.md` with the owner decisions, safe architecture requirements, emulator test matrix and production safety boundaries.
- No code path was activated; no catalog was imported; no Firestore or supplier API operation was run. PR #36 remains unmerged and undeployed.


## 2026-12-09 — Private repository and supplier catalog write hardening

- Verified GitHub repository metadata reports `visibility: private`; default branch remains `main`. The maintenance branch and PR #36 remain separate and unmerged.
- Recorded that private visibility protects current refs but cannot revoke plaintext copies, clones, caches, or Git history obtained while the repository was public.
- Added pure server-side catalog validation for separate draft and approved schemas. It bounds total payload and nested raw metadata, rejects unknown fields and secret-like keys, validates IDs and duplicates, restricts currencies, parameter/quantity structures, and requires approved products to be available, typed, TRY-priced, and sold at or above supplier cost.
- Changed draft writes to keep supplier raw metadata under a bounded `raw` property rather than spreading arbitrary supplier response keys into the product object.
- Draft file reads no longer call the AlayhamCell profile endpoint. Currency is taken from the configured Render currency or a single unambiguous currency already stored in the draft; otherwise it remains unknown.
- Added 11 isolated Node.js catalog-validation tests and included them in the maintenance CI workflow. GitHub Actions run #48393792652 passed: backend syntax, all 11 catalog validation tests, the existing 38 Firestore emulator rules tests, and the TypeScript/Vite production build.
- No production Firestore access, supplier API request, Firebase deployment, Render configuration change, or PR merge was performed.
- Render service metadata still points to the private GitHub repository on `main`; private-repository clone access has not yet been proven by a new deployment, and no deployment was triggered.


## 2026-12-09 — Approved catalog source and gated ordering path

- Added deterministic SHA-256 internal service IDs and a pure approved-catalog mapper. Customer responses contain only allowlisted storefront fields; supplier product IDs and supplier costs remain in the server-side record.
- Added disabled-by-default `APPROVED_CATALOG_MODE_ENABLED`. When explicitly enabled, the public catalog is read from the private approved GitHub file with a 60-second in-process cache and no Firestore `services` query. The same validated snapshot is used by the order transaction without creating or reading `services/{serviceId}`; each order stores the catalog revision.
- The approved mode is not enabled in Render or the frontend build. Server `APPROVED_CATALOG_MODE_ENABLED` and frontend `VITE_APPROVED_CATALOG_MODE_ENABLED` are separate opt-ins. It replaces the full customer catalog response with the approved AlayhamCell catalog, so it must not be activated until the approved file includes every product intended for customers or a multi-source catalog is designed.
- The frontend approved-mode flag bypasses the old browser cache and requests the Render catalog every 60 seconds; the server coalesces/caches private GitHub reads. Admin import and sync remain paused independently.
- A per-customer custom sale price below supplier cost is rejected in approved mode. Existing wallet reservation, idempotency, and lock checks remain in the transaction.
- Amount-type products are kept disabled pending confirmation whether supplier price is per unit or per 1,000; package and specificPackage are the only orderable types in the current mapper.
- Draft reads no longer call the supplier profile API. Currency defaults to TRY if no supported Render currency override is configured.
- Added approved-catalog mapper tests and the separate frontend build-time opt-in. GitHub Actions run #48395674816 passed: backend syntax, all 16 catalog unit tests, all 38 Firestore emulator rules tests, and the TypeScript/Vite production build.
- No Render environment variables, production Firebase resources, supplier API, Firebase deployments, or PR merge were changed/performed.


## 2026-12-09 — Purchase lifecycle hardening and Vercel branch guard

- Extracted wallet reservation, supplier status transitions, terminal settlement, and idempotent dispatch decisions into a shared tested lifecycle module used by the Render order gateway and admin completion flow.
- Added guards so API orders cannot progress or settle after their reservation is no longer held; confirmed supplier acceptance cannot be downgraded by later ambiguous wait/timeout responses.
- Supplier rejection now releases only the matching held reservation and only deletes the lock when it belongs to the same active order. Repeated terminal status notifications are no-ops.
- Supplier status parsing now matches the requested `order_uuid`; conflicting or unrelated supplier statuses become unknown. HTTP error responses are never treated as valid purchase/check outcomes. Terminal orders no longer call the supplier status endpoint.
- Added 37 pure lifecycle/catalog tests and 3 Firestore Emulator lifecycle scenarios (reserve/wait/accept/capture, reject/release, timeout/idempotency). GitHub Actions run #48398177050 passed: 37/37 catalog and lifecycle unit tests, 41/41 Firestore Emulator rules/lifecycle tests, backend syntax checks, and the TypeScript/Vite production build. The separate direct-purchase workflow #48398313929 also passed.
- Vercel project Ignored Build Step now returns exit code 0 only for `maintenance/store-hardening-2026-12-09` (Vercel skips on exit 0), and `vercel.json` sets `git.deploymentEnabled` false for that exact branch. Other branches remain enabled. No Vercel deployment was started.
- No production Firebase reads/writes/deletes, supplier API calls, Render deploy/config changes, Firebase deploy, or PR merge were performed.

- **Dependency advisory intentionally remains open:** the current lockfile resolves `@firebase/firestore@4.17.2` with `@grpc/grpc-js@1.9.16` because Firestore pins `~1.9.0`. Firebase upstream merged PR #10412 to move the dependency to `~1.14.7`, but the published stable Firestore package still reports 4.20.0 with the old pin while 4.21.0 is only a prerelease. The latest CI audit still reports five high-severity paths converging on this dependency. No ineffective npm override, prerelease, or Firebase major downgrade was applied; wait for a stable upstream release, then upgrade and retest.
