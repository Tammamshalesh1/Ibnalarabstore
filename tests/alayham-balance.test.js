"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { extractAlayhamBalance, extractAlayhamAccountName } = require("../alayham-balance.cjs");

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

test("extracts supplier account name from common profile fields", () => {
  assert.equal(extractAlayhamAccountName({ data: { user: { username: "supplier-user" } } }), "supplier-user");
  assert.equal(extractAlayhamAccountName({ profile: { full_name: "Alayham Account" } }), "Alayham Account");
});

test("extracts supplier account name from username aliases and scalar identity fields", () => {
  assert.equal(extractAlayhamAccountName({ data: { user_name: "my-alayham-login", balance: 328.362 } }), "my-alayham-login");
  assert.equal(extractAlayhamAccountName({ profile: { login: "account-login" } }), "account-login");
  assert.equal(extractAlayhamAccountName({ data: { account: "account-handle" } }), "account-handle");
});

test("prefers an explicit account name over email or generic identity fields", () => {
  assert.equal(extractAlayhamAccountName({ email: "account@example.com", user: "login-id", data: { account_name: "My Alayham Account" } }), "My Alayham Account");
});

test("does not invent an account name when the profile has no name field", () => {
  assert.equal(extractAlayhamAccountName({ data: { balance: 12, email: "account@example.com" } }), null);
});
