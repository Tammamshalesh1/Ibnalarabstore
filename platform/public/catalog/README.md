# Static approved AlayhamCell catalog

This file is the public, static source of truth for supplier products approved for display in the storefront.

## Safety contract

- An empty `products` array means no supplier products are approved for customers.
- Supplier catalog responses and unreviewed products must never be copied here automatically.
- Each product must be explicitly selected by an administrator and assigned a manual selling price before being added.
- All prices use TRY unless a future schema version explicitly supports another currency.
- This file is served as a static asset. Reading it must not call Firestore, Firebase listeners, supplier synchronization, or supplier order APIs.
- Updating this file requires a reviewed Git change and a normal frontend deployment; it does not itself write to Firestore.

## Product fields

Each approved product should include:
- `id`: stable local product identifier.
- `providerProductId`: supplier's product identifier.
- `name`: customer-facing Arabic name.
- `category`: customer-facing store category.
- `sellingPrice`: manually entered positive TRY amount.
- `currency`: `TRY`.
- `imageUrl`: optional HTTPS image URL.
- `productType`, `params`, `qtyValues`: supplier fulfillment metadata needed by the order flow.
- `enabled`: boolean; only `true` products may be displayed.
- `approvedAt`: ISO-8601 approval timestamp.

Do not put supplier credentials, customer data, account balances, or order data in this file.
