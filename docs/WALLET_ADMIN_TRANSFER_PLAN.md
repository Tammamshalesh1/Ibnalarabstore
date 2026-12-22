# Admin-to-customer wallet transfer — audit and implementation gate

Base: `main` at `ffb079ab064bdce92db27a6fa12b17ada76fd9fb`
Working branch: `wallet-admin-transfer-emulator`

## User requirement

An authenticated administrator transfers value from their own wallet to a selected customer's wallet. The administrator's available balance decreases by exactly the transferred amount; the customer's balance increases (or, for a postpaid wallet, the transfer first settles debt and credits any remainder). The operation must be atomic and idempotent, use Firebase Authentication + Cloud Firestore only, and must not require deploying Cloud Functions or enabling billing.

## Findings from current code

1. `platform/src/App.tsx` currently implements `addWalletBalance` as a Firestore client transaction, but it only reads and updates the selected customer's wallet. It creates one `admin_credit` ledger row and does not debit the administrator's wallet.
2. `platform/firestore.rules` currently allows any authenticated admin (as determined by the mutable profile role field) to create or update any wallet document as long as the resulting wallet document passes `validWalletDocument()`. That permits arbitrary balance changes by an admin client and is not sufficient to secure a transfer.
3. `walletTransactions` currently permits admins to create ledger entries with general types and amounts, but it does not require a matching wallet balance change. It therefore cannot by itself prove that a ledger entry represents a balanced transfer.
4. The project already has Firestore Emulator configuration and rules-test dependencies in `platform/package.json`, but the current configured `test:rules` script runs only `platform/tests/order-rules.test.js`. A dedicated wallet-transfer emulator suite is needed.
5. `platform/functions/src/index.ts` contains callable wallet functions, but this requirement must not depend on deploying or invoking them.

## Required safe design before implementation

- A single client-side Firestore transaction must read the authenticated admin profile, admin wallet, target profile, and target wallet before writing.
- The source wallet must belong to `request.auth.uid`; only its available balance (balance minus reserved amount) may be debited. Reject unsupported currencies, non-finite/non-positive amounts, insufficient funds, self-transfer, missing users, and malformed wallet data.
- The target wallet must be credited in the same currency. For postpaid targets, settle existing debt first and credit only the remainder, while recording both effects.
- Use a caller-generated transfer ID with a deterministic idempotency document so retries cannot execute a second transfer.
- Record paired immutable ledger entries (debit for admin and credit/settlement for customer) linked by the same transfer ID. Do not treat a client-generated ID alone as authorization.
- Tighten Firestore rules so the two wallet mutations and both ledger entries are accepted only as one consistent atomic transfer. Rules must verify the actor, both wallet before/after deltas, matching transfer IDs/currency/amount, and absence of an existing idempotency record.
- Preserve existing wallet configuration edits only if they leave balances, debts, and reserved balances unchanged; explicitly review every existing admin wallet workflow before tightening rules so unrelated functionality is not broken.
- Do not allow admin profile documents to grant themselves the admin role through client writes.
- Keep all other purchase, deposit, supplier, and order workflows unchanged.

## Mandatory emulator test matrix

1. Valid transfer debits admin and credits customer exactly.
2. Insufficient admin balance is rejected with neither wallet nor ledger changed.
3. Reserved admin funds cannot be transferred.
4. Customer cannot initiate or forge a transfer.
5. Non-admin cannot transfer.
6. Admin cannot increase a customer wallet without a matching admin debit.
7. Admin cannot debit another admin or another customer's wallet.
8. Self-transfer is rejected.
9. Missing target user/wallet is rejected (or wallet creation follows a separately reviewed, safe policy).
10. Duplicate transfer ID/retry is rejected without a second debit/credit.
11. Concurrent transfers cannot overdraw the admin wallet.
12. Invalid amount, currency, negative balance, oversized amount, and malformed maps are rejected.
13. Postpaid customer debt is reduced first and only the remainder becomes available balance.
14. Existing owner reservation rules and ordinary customer wallet reads continue to pass.
15. Existing order/deposit rules tests continue to pass.

## Execution boundary

This branch is isolated from `main`. No production Firestore data, production rules, Hosting deployment, billing settings, or Cloud Functions were changed as part of this audit. Do not merge or deploy until the complete emulator suite and regression suite pass.


## Additional regression findings (reviewed after the initial plan)

