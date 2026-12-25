"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { validateCatalogPayload } = require("../catalog-validation");

const baseProduct = () => ({
  id: "product-123",
  providerProductId: "product-123",
  name: "Test package",
  nameAr: "",
  category: "Games",
  imageUrl: "https://example.com/item.png",
  supplierPrice: 100,
  currency: "TRY",
  available: true,
  productType: "package",
  parentId: "",
  params: ["Player ID"],
  qtyValues: [1, 2, 3]
});
const draft = (product = baseProduct()) => ({
  schemaVersion: 1,
  provider: "alayhamcell",
  updatedAt: "2026-12-09T20:00:00.000Z",
  products: [{ ...product, raw: { source_code: "P-1", display_group: "Games" } }]
});
const approved = (product = baseProduct()) => ({
  schemaVersion: 1,
  provider: "alayhamcell",
  updatedAt: "2026-12-09T20:00:00.000Z",
  pricing: { mode: "global", globalProfitPercent: 20 },
  products: [{ ...product, customerPrice: 120, profitPercent: 20 }]
});

test("accepts bounded draft payload with nested non-secret raw supplier metadata", () => {
  assert.equal(validateCatalogPayload("draft", draft()), true);
});
test("accepts approved TRY product with valid sale price and supported type", () => {
  assert.equal(validateCatalogPayload("approved", approved()), true);
});
test("rejects unknown top-level and product fields", () => {
  const badTop = draft(); badTop.internalNote = "unexpected";
  const badProduct = draft(); badProduct.products[0].isAdmin = true;
  assert.equal(validateCatalogPayload("draft", badTop), false);
  assert.equal(validateCatalogPayload("draft", badProduct), false);
});
test("rejects duplicate or unsafe provider identifiers", () => {
  const duplicate = draft(); duplicate.products.push({ ...duplicate.products[0] });
  const unsafe = draft(); unsafe.products[0].id = "../service";
  assert.equal(validateCatalogPayload("draft", duplicate), false);
  assert.equal(validateCatalogPayload("draft", unsafe), false);
});
test("rejects supplier credentials in nested raw metadata", () => {
  const bad = draft(); bad.products[0].raw.api_token = "should-never-be-stored";
  assert.equal(validateCatalogPayload("draft", bad), false);
});
test("rejects oversized or deeply nested raw metadata", () => {
  const tooLarge = draft(); tooLarge.products[0].raw.note = "x".repeat(70000);
  const tooDeep = draft(); tooDeep.products[0].raw.a = { b: { c: { d: { e: { f: "x" } } } } };
  assert.equal(validateCatalogPayload("draft", tooLarge), false);
  assert.equal(validateCatalogPayload("draft", tooDeep), false);
});
test("rejects unsupported currencies and non-numeric draft supplier prices", () => {
  const badCurrency = approved(); badCurrency.products[0].currency = "USD";
  const badPrices = ["not-a-price", "NaN", "Infinity", "", "   ", "0x10", "1e999", null, true];
  assert.equal(validateCatalogPayload("approved", badCurrency), false);
  for (const price of badPrices) {
    const bad = draft(); bad.products[0].supplierPrice = price;
    assert.equal(validateCatalogPayload("draft", bad), false, "accepted invalid draft price: " + String(price));
  }
});

test("accepts finite numeric draft prices including zero, negatives and very large values", () => {
  const validPrices = [0, -1, 1e200, Number.MAX_VALUE, "0", "-0.25", "+12.50", ".75", "1.", "-3.2e150"];
  for (const price of validPrices) {
    const candidate = draft(); candidate.products[0].supplierPrice = price;
    assert.equal(validateCatalogPayload("draft", candidate), true, "rejected valid numeric draft price: " + String(price));
  }
});
test("rejects approved products that are unavailable, untyped, or below supplier cost", () => {
  const unavailable = approved(); unavailable.products[0].available = false;
  const noType = approved(); noType.products[0].productType = "unknown";
  const loss = approved(); loss.products[0].customerPrice = 99;
  assert.equal(validateCatalogPayload("approved", unavailable), false);
  assert.equal(validateCatalogPayload("approved", noType), false);
  assert.equal(validateCatalogPayload("approved", loss), false);
});
test("rejects raw supplier payloads in approved records", () => {
  const bad = approved(); bad.products[0].raw = { internal: "supplier" };
  assert.equal(validateCatalogPayload("approved", bad), false);
});
test("rejects invalid quantities and malformed parameter schemas", () => {
  const badQty = draft(); badQty.products[0].qtyValues = { min: 10, max: 1 };
  const badParams = draft(); badParams.products[0].params = ["Player ID", "x".repeat(101)];
  assert.equal(validateCatalogPayload("draft", badQty), false);
  assert.equal(validateCatalogPayload("draft", badParams), false);
});
test("requires the expected provider and approved pricing policy", () => {
  const wrongProvider = draft(); wrongProvider.provider = "other";
  const missingPricing = approved(); delete missingPricing.pricing;
  const badPercent = approved(); badPercent.pricing.globalProfitPercent = 501;
  assert.equal(validateCatalogPayload("draft", wrongProvider), false);
  assert.equal(validateCatalogPayload("approved", missingPricing), false);
  assert.equal(validateCatalogPayload("approved", badPercent), false);
});


