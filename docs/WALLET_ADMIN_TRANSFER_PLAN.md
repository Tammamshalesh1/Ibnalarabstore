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
