"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

test("catalog 10% and customer 8% are independent: supplier cost 100 yields 110 and 108", async () => {
  const pricing = await import("../shared/pricing-core.mjs");
  const catalogPrice = pricing.calculateCatalogPrice(100, 10);
  const customerPrice = pricing.calculateServicePackagePrice({
    service: { id: "svc", provider: "alayhamcell", supplierPrice: 100, price: catalogPrice },
    profile: { customMarkupPercent: 8 }
  });
  assert.equal(catalogPrice, 110);
  assert.equal(customerPrice, 108);
});

test("an ordinary supplier customer keeps the approved catalog price", async () => {
  const { calculateServicePackagePrice } = await import("../shared/pricing-core.mjs");
  assert.equal(calculateServicePackagePrice({
    service: { id: "svc", provider: "alayhamcell", supplierPrice: 100, price: 110 },
    profile: {}
  }), 110);
});

test("a zero-percent user override replaces the catalog margin", async () => {
  const { calculateServicePackagePrice } = await import("../shared/pricing-core.mjs");
  assert.equal(calculateServicePackagePrice({
    service: { id: "svc", provider: "alayhamcell", supplierPrice: 100, price: 110 },
    profile: { customMarkupPercent: 0 }
  }), 100);
});

test("a service-specific user percentage overrides the general user percentage", async () => {
  const { calculateServicePackagePrice } = await import("../shared/pricing-core.mjs");
  assert.equal(calculateServicePackagePrice({
    service: { id: "svc", provider: "alayhamcell", supplierPrice: 100, price: 110 },
    profile: { customMarkupPercent: 20, customServiceMarkupPercents: { svc: 8 } }
  }), 108);
});

test("manual services apply the user percentage to the administrator-set base price", async () => {
  const { calculateServicePackagePrice } = await import("../shared/pricing-core.mjs");
  assert.equal(calculateServicePackagePrice({
    service: { id: "manual", price: 100, provider: "manual" },
    profile: { customMarkupPercent: 8 }
  }), 108);
});

test("legacy fixed customer price remains active only when no percentage is configured", async () => {
  const { calculateServicePackagePrice } = await import("../shared/pricing-core.mjs");
  const service = { id: "legacy", price: 110 };
  assert.equal(calculateServicePackagePrice({ service, profile: { customPrices: { legacy: 95 } } }), 95);
  assert.equal(calculateServicePackagePrice({
    service, profile: { customPrices: { legacy: 95 }, customMarkupPercent: 8 }
  }), 118.8);
});

test("custom-amount manual orders apply the percentage to the entered amount and reserve that result", async () => {
  const { calculateOrderPricing } = await import("../shared/pricing-core.mjs");
  const result = calculateOrderPricing({
    service: { id: "amount", price: 1, allowCustomAmount: true, minimumOrderAmount: 1, serviceFee: 2 },
    profile: { customMarkupPercent: 8 },
    requestedAmount: 100
  });
  assert.equal(result.unitPrice, 108);
  assert.equal(result.total, 110);
});

test("package quantity, service fee and minimum are included after applying the same price", async () => {
  const { calculateOrderPricing } = await import("../shared/pricing-core.mjs");
  const result = calculateOrderPricing({
    service: { id: "pack", provider: "alayhamcell", supplierPrice: 100, price: 110, packageQuantity: 10, minimumOrderAmount: 1, serviceFee: 2 },
    profile: { customMarkupPercent: 8 },
    quantity: 3
  });
  assert.equal(result.packagePrice, 108);
  assert.equal(result.unitPrice, 10.8);
  assert.equal(result.total, 34.4);
});

test("legacy fixed supplier price cannot undercut supplier cost", async () => {
  const { calculateServicePackagePrice } = await import("../shared/pricing-core.mjs");
  assert.throws(() => calculateServicePackagePrice({
    service: { id: "svc", provider: "alayhamcell", supplierPrice: 100, price: 110 },
    profile: { customPrices: { svc: 99 } }
  }), /أقل من تكلفة المورد/);
});

test("invalid explicit markup fails closed instead of silently using another price", async () => {
  const { calculateServicePackagePrice } = await import("../shared/pricing-core.mjs");
  assert.throws(() => calculateServicePackagePrice({
    service: { id: "svc", provider: "alayhamcell", supplierPrice: 100, price: 110 },
    profile: { customMarkupPercent: -1 }
  }), /نسبة الربح/);
});


