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

test("supports an intentionally empty approved storefront catalog", () => {
  const snapshot = buildApprovedCatalogSnapshot({ ...approvedPayload(), products: [] });
  assert.deepEqual(snapshot.services, []);
  assert.match(snapshot.revision, /^[a-f0-9]{64}$/);
});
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
test("preserves the supplier category exactly without translation or remapping", () => {
  const category = "تصنيف المورد الأصلي / Chat Services";
  const item = buildApprovedCatalogSnapshot(approvedPayload({ category, name: "Unrelated product name" })).services[0];
  assert.equal(item.privateService.category, category);
  assert.equal(item.privateService.storeCategory, category);
  assert.equal(item.publicService.category, category);
  assert.equal(item.publicService.storeCategory, category);
});
test("uses administrator storeCategory override while preserving the supplier category", () => {
  const supplierCategory = "Chat section";
  const storeCategory = "تطبيقات الدردشة";
  const item = buildApprovedCatalogSnapshot(approvedPayload({ category: supplierCategory, storeCategory })).services[0];
  assert.equal(item.privateService.category, supplierCategory);
  assert.equal(item.privateService.storeCategory, storeCategory);
  assert.equal(item.publicService.category, supplierCategory);
  assert.equal(item.publicService.storeCategory, storeCategory);
});
test("keeps supplier category spelling, case, and whitespace unchanged", () => {
  const category = "  Chat services / WhatsApp  ";
  const item = buildApprovedCatalogSnapshot(approvedPayload({ category })).services[0];
  assert.equal(item.publicService.storeCategory, category);
});
test("preserves source product order and original category labels in the approved service list", () => {
  const payload = approvedPayload();
  payload.products = [
    { ...payload.products[0], id: "p1", providerProductId: "p1", category: "Games" },
    { ...payload.products[0], id: "p2", providerProductId: "p2", category: "Chat" },
    { ...payload.products[0], id: "p3", providerProductId: "p3", category: "Games" },
    { ...payload.products[0], id: "p4", providerProductId: "p4", category: "Telecom" }
  ];
  const snapshot = buildApprovedCatalogSnapshot(payload);
  assert.deepEqual(snapshot.services.map(item => item.publicService.storeCategory), ["Games", "Chat", "Games", "Telecom"]);
});
test("enables approved specificPackage products and preserves supplier denomination choices", () => {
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

test("enables approved amount products and preserves supplier amount bounds", () => {
  const payload = approvedPayload({ productType: "amount", qtyValues: { min: 1000, max: 500000, step: 1 } });
  const item = buildApprovedCatalogSnapshot(payload).services[0];
  assert.equal(item.privateService.packageQuantity, 1);
  assert.equal(item.privateService.enabled, true);
  assert.equal(item.privateService.supplierOrderable, true);
  assert.equal(item.privateService.supplierStatus, "available");
  assert.equal(item.publicService.enabled, true);
  assert.deepEqual(item.privateService.supplierQtyValues, { min: 1000, max: 500000, step: 1 });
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

test("maps blank supplier storefront categories and groups balance services consistently", () => {
  const payload = approvedPayload();
  const make = (id, category, storeCategory, pricePending = false) => ({
    ...payload.products[0],
    id,
    providerProductId: id,
    category,
    ...(storeCategory === undefined ? {} : { storeCategory }),
    pricePending
  });
  const products = [];
  for (let i = 0; i < 223; i++) products.push(make("chat-" + i, "Chat section", "تطبيقات الدردشة", i < 8));
  products.push(make("mtn", "Balances Department", "رصيد MTN"));
  products.push(make("syriatel", "Balances Department", "syriatel رصيد"));
  products.push(make("yaahlan", "YAAHLAN CHAT", "yaahlan chat"));
  for (let i = 0; i < 6; i++) products.push(make("ff-" + i, "FREE FIRE", ""));
  for (let i = 0; i < 4; i++) products.push(make("pool-" + i, "8Ball Pool Coins", ""));
  for (let i = 0; i < 6; i++) products.push(make("pubg-" + i, "PUBG GLOBAL", ""));
  for (let i = 0; i < 2; i++) products.push(make("jawaker-" + i, "Jawaker", ""));
  assert.equal(products.length, 244);

  const snapshot = buildApprovedCatalogSnapshot({ ...payload, products });
  const categories = new Set(snapshot.services.map(item => item.publicService.storeCategory));
  assert.deepEqual([...categories].sort(), [
    "8Ball Pool Coins", "FREE FIRE", "Jawaker", "PUBG GLOBAL", "yaahlan chat", "أرصدة الهاتف", "تطبيقات الدردشة"
  ].sort());
  assert.equal(snapshot.services.filter(item => item.publicService.pricePending).length, 8);
  assert.equal(snapshot.services.filter(item => item.publicService.enabled).length, 236);
  assert.equal(snapshot.services.filter(item => item.privateService.supplierOrderable).length, 236);
  assert.equal(snapshot.services.find(item => item.privateService.supplierProductId === "mtn").publicService.storeCategory, "أرصدة الهاتف");
  assert.equal(snapshot.services.find(item => item.privateService.supplierProductId === "syriatel").publicService.storeCategory, "أرصدة الهاتف");
});

test("hides price-pending approved products until supplier availability and price are confirmed", () => {
  const item = buildApprovedCatalogSnapshot(approvedPayload({ pricePending: true })).services[0];
  assert.equal(item.publicService.catalogVisible, false);
  assert.equal(item.publicService.enabled, false);
  assert.equal(item.publicService.pricePending, true);
  assert.equal(item.publicService.supplierPriceReady, false);
  assert.equal(item.privateService.supplierOrderable, false);
});

test("never publishes Turkcell or Türk Telekom sections even if manually approved", () => {
  const payload = approvedPayload();
  payload.products = [
    { ...payload.products[0], id: "keep", providerProductId: "keep", category: "Games" },
    { ...payload.products[0], id: "tc", providerProductId: "tc", category: "Turkcell Paket" },
    { ...payload.products[0], id: "tt", providerProductId: "tt", category: "ترك تيليكوم" },
    { ...payload.products[0], id: "override", providerProductId: "override", category: "Games", storeCategory: "Türk Telekom" }
  ];
  const snapshot = buildApprovedCatalogSnapshot(payload);
  assert.deepEqual(snapshot.services.map(item => item.privateService.supplierProductId), ["keep"]);
});

test("does not publish a Turkcell-named product under an unrelated supplier category", () => {
  const payload = approvedPayload({ name: "خط جديد تروكسل", category: "خدمات فودافون" });
  const snapshot = buildApprovedCatalogSnapshot(payload);
  assert.deepEqual(snapshot.services, []);
});