6. The same admin wallet edit path is also used to change customer wallet configuration (prepaid/postpaid type and credit limit). This must remain possible without granting that path permission to change balances, debts, or reserved funds.
7. Existing order finalization is a separate financial workflow: an administrator completes/rejects an order and the same transaction captures/releases the customer's reservation and settles the wallet. A blanket rule that only allows wallet changes for the new admin transfer would break order completion/refunds. The tightened rules must explicitly preserve only the exact wallet deltas justified by the linked processing order and its terminal status.
8. Customer order reservation is already a customer-owned atomic operation guarded by `validOwnerWalletReservation(uid)`; it must remain unchanged and continue to pass emulator regression tests.
9. The current wallet transaction ledger is append-only, but the rules currently authorize admin-created ledger rows without proving the corresponding wallet delta. The new rules need narrowly defined ledger variants for transfer debit/credit, while preserving existing order settlement/deposit ledger shapes only when linked to their matching validated operation.
10. The existing UI reads the administrator's own wallet only when the customer wallet page is active, while the admin wallet management view subscribes to the selected customer's wallet. The transfer UI must obtain the signed-in administrator wallet independently and must never use the selected customer's wallet state as the source balance.

## Implementation status

- Audit and design notes committed to this isolated branch.
- No production code or Firestore rules have been changed yet.
- No emulator tests have been executed yet. The available GitHub connector can inspect and edit repository files but does not provide a local Windows emulator shell. The Remote Desktop Commander quota for the linked development PC is nearly exhausted, so it has deliberately not been consumed for a local test run.
- Consequently, this work is not yet an implemented or tested transfer feature. It must not be merged or deployed in this state.

## Security decision

Do not implement this as a simple client-side pair of balance writes under the existing broad `isAdmin()` wallet rule. That would appear to work but would leave admins able to mint value through direct Firestore writes. The implementation is acceptable only after Firestore rules validate the complete atomic transfer and preserve the existing reservation/order-settlement paths. If those constraints cannot be expressed and tested safely in Firestore Security Rules, stop and report the limitation rather than silently weakening the rules or introducing Cloud Functions.


## Cloud-only development constraint (confirmed)

The user requested that all further development remain on the cloud GitHub branch so the nearly exhausted local development-computer quota is preserved. Do not use Remote Desktop Commander or the local Windows environment for this work unless the user later explicitly chooses to spend the remaining local quota.

A GitHub Actions workflow was added at `.github/workflows/wallet-transfer-emulator.yml` (commit `42fd3aa894f4672ae185c13fa4db955bce4b09c9`) to run the Firestore rules suite on a GitHub-hosted runner. Its first run and retry both ended in failure before any job steps were reported; the GitHub connector returned no step list or downloadable job logs (404 for the logs artifact). Therefore this does not establish that the emulator or rules tests ran, and no test result may be claimed. Investigate the Actions runner/workflow failure before relying on cloud emulator validation.

Cloud-only work can continue with repository review and isolated branch edits. Do not merge the branch or deploy Firestore rules/Hosting to production. Local emulator testing remains deferred until the user chooses to use the local environment.


## Implementation progress (cloud branch)

The branch now contains an initial implementation of the transfer path:

- Reused the existing admin wallet-management form and handler; the former direct client-side admin_credit behavior in that form is replaced with an admin-to-customer transfer.
- The transaction reads both profiles and both wallets before writing. It requires an existing admin source wallet, a customer target profile, a positive supported-currency amount, and sufficient source balance after reserved funds are excluded.
- It debits the admin wallet and credits the customer wallet in one Firestore transaction. For postpaid customers, the transfer pays down debt first and credits only the remainder.
- It writes paired immutable ledger entries and an immutable walletTransfers/{transferId} audit document. The source ledger amount is negative; the customer ledger amount is positive.
- Firestore wallet writes were narrowed: administrators can no longer freely overwrite balances. Wallet settings updates must leave balances, debts, and reservations unchanged; balance changes must match an atomic transfer or a terminal order settlement. New wallet documents must start at zero unless created as the target of a validated transfer.
- Existing order settlement now writes a lastSettlementOrderId audit marker so the tightened rules can validate the wallet patch against the matching processing order. Owner reservation behavior remains separately authorized.
- Added emulator test cases for direct-balance-mint denial, successful transfer including postpaid debt payment, customer-forged transfer denial, and transfer immutability. Updated the existing settlement test and wallet-creation expectations for the stricter rules.

### Validation status

These are committed source changes only. The Firestore Emulator suite and TypeScript/Vite build have NOT been run in this cloud-only pass. GitHub Actions was skipped per the user's instruction after its earlier runs failed before producing usable job logs. Do not treat the code or rules as production-ready until the emulator suite and build have actually passed. No merge to main, Firebase deployment, Cloud Functions change, or billing change has been made.

- Extended the transfer emulator test to attempt transferring more than the admin's unreserved balance; the expected result is a fully rejected transaction with the original source balance and reservation unchanged.
