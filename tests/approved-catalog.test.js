"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { buildApprovedCatalogSnapshot, stableServiceId } = require("../approved-catalog");

function approvedPayload(overrides = {}) {
  const product = {
    id: "provider-item-77",
    providerProductId: "provider-item-77",
    name: "Game credits",
    nameAr: "",
    category: "Games",
    imageUrl: "https://example.com/game.png",
    supplierPrice: 100,
    currency: "TRY",
    customerPrice: 120,
    profitPercent: 20,
    available: true,
    productType: "package",
    parentId: "",
    params: ["Player ID"],
    qtyValues: [1, 2, 5]
  };
  return {
    schemaVersion: 1,
    provider: "alayhamcell",
    updatedAt: "2026-12-09T20:00:00.000Z",
    pricing: { mode: "global", globalProfitPercent: 20 },
    products: [{ ...product, ...overrides }]
  };
}

test("maps an approved product to a stable collision-resistant internal ID", () => {
  const first = buildApprovedCatalogSnapshot(approvedPayload());
  const second = buildApprovedCatalogSnapshot(approvedPayload());
  assert.equal(first.services[0].id, second.services[0].id);
  assert.equal(first.services[0].id, stableServiceId("provider-item-77"));
  assert.match(first.services[0].id, /^alayham_[a-f0-9]{64}$/);
});
test("keeps supplier cost and provider product ID server-side only", () => {
  const item = buildApprovedCatalogSnapshot(approvedPayload()).services[0];
  assert.equal(item.privateService.supplierProductId, "provider-item-77");
  assert.equal(item.privateService.supplierPrice, 100);
  assert.equal(item.publicService.price, 120);
  assert.equal(item.publicService.currency, "TRY");
  assert.equal("supplierProductId" in item.publicService, false);
  assert.equal("supplierPrice" in item.publicService, false);
});
test("maps MTN supplier category to customer-facing telecom category", () => {
  const item = buildApprovedCatalogSnapshot(approvedPayload({ category: "باقات MTN تحويل مباشر" })).services[0];
  assert.equal(item.privateService.category, "باقات MTN تحويل مباشر");
  assert.equal(item.publicService.storeCategory, "الاتصالات وشحن الرصيد");
});
test("maps Syriatel supplier category to customer-facing telecom category", () => {
  const item = buildApprovedCatalogSnapshot(approvedPayload({ category: "باقات سيريتل تحويل مباشر" })).services[0];
  assert.equal(item.publicService.storeCategory, "الاتصالات وشحن الرصيد");
});
test("maps chat programs to customer-facing chat category", () => {
  const item = buildApprovedCatalogSnapshot(approvedPayload({ category: "برامج الدردشة" })).services[0];
  assert.equal(item.publicService.storeCategory, "تطبيقات الدردشة");
});
test("enables specificPackage products when supplier quantity choices are numeric and validated", () => {
  const item = buildApprovedCatalogSnapshot(approvedPayload({ productType: "specificPackage", qtyValues: ["230", "1018"] })).services[0];
  assert.equal(item.publicService.catalogVisible, true);
  assert.equal(item.publicService.enabled, true);
  assert.equal(item.privateService.supplierOrderable, true);
  assert.equal(item.privateService.supplierStatus, "available");
  assert.deepEqual(item.publicService.supplierQtyValues, ["230", "1018"]);
});
test("keeps fixed package products orderable", () => {
  const item = buildApprovedCatalogSnapshot(approvedPayload({ productType: "package" })).services[0];
  assert.equal(item.publicService.enabled, true);
  assert.equal(item.privateService.supplierOrderable, true);
});
test("keeps supplier-unavailable approved products visible in the private file but disabled for purchase", () => {
  const item = buildApprovedCatalogSnapshot(approvedPayload({ available: false })).services[0];
  assert.equal(item.publicService.enabled, false);
  assert.equal(item.privateService.supplierAvailable, false);
  assert.equal(item.privateService.supplierUnavailable, true);
  assert.equal(item.privateService.supplierOrderable, false);
});

test("enables amount products as custom-amount orders with supplier bounds", () => {
  const payload = approvedPayload({ productType: "amount", qtyValues: { min: 1000, max: 500000, step: 1 } });
  const item = buildApprovedCatalogSnapshot(payload).services[0];
  assert.equal(item.privateService.packageQuantity, 1);
  assert.equal(item.privateService.allowCustomAmount, true);
  assert.equal(item.privateService.minimumOrderAmount, 1000);
  assert.equal(item.privateService.enabled, true);
  assert.equal(item.privateService.supplierOrderable, true);
  assert.equal(item.privateService.supplierStatus, "available");
  assert.equal(item.publicService.enabled, true);
  assert.equal(item.publicService.allowCustomAmount, true);
  assert.deepEqual(item.privateService.supplierQtyValues, { min: 1000, max: 500000, step: 1 });
});
test("keeps specificPackage disabled when its supplier quantity structure cannot be safely mapped", () => {
  const item = buildApprovedCatalogSnapshot(approvedPayload({ productType: "specificPackage", qtyValues: [{ id: "a", value: 230 }] })).services[0];
  assert.equal(item.privateService.supplierOrderable, false);
  assert.equal(item.privateService.enabled, false);
});
test("rejects amount products with invalid quantity bounds at catalog validation", () => {
  const payload = approvedPayload({ productType: "amount", qtyValues: { min: 0, max: 500000 } });
  assert.throws(() => buildApprovedCatalogSnapshot(payload), /failed server-side validation/);
});
test("maps specific package input schema without exposing raw supplier data", () => {
  const payload = approvedPayload({ productType: "specificPackage", params: { player_id: "Player ID", region: "Region" } });
  const item = buildApprovedCatalogSnapshot(payload).services[0];
  assert.deepEqual(item.privateService.supplierParams, ["player_id", "region"]);
  assert.deepEqual(item.publicService.supplierParams, ["player_id", "region"]);
  assert.equal("raw" in item.publicService, false);
  assert.equal("providerProductId" in item.publicService, false);
});
test("rejects invalid approved catalogs rather than mapping them", () => {
  const payload = approvedPayload({ currency: "USD" });
  assert.throws(() => buildApprovedCatalogSnapshot(payload), /failed server-side validation/);
});
