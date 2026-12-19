"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { parseSupplierJson } = require("../supplier-json.cjs");

test("preserves long unquoted supplier price decimals as exact strings", () => {
  const parsed = parseSupplierJson('{"products":[{"id":"1","price":0.005477315912345678901234,"supplier_price":1.23000000000000000001}]}');
  assert.equal(parsed.products[0].price, "0.005477315912345678901234");
  assert.equal(parsed.products[0].supplier_price, "1.23000000000000000001");
});

test("leaves unrelated numeric fields numeric and quoted prices unchanged", () => {
  const parsed = parseSupplierJson('{"balance":100.25,"price":"0.0054773159","quantity":100000}');
  assert.equal(parsed.balance, 100.25);
  assert.equal(parsed.price, "0.0054773159");
  assert.equal(parsed.quantity, 100000);
});

test("rejects malformed JSON rather than returning a partial supplier response", () => {
  assert.throws(() => parseSupplierJson('{"price":0.1,}'));
});