test("catalog supplier cost validation matches the calculator safety boundary", async () => {
  const { isValidCatalogSupplierPrice, calculateCatalogPrice } = await import("../shared/pricing-core.mjs");
  assert.equal(isValidCatalogSupplierPrice(100_000_000), true);
  assert.equal(isValidCatalogSupplierPrice(100_000_000.01), false);
  assert.equal(isValidCatalogSupplierPrice(100), true);
  for (const value of [0, -1, NaN, Infinity, -Infinity, "not-a-price"]) {
    assert.equal(isValidCatalogSupplierPrice(value), false);
    assert.throws(() => calculateCatalogPrice(value, 20), /تكلفة المورد غير صالحة/);
  }
  assert.equal(calculateCatalogPrice(100, 20), 120);
});


test("supplier decimal precision is preserved for 100,000 units at zero margin", async () => {
  const pricing = await import("../shared/pricing-core.mjs");
  const supplierPrice = "0.0054773159";
  const service = { id: "precision", provider: "alayhamcell", supplierPrice, price: 0.00602504749, packageQuantity: 1, minimumOrderAmount: 0, serviceFee: 0 };
  const unit = pricing.calculateServicePackagePrice({ service, profile: { customMarkupPercent: 0 } });
  const order = pricing.calculateOrderPricing({ service, profile: { customMarkupPercent: 0 }, quantity: 100000 });
  assert.equal(unit, 0.0054773159);
  assert.equal(order.total, 547.73159);
});

test("exact decimal pricing applies a 10 percent margin without six-place truncation", async () => {
  const pricing = await import("../shared/pricing-core.mjs");
  const service = { id: "precision", provider: "alayhamcell", supplierPrice: "0.0054773159", price: 0.00602504749 };
  assert.equal(pricing.calculateServicePackagePrice({ service, profile: { customMarkupPercent: 10 } }), 0.00602504749);
  assert.equal(pricing.calculateOrderPricing({ service, profile: { customMarkupPercent: 10 }, quantity: 100000 }).total, 602.504749);
});

test("fixed customer price even fractionally below supplier cost is rejected", async () => {
  const { calculateServicePackagePrice } = await import("../shared/pricing-core.mjs");
  assert.throws(() => calculateServicePackagePrice({
    service: { id: "precision", provider: "alayhamcell", supplierPrice: "0.0054773159", price: 0.006 },
    profile: { customPrices: { precision: 0.005477 } }
  }), /أقل من تكلفة المورد/);
});


test("exact YOHO WAKA supplier decimal survives unit pricing and 100k quantity multiplication", async () => {
  const pricing = await import("../shared/pricing-core.mjs");
  const supplierPrice = "0.0054773158678800005";
  const service = { id: "yoho-1281", provider: "alayhamcell", supplierPrice, price: "0.00602504745466800055", packageQuantity: 1, minimumOrderAmount: 0, serviceFee: 0 };
  const zeroMarkup = pricing.calculateServicePackagePrice({ service, profile: { customMarkupPercent: 0 } });
  const tenMarkup = pricing.calculateServicePackagePrice({ service, profile: { customMarkupPercent: 10 } });
  const total = pricing.calculateOrderPricing({ service, profile: { customMarkupPercent: 0 }, quantity: 100000 }).total;
  const { decimalCompare } = await import("../shared/decimal-math.mjs");
  assert.ok(decimalCompare(zeroMarkup, supplierPrice) >= 0);
  assert.ok(decimalCompare(tenMarkup, "0.00602504745466800055") >= 0);
  assert.ok(decimalCompare(total, "547.73158678800005") >= 0);
});


test("checkout carries exact unit, total, and gross profit decimals without multiplying a rounded Number", async () => {
  const pricing = await import("../shared/pricing-core.mjs");
  const { decimalMultiply, decimalSubtract } = await import("../shared/decimal-math.mjs");
  const supplierPrice = "0.005480015116780001";
  const supplierCost = decimalMultiply(supplierPrice, 100000);
  const service = { id: "yoho-live-audit", provider: "alayhamcell", supplierPrice, price: "0.0060280166284580011", packageQuantity: 1, minimumOrderAmount: 0, serviceFee: 0 };
  const order = pricing.calculateOrderPricing({ service, profile: { customMarkupPercent: 10 }, quantity: 100000 });
  assert.equal(supplierCost, "548.0015116780001");
  assert.equal(order.unitPriceExact, "0.0060280166284580011");
  assert.equal(order.totalExact, "602.80166284580011");
  assert.equal(decimalSubtract(order.totalExact, supplierCost), "54.80015116780001");
  assert.ok(order.total >= Number(order.totalExact), "persisted Number must never fall below the exact payable amount");
});


test("checkout multiplies the exact package ratio before division so per-unit rounding cannot accumulate", async () => {
  const { calculateOrderPricing } = await import("../shared/pricing-core.mjs");
  const order = calculateOrderPricing({
    service: { id: "three-pack", price: "100", packageQuantity: 3, minimumOrderAmount: 0, serviceFee: 0 },
    profile: {},
    quantity: 3
  });
  assert.equal(order.unitPriceExact, "33.333333333333333333333333333333333334");
  assert.equal(order.totalExact, "100");
  assert.equal(order.total, 100);
});

