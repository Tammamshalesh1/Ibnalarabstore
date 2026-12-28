"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { SERVICE_ID, INTERNAL_NAME, PROVIDER, buildYaahlanServiceEntry, validateYaahlanOrder, isInvalidYaahlanUserIdMessage } = require("../yaahlan-direct-service.cjs");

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