test("accepts structured supplier parameter and quantity option definitions", () => {
  const structured = draft();
  structured.products[0].params = [
    { name: "Player ID", type: "text", required: true },
    { name: "Server", type: "select", options: ["EU", "US"] }
  ];
  structured.products[0].qtyValues = [{ value: 1, label: "1" }, { value: 5, label: "5" }];
  assert.equal(validateCatalogPayload("draft", structured), true);
});

test("requires both documented min and max values for quantity range objects", () => {
  const missingMax = draft(); missingMax.products[0].qtyValues = { min: 1 };
  const missingMin = draft(); missingMin.products[0].qtyValues = { max: 10 };
  const validRange = draft(); validRange.products[0].qtyValues = { min: 1, max: 10 };
  assert.equal(validateCatalogPayload("draft", missingMax), false);
  assert.equal(validateCatalogPayload("draft", missingMin), false);
  assert.equal(validateCatalogPayload("draft", validRange), true);
});

test("still rejects invalid quantity ranges and secret keys in structured options", () => {
  const badRange = draft(); badRange.products[0].qtyValues = { min: 10, max: 1 };
  const badSecret = draft(); badSecret.products[0].params = [{ name: "ID", api_token: "secret" }];
  assert.equal(validateCatalogPayload("draft", badRange), false);
  assert.equal(validateCatalogPayload("draft", badSecret), false);
});


test("accepts exact supplier decimal strings without truncating their scale", () => {
  const precise = approved();
  precise.products[0].supplierPrice = "0.005477315912345678901";
  precise.products[0].customerPrice = Number(precise.products[0].supplierPrice);
  precise.products[0].profitPercent = 0;
  assert.equal(validateCatalogPayload("approved", precise), true);
});


test("accepts bounded supplier IDs intentionally excluded from automatic discovery", () => {
  const payload = approved();
  payload.excludedProductIds = ["supplier-10", "supplier:20"];
  assert.equal(validateCatalogPayload("approved", payload), true);
  const duplicate = approved();
  duplicate.excludedProductIds = ["supplier-10", "supplier-10"];
  assert.equal(validateCatalogPayload("approved", duplicate), false);
  const draftExclusion = draft();
  draftExclusion.excludedProductIds = ["supplier-10"];
  assert.equal(validateCatalogPayload("draft", draftExclusion), false);
});

test("accepts selected category allowlists on draft and approved catalogs", () => {
  const draftWithCategories = draft();
  draftWithCategories.selectedCategories = ["Chat", "Games"];
  const approvedWithCategories = approved();
  approvedWithCategories.selectedCategories = ["Chat"];
  assert.equal(validateCatalogPayload("draft", draftWithCategories), true);
  assert.equal(validateCatalogPayload("approved", approvedWithCategories), true);
});

test("rejects invalid or duplicate selected categories", () => {
  const empty = draft(); empty.selectedCategories = [""];
  const duplicate = approved(); duplicate.selectedCategories = ["Chat", "Chat"];
  const tooManyChars = draft(); tooManyChars.selectedCategories = ["x".repeat(121)];
  assert.equal(validateCatalogPayload("draft", empty), false);
  assert.equal(validateCatalogPayload("approved", duplicate), false);
  assert.equal(validateCatalogPayload("draft", tooManyChars), false);
});
