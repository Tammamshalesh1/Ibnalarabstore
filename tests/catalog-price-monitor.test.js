"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { planApprovedCatalogPriceUpdate } = require("../catalog-price-monitor");
const { buildApprovedCatalogSnapshot } = require("../approved-catalog");

const price = (cost, percent) => Math.round(cost * (1 + percent / 100) * 1e6) / 1e6;
function catalog(products) {
  return { schemaVersion: 1, provider: "alayhamcell", pricing: { mode: "per_product", globalProfitPercent: 20 }, products };
}
function product(id, supplierPrice, profitPercent = 20, extra = {}) {
  return {
    id, providerProductId: id, name: "Service " + id, nameAr: "", category: "Chat",
    storeCategory: "Chat", imageUrl: "", supplierPrice, basePrice: null, currency: "TRY",
    customerPrice: price(supplierPrice, profitPercent), profitPercent, available: true,
    productType: "package", parentId: "", params: [], qtyValues: null, ...extra
  };
}
const calculate = (cost, percent) => price(cost, percent);
function plan(products, live) {
  return planApprovedCatalogPriceUpdate(catalog(products), live, calculate);
}

test("price changes are first marked pending, then repriced using the existing margin", () => {
  const result = plan([product("101", 10, 25)], [{ id: "101", price: 12, available: true }]);
  assert.equal(result.pendingPayload.products[0].pricePending, true);
  assert.equal(result.finalPayload.products[0].supplierPrice, 12);
  assert.equal(result.finalPayload.products[0].customerPrice, 15);
  assert.equal(result.finalPayload.products[0].profitPercent, 25);
  assert.equal(result.finalPayload.products[0].pricePending, false);
  assert.equal(result.changes.length, 1);
  assert.equal(result.changes[0].oldSupplierPrice, 10);
  assert.equal(result.changes[0].newSupplierPrice, 12);
});

test("only changed products are marked pending and updated", () => {
  const result = plan([product("101", 10), product("102", 5)], [
    { id: "101", price: 11, available: true }, { id: "102", price: 5, available: true }
  ]);
  assert.equal(result.pendingPayload.products[0].pricePending, true);
  assert.equal(result.pendingPayload.products[1].pricePending, undefined);
  assert.equal(result.changes.length, 1);
});

test("unavailable and invalid-price products remain pending without exposing a stale price as ready", () => {
  const result = plan([product("101", 10), product("102", 5)], [
    { id: "101", price: 11, available: false }, { id: "102", price: 0, available: true }
  ]);
  assert.equal(result.pendingPayload.products[0].pricePending, true);
  assert.equal(result.pendingPayload.products[1].pricePending, true);
  assert.equal(result.finalPayload.products[0].pricePending, true);
  assert.equal(result.finalPayload.products[1].pricePending, true);
  assert.equal(result.remainingPending.length, 2);
});

test("previously pending service becomes ready when supplier price is valid again", () => {
  const result = plan([product("101", 10, 20, { pricePending: true })], [
    { id: "101", price: 12, available: true }
  ]);
  assert.equal(result.finalPayload.products[0].pricePending, false);
  assert.equal(result.finalPayload.products[0].supplierPrice, 12);
  assert.equal(result.changes.length, 1);
  assert.equal(result.recovered.length, 0);
});

test("previously pending service is recovered when its price did not change", () => {
  const result = plan([product("101", 10, 20, { pricePending: true })], [
    { id: "101", price: 10, available: true }
  ]);
  assert.equal(result.finalPayload.products[0].pricePending, false);
  assert.equal(result.changes.length, 0);
  assert.equal(result.recovered.length, 1);
});

test("missing approved products are suspended safely until the supplier confirms their price", () => {
  const result = plan([product("101", 10)], []);
  assert.equal(result.pendingChanged, true);
  assert.equal(result.pendingPayload.products[0].pricePending, true);
  assert.equal(result.finalPayload.products[0].pricePending, true);
  assert.equal(result.newlyPending[0].reason, "missing_from_supplier_feed");
  assert.equal(result.finalPayload.products[0].supplierPrice, 10);
});

test("pending price is hidden from catalog and cannot be ordered", () => {
  const payload = catalog([product("101", 10, 20, { pricePending: true })]);
  const snapshot = buildApprovedCatalogSnapshot(payload);
  const entry = snapshot.services[0];
  assert.equal(entry.publicService.catalogVisible, false);
  assert.equal(entry.publicService.pricePending, true);
  assert.equal(entry.publicService.supplierPriceReady, false);
  assert.equal(entry.publicService.enabled, false);
  assert.equal(entry.privateService.supplierOrderable, false);
});


test("supplier price monitor preserves all supplier decimal places", async () => {
  const { calculateCatalogPrice } = await import("../shared/pricing-core.mjs");
  const exactPrice = "0.0054773159";
  const result = planApprovedCatalogPriceUpdate(
    catalog([product("precision", 0.005477, 0, { customerPrice: 0.005477 })]),
    [{ id: "precision", price: exactPrice, available: true }],
    calculateCatalogPrice
  );
  assert.equal(result.finalPayload.products[0].supplierPrice, exactPrice);
  assert.equal(result.finalPayload.products[0].customerPrice, calculateCatalogPrice(exactPrice, 0));
  assert.equal(result.finalPayload.products[0].customerPrice, 0.0054773159);
});


test("explicit unavailable supplier status suspends an approved service", () => {
  const result = plan([product("status-101", 10)], [
    { id: "status-101", price: 10, status: "unavailable" }
  ]);
  assert.equal(result.pendingPayload.products[0].pricePending, true);
  assert.equal(result.newlyPending[0].reason, "supplier_unavailable");
});

test("unknown supplier availability is treated as unavailable until confirmed", () => {
  const result = plan([product("unknown-101", 10)], [
    { id: "unknown-101", price: 10 }
  ]);
  assert.equal(result.pendingPayload.products[0].pricePending, true);
  assert.equal(result.newlyPending[0].reason, "supplier_unavailable");
});

test("unavailable service is hidden from customers and automatically visible again after recovery", () => {
  const suspended = plan([product("recover-101", 10)], [
    { id: "recover-101", price: 10, available: false }
  ]);
  const suspendedSnapshot = buildApprovedCatalogSnapshot(suspended.finalPayload);
  assert.equal(suspendedSnapshot.services[0].publicService.catalogVisible, false);
  assert.equal(suspendedSnapshot.services[0].publicService.enabled, false);

  const recovered = plan(suspended.finalPayload.products, [
    { id: "recover-101", price: 10, available: true }
  ]);
  const recoveredSnapshot = buildApprovedCatalogSnapshot(recovered.finalPayload);
  assert.equal(recovered.finalPayload.products[0].pricePending, false);
  assert.equal(recoveredSnapshot.services[0].publicService.catalogVisible, true);
  assert.equal(recoveredSnapshot.services[0].publicService.enabled, true);
});
