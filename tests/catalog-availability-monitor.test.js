"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { planApprovedCatalogAvailabilityUpdate } = require("../catalog-availability-monitor");
const { buildApprovedCatalogSnapshot } = require("../approved-catalog");
const { validateCatalogPayload } = require("../catalog-validation");

function product(id, extra = {}) {
  return {
    id, providerProductId: id, name: "Service " + id, nameAr: "", category: "Chat",
    storeCategory: "Chat", imageUrl: "", supplierPrice: "10.0000", basePrice: null,
    currency: "TRY", customerPrice: 12.5, profitPercent: 25, available: true,
    productType: "package", parentId: "", params: [], qtyValues: null, ...extra
  };
}
function catalog(products) {
  return { schemaVersion: 1, provider: "alayhamcell", pricing: { mode: "per_product", globalProfitPercent: 20 }, products };
}

test("explicit unavailable and recovered states update only supplier availability", () => {
  const original = catalog([product("101"), product("102", { supplierAvailable: false })]);
  const stopped = planApprovedCatalogAvailabilityUpdate(original, [
    { id: "101", available: false }, { id: "102", available: true }
  ]);
  assert.deepEqual(stopped.unavailable.map(x => x.id), ["101"]);
  assert.deepEqual(stopped.recovered.map(x => x.id), ["102"]);
  assert.equal(stopped.payload.products[0].supplierAvailable, false);
  assert.equal(stopped.payload.products[1].supplierAvailable, true);
  for (const field of ["supplierPrice", "customerPrice", "profitPercent", "name", "params"]) {
    assert.deepEqual(stopped.payload.products[0][field], original.products[0][field]);
  }
  assert.equal(validateCatalogPayload("approved", stopped.payload), true);
  const snapshot = buildApprovedCatalogSnapshot(stopped.payload);
  assert.equal(snapshot.services[0].publicService.catalogVisible, false);
  assert.equal(snapshot.services[0].publicService.enabled, false);
  assert.equal(snapshot.services[1].publicService.catalogVisible, true);
  assert.equal(snapshot.services[1].publicService.enabled, true);
});

test("missing rows, unknown availability and partial feeds never change service state", () => {
  const original = catalog([product("101"), product("102"), product("103", { supplierAvailable: false })]);
  const result = planApprovedCatalogAvailabilityUpdate(original, [
    { id: "101", price: "1.00" },
    { id: "102", available: "maybe" }
  ]);
  assert.equal(result.changed, false);
  assert.equal(result.payload.products[0].supplierAvailable, undefined);
  assert.equal(result.payload.products[1].supplierAvailable, undefined);
  assert.equal(result.payload.products[2].supplierAvailable, false);
});

test("duplicate supplier rows are ambiguous and are ignored safely", () => {
  const original = catalog([product("101")]);
  const result = planApprovedCatalogAvailabilityUpdate(original, [
    { id: "101", available: false }, { id: "101", available: true }
  ]);
  assert.equal(result.changed, false);
  assert.equal(result.payload.products[0].supplierAvailable, undefined);
});

test("does not mutate the source catalog", () => {
  const original = catalog([product("101")]);
  const before = JSON.stringify(original);
  planApprovedCatalogAvailabilityUpdate(original, [{ id: "101", available: false }]);
  assert.equal(JSON.stringify(original), before);
});
