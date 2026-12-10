"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { extractAlayhamBalance } = require("../alayham-balance.cjs");

test("reads numeric balance from the supplier profile", () => {
  assert.equal(extractAlayhamBalance({ balance: 125.75 }), 125.75);
});

test("reads nested string balance and ignores unrelated fields", () => {
  assert.equal(extractAlayhamBalance({ data: { user: { balance: "1,250.50 TRY" } } }), 1250.5);
});

test("reads an amount object", () => {
  assert.equal(extractAlayhamBalance({ profile: { balance: { amount: "75.25" } } }), 75.25);
});

test("returns null rather than guessing when the balance is absent or invalid", () => {
  assert.equal(extractAlayhamBalance({ data: { credit: 100, currency: "TRY" } }), null);
  assert.equal(extractAlayhamBalance({ balance: "unknown" }), null);
});
