"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { SERVICE_ID, INTERNAL_NAME, PROVIDER, buildYaahlanServiceEntry, validateYaahlanCatalogSettings, validateYaahlanOrder, isInvalidYaahlanUserIdMessage } = require("../yaahlan-direct-service.cjs");

test("recognizes only explicit invalid Yaahlan user-ID errors", () => {
  for (const message of ["المعرّف غير صحيح", "الآيدي غير صحيح", "مستخدم غير موجود", "Invalid user ID", "User not found", "recipient not found"]) {
    assert.equal(isInvalidYaahlanUserIdMessage(message), true, message);
  }
  for (const message of ["فشل التحويل", "حدث خطأ", "رصيد غير كاف", "Network error", "غير صالح", "تعذر الاتصال"]) {
    assert.equal(isInvalidYaahlanUserIdMessage(message), false, message);
  }
});

test("defines a dedicated non-supplier Yaahlan service with a unique internal identity", () => {
  const entry = buildYaahlanServiceEntry();
  assert.equal(INTERNAL_NAME, "yaahlan_diamonds_direct");
  assert.equal(entry.id, SERVICE_ID);
  assert.equal(entry.publicService.id, SERVICE_ID);
  assert.equal(entry.publicService.name, "ياأهلان");
  assert.equal(entry.publicService.storeCategory, "ياأهلان");
  assert.equal(entry.publicService.provider, PROVIDER);
  assert.equal(entry.publicService.pricingMode, "quantity_tiers");
  assert.deepEqual(entry.publicService.quantityTiers, [
    { minQuantity: 1000, maxQuantity: 25999, unitPrice: "0.105" },
    { minQuantity: 26000, maxQuantity: 51999, unitPrice: "0.100961538461538461" },
    { minQuantity: 52000, maxQuantity: 267499, unitPrice: "0.098130841121495327" },
    { minQuantity: 267500, maxQuantity: 10000000, unitPrice: "0.097222222222222222" }
  ]);
  assert.equal(entry.privateService.internalName, INTERNAL_NAME);
  assert.equal("internalName" in entry.publicService, false);
  assert.equal("supplierProductId" in entry.privateService, false);
});

test("keeps exact tiered TRY prices and the requested quantity bounds", () => {
  const { privateService } = buildYaahlanServiceEntry();
  assert.equal(privateService.price, 0.105);
  assert.equal(privateService.packageQuantity, 1);
  assert.equal(privateService.currency, "TRY");
  assert.equal(privateService.minQuantity, 1000);
  assert.equal(privateService.maxQuantity, 10000000);
  assert.equal(privateService.allowCustomAmount, false);
});


test("admin catalog settings preserve exact per-diamond decimal strings and the enabled flag", () => {
  const defaults = validateYaahlanCatalogSettings();
  assert.equal(defaults.enabled, true);
  assert.deepEqual(defaults.quantityTiers, buildYaahlanServiceEntry().publicService.quantityTiers);

  const edited = validateYaahlanCatalogSettings({
    enabled: false,
    quantityTiers: [
      { minQuantity: 1000, maxQuantity: 25999, unitPrice: "0.123456789012345678901234" },
      { minQuantity: 26000, maxQuantity: 51999, unitPrice: "0.100000000000000001" },
      { minQuantity: 52000, maxQuantity: 267499, unitPrice: "0.098765432109876543" },
      { minQuantity: 267500, maxQuantity: 10000000, unitPrice: "0.097222222222222222" }
    ]
  });
  assert.equal(edited.enabled, false);
  assert.equal(edited.quantityTiers[0].unitPrice, "0.123456789012345678901234");
  assert.equal(buildYaahlanServiceEntry(edited).publicService.enabled, false);
  assert.equal(buildYaahlanServiceEntry(edited).publicService.quantityTiers[1].unitPrice, "0.100000000000000001");
});

test("admin catalog settings reject missing tiers, altered boundaries, and invalid prices", () => {
  const defaults = validateYaahlanCatalogSettings();
  assert.throws(() => validateYaahlanCatalogSettings({ quantityTiers: defaults.quantityTiers.slice(0, 3) }), /الشرائح الأربع/);
  assert.throws(() => validateYaahlanCatalogSettings({ quantityTiers: defaults.quantityTiers.map((tier, index) => index === 1 ? { ...tier, minQuantity: 25000 } : tier) }), /حدود الشرائح/);
  for (const unitPrice of ["0", "-0.1", "NaN", "Infinity", "1e-7", "1.1234567890123456789012345", "999999999999"]) {
    assert.throws(() => validateYaahlanCatalogSettings({
      quantityTiers: defaults.quantityTiers.map((tier, index) => index === 0 ? { ...tier, unitPrice } : tier)
    }), /سعراً موجباً/);
  }
});

test("accepts the minimum and maximum whole-diamond quantities and a User ID", () => {
  assert.deepEqual(validateYaahlanOrder({ quantity: 1000, target: "123456789" }), {
    quantity: 1000, target: "123456789"
  });
  assert.deepEqual(validateYaahlanOrder({ quantity: 10000000, target: "user_abc-123" }), {
    quantity: 10000000, target: "user_abc-123"
  });
});

test("rejects quantities outside bounds, fractions, and empty or unsafe User IDs", () => {
  for (const quantity of [999, 10000001, 1000.5, "not-a-number"]) {
    assert.throws(() => validateYaahlanOrder({ quantity, target: "123456789" }), /كمية الماسات/);
  }
  for (const target of ["", "   ", "bad\nuser", "x".repeat(101)]) {
    assert.throws(() => validateYaahlanOrder({ quantity: 1000, target }), /User ID/);
  }
});
