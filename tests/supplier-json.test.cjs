"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { parseSupplierJson } = require("../supplier-json.cjs");

test("preserves long unquoted supplier price and balance decimals as exact strings", () => {
  const parsed = parseSupplierJson('{"products":[{"id":"1","price":0.005477315912345678901234,"supplier_price":1.23000000000000000001}],"available_balance":0.0054773158678800005}');
  assert.equal(parsed.products[0].price, "0.005477315912345678901234");
  assert.equal(parsed.products[0].supplier_price, "1.23000000000000000001");
  assert.equal(parsed.available_balance, "0.0054773158678800005");
});

test("leaves unrelated numeric fields numeric and quoted decimals unchanged", () => {
  const parsed = parseSupplierJson('{"quantity":100000,"price":"0.0054773159","balance":"75.250000000000000001"}');
  assert.equal(parsed.quantity, 100000);
  assert.equal(parsed.price, "0.0054773159");
  assert.equal(parsed.balance, "75.250000000000000001");
});

test("rejects malformed JSON rather than returning a partial supplier response", () => {
  assert.throws(() => parseSupplierJson('{"price":0.1,}'));
});
