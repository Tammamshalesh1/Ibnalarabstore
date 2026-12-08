# Static approved AlayhamCell catalog

This file is the public, static source of truth for supplier products approved for display in the storefront.

## Safety contract

- An empty `products` array means no supplier products are approved for customers.
- Supplier catalog responses and unreviewed products must never be copied here automatically.
- Each product must be explicitly selected by an administrator before being added.
- The customer-facing price must be copied from the supplier's returned product price (`supplierPrice`) without adding a markup or profit margin. Keep the supplier-provided currency (`currency`) unchanged; do not assume TRY or convert currencies automatically.
- All prices use TRY unless a future schema version explicitly supports another currency.
- This file is served as a static asset. Reading it must not call Firestore, Firebase listeners, supplier synchronization, or supplier order APIs.
- Updating this file requires a reviewed Git change and a normal frontend deployment; it does not itself write to Firestore.

## Product fields

Each approved product should include:
- `id`: stable local product identifier.
- `providerProductId`: supplier's product identifier.
- `name`: customer-facing Arabic name.
- `category`: customer-facing store category.
- `supplierPrice`: positive price exactly as returned by the supplier; this is also the customer-facing price unless a later, separately approved pricing policy says otherwise.
- `currency`: the supplier-provided currency code, unchanged.
- `imageUrl`: optional HTTPS image URL.
- `productType`, `params`, `qtyValues`: supplier fulfillment metadata needed by the order flow.
- `enabled`: boolean; only `true` products may be displayed.
- `approvedAt`: ISO-8601 approval timestamp.

Do not put supplier credentials, customer data, account balances, or order data in this file.