test("Alayham amount products price and multiply fractional denominations exactly", async () => {
  const { calculateOrderPricing } = await import("../shared/pricing-core.mjs");
  const service = {
    id: "syriatel-amount",
    provider: "alayhamcell",
    supplierProductType: "amount",
    supplierQtyValues: [1.92, 2.88],
    supplierPrice: "0.43017",
    price: "0.516204",
    packageQuantity: 1,
    minimumOrderAmount: 0,
    serviceFee: 0
  };
  const result = calculateOrderPricing({
    service,
    profile: {},
    quantity: 1.92
  });
  assert.equal(result.unitPriceExact, "0.516204");
  assert.equal(result.totalExact, "0.99111168");
  assert.equal(result.total, 0.99111168);
  assert.throws(() => calculateOrderPricing({
    service: { ...service, supplierProductType: "package", supplierQtyValues: [1, 2] },
    profile: {},
    quantity: 1.92
  }), /الكمية المطلوبة/);
});

test("fractional specific-package quantities are accepted only when supplier options explicitly include them", async () => {
  const { calculateOrderPricing } = await import("../shared/pricing-core.mjs");
  const service = {
    id: "specific-decimal",
    provider: "alayhamcell",
    supplierProductType: "specificpackage",
    supplierQtyValues: [1.92, 2.88],
    supplierPrice: "0.43017",
    price: "0.516204",
    packageQuantity: 1,
    minimumOrderAmount: 0,
    serviceFee: 0
  };
  const result = calculateOrderPricing({ service, profile: {}, quantity: 1.92 });
  assert.equal(result.totalExact, "0.99111168");
  assert.throws(() => calculateOrderPricing({ service, profile: {}, quantity: 1.93 }), /الكمية المطلوبة/);
  assert.throws(() => calculateOrderPricing({
    service: { ...service, supplierQtyValues: [1, 2] },
    profile: {},
    quantity: 1.92
  }), /الكمية المطلوبة/);
});

test("Yaahlan quantity tiers use exact per-diamond rates for the entire requested quantity", async () => {
  const pricing = await import("../shared/pricing-core.mjs");
  const service = {
    id: "yaahlan_diamonds_direct_v1",
    provider: "yaahlan_phone",
    pricingMode: "quantity_tiers",
    price: "0.105",
    packageQuantity: 1,
    minQuantity: 1000,
    maxQuantity: 10000000,
    quantityTiers: [
      { minQuantity: 1000, maxQuantity: 25999, unitPrice: "0.105" },
      { minQuantity: 26000, maxQuantity: 51999, unitPrice: "0.100961538461538461" },
      { minQuantity: 52000, maxQuantity: 267499, unitPrice: "0.098130841121495327" },
      { minQuantity: 267500, maxQuantity: 10000000, unitPrice: "0.097222222222222222" }
    ],
    minimumOrderAmount: 0,
    serviceFee: 0
  };
  const profile = { customMarkupPercent: 90, customPrices: { [service.id]: 1 } };
  assert.equal(pricing.calculateServicePackagePrice({ service, profile }), 0.105);
  const cases = [
    [1000, "0.105", "105"],
    [25999, "0.105", "2729.895"],
    [26000, "0.100961538461538461", "2624.999999999999986"],
    [51999, "0.100961538461538461", "5249.899038461538433539"],
    [52000, "0.098130841121495327", "5102.803738317757004"],
    [267499, "0.098130841121495327", "26249.901869158878477173"],
    [267500, "0.097222222222222222", "26006.944444444444385"],
    [10000000, "0.097222222222222222", "972222.22222222222"],
    [30000, "0.100961538461538461", "3028.84615384615383"],
    [100000, "0.098130841121495327", "9813.0841121495327"],
    [500000, "0.097222222222222222", "48611.111111111111"]
  ];
  for (const [quantity, unitPriceExact, totalExact] of cases) {
    const result = pricing.calculateOrderPricing({ service, profile, quantity });
    assert.equal(result.unitPriceExact, unitPriceExact, "unit rate at " + quantity);
    assert.equal(result.totalExact, totalExact, "total at " + quantity);
    assert.equal(result.hasPercentageMarkup, false);
  }
  assert.throws(() => pricing.calculateOrderPricing({ service, profile, quantity: 999 }), /الكمية المطلوبة/);
  assert.throws(() => pricing.calculateOrderPricing({ service, profile, quantity: 10000001 }), /الكمية المطلوبة/);
});
