const test = require("node:test");
const assert = require("node:assert/strict");
const { calculateAvailableWalletAmounts } = require("../lib/wallet-accounting.js");

test("subtracts reserved balances independently for each currency", () => {
  assert.deepEqual(
    calculateAvailableWalletAmounts({
      balances: { TRY: 100, USD: 12.5, SYP: 9000 },
      reservedBalances: { TRY: 25, USD: 2.5, SYP: 1000 }
    }),
    { TRY: 75, USD: 10, SYP: 8000 }
  );
});

test("uses the full current balance when no reservation exists", () => {
  assert.deepEqual(
    calculateAvailableWalletAmounts({ balances: { TRY: 10, USD: 2, SYP: 30 } }),
    { TRY: 10, USD: 2, SYP: 30 }
  );
});

test("never turns negative or invalid balances into positive available credit", () => {
  assert.deepEqual(
    calculateAvailableWalletAmounts({
      balances: { TRY: 5, USD: "not-a-number", SYP: -20 },
      reservedBalances: { TRY: 9, USD: -2, SYP: 0 }
    }),
    { TRY: 0, USD: 0, SYP: 0 }
  );
});

test("excludes archived wallets from active customer totals", () => {
  assert.deepEqual(
    calculateAvailableWalletAmounts({ accountDeleted: true, balances: { TRY: 500, USD: 50, SYP: 5000 } }),
    { TRY: 0, USD: 0, SYP: 0 }
  );
});
