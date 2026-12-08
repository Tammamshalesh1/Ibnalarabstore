# Static approved AlayhamCell catalog

This file is the public, static source of truth for supplier products explicitly approved for display in the storefront.

## Approval and safety contract

- An empty `products` array means no supplier products are approved for customers.
- Supplier catalog responses and unreviewed products must never be copied here automatically.
- Each product must be explicitly selected and approved by an administrator before being added.
- The supplier's currency is stored on each product in `currency`, exactly as returned by AlayhamCell. Never force one currency across the catalog and never convert currencies automatically.
- The supplier's returned price is stored unchanged in `supplierPrice`. The customer price is calculated using the selected profit-margin mode below, in that same product currency.
- A change in the supplier's price or currency must not silently change an already approved product. It requires administrator review and an approved catalog update.
- This file is served as a static asset. Reading it must not call Firestore, Firebase listeners, supplier synchronization, or supplier order APIs.
- Updating this file requires a reviewed Git change and a normal frontend deployment; it does not itself write to Firestore.

## Profit-margin settings

The administrator must be able to choose one of two modes:

1. **One margin for all approved products** (`pricing.mode = "global"`): enter `pricing.globalProfitPercent`; this percentage applies to every approved product.
2. **A separate margin for each product** (`pricing.mode = "per_product"`): enter `profitPercent` on each product; that product's percentage applies only to it.

The customer price is calculated as:

`customerPrice = supplierPrice * (1 + profitPercent / 100)`

- In global mode, use `pricing.globalProfitPercent`.
- In per-product mode, use that product's `profitPercent`.
- The margin is applied without changing the currency. For example, a USD product remains USD after the margin is applied.
- Do not apply both margins. Exactly one mode is active at a time.
- A missing or invalid percentage must block approval/publication rather than silently assuming a margin.
- Do not change the supplier's original `supplierPrice` or `currency`; calculate the customer-facing price separately.

## Product fields

Each approved product should include:
- `id`: stable local product identifier.
- `providerProductId`: supplier's product identifier.
- `name`: customer-facing Arabic name.
- `category`: customer-facing store category.
- `supplierPrice`: positive price exactly as returned by the supplier.
- `currency`: the currency code returned by the supplier for this product, unchanged.
- `profitPercent`: required only when `pricing.mode` is `per_product`.
- `imageUrl`: optional HTTPS image URL.
- `productType`, `params`, `qtyValues`: supplier fulfillment metadata needed by the order flow.
- `enabled`: boolean; only `true` products may be displayed.
- `approvedAt`: ISO-8601 approval timestamp.

Do not put supplier credentials, customer data, account balances, or order data in this file.
