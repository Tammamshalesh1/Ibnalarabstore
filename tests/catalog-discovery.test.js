"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { findNewSupplierProducts, findSupplierPriceChanges, supplierProductId } = require("../catalog-discovery");

test("detects only supplier IDs absent from the approved allowlist", () => {
  const approved = [{ id: "101", providerProductId: "101" }, { id: "102", providerProductId: "102" }];
  const live = [{ id: "101", name: "Existing" }, { id: "103", name: "New" }, { id: "104", name: "Another new" }];
  assert.deepEqual(findNewSupplierProducts(approved, live).map(item => item.id), ["103", "104"]);
});

test("uses stable provider IDs and never product names for matching", () => {
  const approved = [{ id: "10", name: "Same name" }];
  const live = [{ id: "20", name: "Same name" }];
  assert.deepEqual(findNewSupplierProducts(approved, live).map(item => item.id), ["20"]);
});

test("supports alternate supplier ID fields and deduplicates live rows", () => {
  assert.equal(supplierProductId({ provider_product_id: 7 }), "7");
  assert.equal(supplierProductId({ providerProductId: "", id: "24" }), "24");
  const live = [{ product_id: "22", name: "First" }, { id: "22", name: "Duplicate row" }, { sku: "23", name: "Second" }];
  assert.deepEqual(findNewSupplierProducts([], live).map(supplierProductId), ["22", "23"]);
});

test("ignores rows without a stable provider ID", () => {
  assert.deepEqual(findNewSupplierProducts([], [{ name: "No ID" }, null, { id: "" }]), []);
});

test("does not mutate either input list", () => {
  const approved = [{ id: "1" }];
  const live = [{ id: "2" }];
  const beforeApproved = JSON.stringify(approved);
  const beforeLive = JSON.stringify(live);
  findNewSupplierProducts(approved, live);
  assert.equal(JSON.stringify(approved), beforeApproved);
  assert.equal(JSON.stringify(live), beforeLive);
});

test("reports changed prices separately for the same approved supplier ID", () => {
  const approved = [
    { providerProductId: "31", id: "31", name: "Same product", supplierPrice: 2.5 },
    { providerProductId: "32", id: "32", name: "No price change", supplierPrice: 4 },
    { providerProductId: "33", id: "33", name: "Missing live price", supplierPrice: 1 }
  ];
  const live = [
    { id: "31", name: "Same product", price: 3.25 },
    { id: "32", name: "No price change", price: 4.0000001 },
    { id: "33", name: "Missing live price", price: 0 },
    { id: "34", name: "A genuinely new product", price: 9 }
  ];
  assert.deepEqual(findSupplierPriceChanges(approved, live), [
    { id: "31", name: "Same product", oldSupplierPrice: 2.5, newSupplierPrice: 3.25, currency: "TRY" },
    { id: "32", name: "No price change", oldSupplierPrice: 4, newSupplierPrice: 4.0000001, currency: "TRY" }
  ]);
  assert.deepEqual(findNewSupplierProducts(approved, live).map(item => item.id), ["34"]);
});

test("does not report invalid prices or mutate price comparison inputs", () => {
  const approved = [{ id: "1", supplierPrice: 2 }];
  const live = [{ id: "1", price: "not-a-price" }];
  const beforeApproved = JSON.stringify(approved);
  const beforeLive = JSON.stringify(live);
  assert.deepEqual(findSupplierPriceChanges(approved, live), []);
  assert.equal(JSON.stringify(approved), beforeApproved);
  assert.equal(JSON.stringify(live), beforeLive);
});
