"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { extractAlayhamBalance } = require("../alayham-balance.cjs");

test("reads numeric balance as a decimal string", () => {
  assert.equal(extractAlayhamBalance({ balance: 125.75 }), "125.75");
});

test("reads nested string balance and ignores unrelated fields", () => {
  assert.equal(extractAlayhamBalance({ data: { user: { balance: "1,250.50 TRY" } } }), "1250.50");
});

test("reads an amount object without converting its decimal precision", () => {
  assert.equal(extractAlayhamBalance({ profile: { balance: { amount: "75.250000000000000001" } } }), "75.250000000000000001");
});

test("preserves long supplier balance decimals", () => {
  assert.equal(extractAlayhamBalance({ available_balance: "0.0054773158678800005" }), "0.0054773158678800005");
});

test("returns null rather than guessing when the balance is absent or invalid", () => {
  assert.equal(extractAlayhamBalance({ data: { credit: 100, currency: "TRY" } }), null);
  assert.equal(extractAlayhamBalance({ balance: "unknown" }), null);
});
