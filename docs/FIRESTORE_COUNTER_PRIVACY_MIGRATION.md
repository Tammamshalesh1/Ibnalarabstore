# Firestore counter privacy migration

The Firestore rules now allow a signed-in customer to read a counter document only when it contains the public numeric fields `value` and optional `updatedAt`. Admins can still read counter documents. Collection listing remains denied.

Older counter documents may still contain `lastDocumentId`. That identifier now belongs in the admin-only `counterMetadata/{counterId}` document. The rules change deliberately blocks customer reads of any counter document that still contains the legacy field.

## Before deploying the updated Firestore rules

In Firebase Console for project `ibnalarabstore-d92cf`, inspect only these three documents:

- `counters/accounts`
- `counters/deposits`
- `counters/orders`

If a document contains `lastDocumentId`, remove only that field. Preserve `value` and any other non-sensitive operational fields permitted by the rules. Do not delete the counter document and do not reset its numeric value. The corresponding identifier must remain in `counterMetadata/{counterId}.lastDocumentId`.

This is a one-time, three-document metadata cleanup. It is not performed by this code change or by CI. Do not deploy the new rules until the cleanup is complete; otherwise account-number allocation or order/deposit numbering may be blocked for customers whose transaction reads a legacy counter document.

No production Firestore reads, writes, deletes, or rule deployments were performed while preparing this change.
