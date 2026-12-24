"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { extractSupplierProductRows, normalizeSupplierAvailability, findNewSupplierProducts, findSupplierPriceChanges, supplierProductId, selectCheapestDuplicateProducts, selectBestUnitPriceDuplicateProducts, classifySupplierQuantity, classifySupplierDenomination, compareSupplierQuantityBasis, filterProductsToCategories, isExcludedCarrierCategory, isExcludedCarrierProduct, classifyTurkcellLineType, assessTurkcellFirsatPriceLadder, assessTurkcellCatalogLineTypes } = require("../catalog-discovery");

test("supplier availability is accepted only when explicitly confirmed", () => {
  for (const product of [{ available: true }, { available: 1 }, { available: "true" }, { available: "available" }, { status: "active" }]) {
    assert.equal(normalizeSupplierAvailability(product), true);
  }
  for (const product of [{ available: false }, { available: 0 }, { available: "false" }, { available: "unavailable" }, { status: "disabled" }]) {
    assert.equal(normalizeSupplierAvailability(product), false);
  }
  for (const product of [{}, { available: null }, { available: "unknown" }, null]) {
    assert.equal(normalizeSupplierAvailability(product), null);
  }
});

test("extracts supplier product arrays from every supported response envelope without mutation", () => {
  const rows = [{ id: "1" }];
  for (const response of [
    rows,
    { products: rows },
    { data: rows },
    { items: rows },
    { data: { products: rows } },
    { data: { items: rows } },
    { result: { products: rows } },
    { result: { data: rows } }
  ]) {
    assert.equal(extractSupplierProductRows(response), rows);
  }
  assert.equal(extractSupplierProductRows({ data: { message: "not a catalog" } }), null);
  assert.equal(extractSupplierProductRows(null), null);
  assert.deepEqual(rows, [{ id: "1" }]);
});

test("normalizes all supplier availability flags through one fail-closed rule", () => {
  for (const product of [
    { is_available: true }, { isAvailable: 1 }, { active: "yes" },
    { is_active: "enabled" }, { status_name: "in stock" },
    { availability: "available" }, { availability_status: "1" },
    { stock_status: "in_stock" }
  ]) assert.equal(normalizeSupplierAvailability(product), true, JSON.stringify(product));

  for (const product of [
    { is_available: false }, { isAvailable: 0 }, { active: "no" },
    { is_active: "disabled" }, { status_name: "out-of-stock" },
    { availability: "not available" }, { availability_status: "sold out" },
    { stock_status: "0" }
  ]) assert.equal(normalizeSupplierAvailability(product), false, JSON.stringify(product));

  assert.equal(normalizeSupplierAvailability({ available: "unknown", status: "active" }), true);
  assert.equal(normalizeSupplierAvailability({ available: true, status: "disabled" }), false);
  assert.equal(normalizeSupplierAvailability({ available: "unknown" }), null);
});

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
    { id: "31", name: "Same product", oldSupplierPrice: 2.5, newSupplierPrice: 3.25, currency: null },
    { id: "32", name: "No price change", oldSupplierPrice: 4, newSupplierPrice: 4.0000001, currency: null }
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

test("keeps the cheapest duplicate by name and quantity even when type or parameters differ", () => {
  const rows = [
    { id: "expensive", name: "  Game Coins  ", productType: "package", qtyValues: [100], params: ["Player ID"], price: "0.150000" },
    { id: "cheap", name: "game coins", productType: "package", qty_values: [100], params: ["Player ID"], price: "0.0125" },
    { id: "other-quantity", name: "Game Coins", productType: "package", qtyValues: [200], params: ["Player ID"], price: "0.01" },
    { id: "other-params", name: "Game Coins", productType: "package", qtyValues: [100], params: ["Account ID"], price: "0.001" }
  ];
  assert.deepEqual(selectCheapestDuplicateProducts(rows).map(item => item.id).sort(),
    ["other-params", "other-quantity"].sort());
});


test("chooses AHLAN CHAT 2500 for 56 over 2000 for 53 by lower price per unit", () => {
  const rows = [
    { id: "ahlan-2000", name: "AHLAN CHAT", qtyValues: [2000], price: "53" },
    { id: "ahlan-2500", name: " ahlan chat ", qty_values: [2500], price: "56" }
  ];
  assert.deepEqual(selectBestUnitPriceDuplicateProducts(rows).map(item => item.id), ["ahlan-2500"]);
});

test("compares exact decimal supplier prices and breaks ties by stable product ID", () => {
  const rows = [
    { id: "z", name: "Same", productType: "package", qtyValues: [1], params: [], price: "0.0100" },
    { id: "a", name: "same", productType: "package", qtyValues: [1], params: [], price: "0.01" }
  ];
  assert.deepEqual(selectCheapestDuplicateProducts(rows).map(item => item.id), ["a"]);
});

test("filters supplier rows to explicitly selected categories only", () => {
  const rows = [
    { id: "1", category_name: "Chat" },
    { id: "2", category: "Games" },
    { id: "3", categoryName: "Social" }
  ];
  assert.deepEqual(filterProductsToCategories(rows, ["Chat", "Social"]).map(item => item.id), ["1", "3"]);
  assert.deepEqual(filterProductsToCategories(rows, []), []);
});

test("prefers a valid priced duplicate over an invalid-price copy", () => {
  const rows = [
    { id: "invalid", name: "Coins", productType: "package", qtyValues: [50], params: [], price: 0 },
    { id: "valid", name: " coins ", productType: "package", qtyValues: [50], params: [], price: "0.0025" }
  ];
  assert.deepEqual(selectCheapestDuplicateProducts(rows).map(item => item.id), ["valid"]);
});

test("does not mistake package min/max order constraints or content numbers for fixed order quantities", () => {
  assert.equal(classifySupplierQuantity({
    product_type: "package", name: "60 PAYCELL", qty_values: { min: 1, max: 5000 }
  }).classification, "package-order-range");
  assert.equal(classifySupplierQuantity({
    product_type: "package", name: "1500 LAMI CHAT", qty_values: null
  }).classification, "package-quantity-unknown");
  assert.deepEqual(classifySupplierQuantity({
    product_type: "package", name: "1500 LAMI CHAT", qty_values: { min: 1, max: 1 }
  }), {
    classification: "fixed-package", quantity: 1, range: { min: 1, max: 1 }
  });
  assert.equal(classifySupplierQuantity({
    product_type: "package", name: "PAYCELL", qty_values: { min: 1, max: 5000 }
  }).classification, "package-order-range");
  assert.equal(classifySupplierQuantity({
    product_type: "amount", name: "Instagram comments", qty_values: { min: "1000", max: "10000" }
  }).classification, "open-amount");
});

test("keeps specificPackage quantity choices as fixed options, not open ranges", () => {
  assert.deepEqual(classifySupplierQuantity({
    product_type: "specificPackage", qty_values: ["1000", "2000", "5000"]
  }), { classification: "fixed-options", options: [1000, 2000, 5000] });
});

test("compares fixed packages only when supplier schema confirms the same order quantity", () => {
  const a = { product_type: "package", name: "2000 LAMA CHAT", qty_values: { min: 1, max: 1 } };
  const b = { product_type: "package", name: "2000 LAMA CHAT", qty_values: { min: 1, max: 1 } };
  const c = { product_type: "package", name: "5000 LAMA CHAT", qty_values: { min: 2, max: 2 } };
  assert.deepEqual(compareSupplierQuantityBasis(a, b), {
    comparable: true, basis: "same-fixed-package-quantity", quantity: 1
  });
  assert.equal(compareSupplierQuantityBasis(a, c).comparable, false);
  assert.equal(compareSupplierQuantityBasis(
    { product_type: "package", name: "2000 LAMA CHAT", qty_values: null }, b
  ).comparable, false);
});

test("compares open amount products only over an overlapping quantity interval", () => {
  const a = { product_type: "amount", qty_values: { min: 1000, max: 10000 } };
  const b = { product_type: "amount", qty_values: { min: 5000, max: 20000 } };
  const c = { product_type: "amount", qty_values: { min: 12000, max: 30000 } };
  assert.deepEqual(compareSupplierQuantityBasis(a, b), {
    comparable: true, basis: "overlapping-open-amount-range", min: 5000, max: 10000, linearityVerified: false
  });
  assert.equal(compareSupplierQuantityBasis(a, c).comparable, false);
});

test("does not compare fixed options or unknown quantity schemas as open amounts", () => {
  const fixed = { product_type: "specificPackage", qty_values: ["1000", "2000"] };
  const open = { product_type: "amount", qty_values: { min: 1000, max: 5000 } };
  assert.equal(compareSupplierQuantityBasis(fixed, open).comparable, false);
  assert.equal(classifySupplierQuantity({ product_type: "package", qty_values: null }).classification, "package-quantity-unknown");
});



test("normalizes Arabic quantity digits and keeps fixed amount content separate from order quantity", () => {
  assert.deepEqual(classifySupplierQuantity({
    product_type: "amount", name: "2000 ASIACELL", qty_values: { min: 1, max: 1 }
  }), {
    classification: "fixed-package", quantity: 1, range: { min: 1, max: 1 }
  });
  assert.deepEqual(classifySupplierQuantity({
    product_type: "amount", name: "WESTAR", qty_values: { min: "١٠٠٠", max: "1000000" }
  }), {
    classification: "open-amount", min: 1000, max: 1000000, namedQuantity: null
  });
  assert.deepEqual(classifySupplierQuantity({
    product_type: "amount", name: "1000 Instagram comments", qty_values: { min: 1000, max: 10000 }
  }), {
    classification: "open-amount", min: 1000, max: 10000, namedQuantity: null
  });
});

test("compares fixed amount products only when both order quantity and product content match", () => {
  const a = { product_type: "amount", name: "2000 ASIACELL", qty_values: { min: 1, max: 1 } };
  const b = { product_type: "amount", name: "2000 ASIACELL", qty_values: { min: 1, max: 1 } };
  const c = { product_type: "amount", name: "3000 ASIACELL", qty_values: { min: 1, max: 1 } };
  assert.deepEqual(compareSupplierQuantityBasis(a, b), {
    comparable: true, basis: "same-fixed-package-quantity", quantity: 1
  });
  assert.deepEqual(compareSupplierQuantityBasis(a, c), {
    comparable: false, reason: "different-product-content"
  });
});

test("separates product denomination/content from order quantity", () => {
  const examples = [
    [{ product_type: "package", name: "Chile +56", category_name: "Gmail numbers", qty_values: null },
      { type: "country_phone_number", country: "Chile", countryCode: "+56", source: "country-label-and-calling-code" }],
    [{ product_type: "package", name: "Kenya 254+", category_name: "Gmail numbers", qty_values: null },
      { type: "country_phone_number", country: "Kenya", countryCode: "+254", source: "country-label-and-calling-code" }],
    [{ product_type: "package", name: "Colombia 57+", category_name: "Gmail numbers", qty_values: null },
      { type: "country_phone_number", country: "Colombia", countryCode: "+57", source: "country-label-and-calling-code" }],
    [{ product_type: "package", name: "South Africa 27+", category_name: "Gmail numbers", qty_values: null },
      { type: "country_phone_number", country: "South Africa", countryCode: "+27", source: "country-label-and-calling-code" }],
    [{ product_type: "package", name: "رقم تلجرام مباشر +44", category_name: "تلجرام المباشر", qty_values: null },
      { type: "country_phone_number", countryCode: "+44", source: "phone-service-label-and-calling-code" }],
    [{ product_type: "package", name: "PAYCELL 700", category_name: "PAYCELL", qty_values: null },
      { type: "stored_value_card", denomination: 700, denominationCurrency: "TRY", source: "user-confirmed-paycell-denomination" }],
    [{ product_type: "package", name: "700 lira paycell automatic", category_name: "paycell", qty_values: null },
      { type: "stored_value_card", denomination: 700, denominationCurrency: "TRY", source: "user-confirmed-paycell-denomination" }],
    [{ product_type: "package", name: "كود 30$", category_name: "أكواد شحن", qty_values: null },
      { type: "digital_code", denomination: 30, denominationCurrency: "USD", source: "product-code-value-not-supplier-price-currency" }],
    [{ product_type: "package", name: "بطاقة 5$", category_name: "بطاقات آيتونز", qty_values: null },
      { type: "gift_card", denomination: 5, denominationCurrency: "USD", brand: "iTunes", source: "gift-card-label-and-denomination" }],
    [{ product_type: "package", name: "Free Fire TR 530+133", qty_values: { min: 1, max: 1 } },
      { type: "game_currency_bundle", region: "TR", denominationComponents: [530, 133], totalDenomination: 663, unit: "diamonds", source: "confirmed-product-label" }],
    [{ product_type: "package", name: "بيغو لايف 5048 الماسة", category_name: "BIGO LIVE", qty_values: null },
      { type: "virtual_currency_bundle", denomination: 5048, unit: "diamonds", source: "product-label" }],
    [{ product_type: "package", name: "Fırsat 15GB", category_name: "Aylık paketler", qty_values: null },
      { type: "mobile_data_bundle", denomination: 15, unit: "GB", durationMonths: undefined, source: "product-label-and-data-unit" }],
    [{ product_type: "package", name: "60GB سته اشهر", category_name: "Turkcell Paket", qty_values: null },
      { type: "mobile_data_bundle", denomination: 60, unit: "GB", durationMonths: 6, source: "product-label-and-data-unit" }],
    [{ product_type: "package", name: "Cep Magnet 1 Ay 300 GB Paketi", category_name: "Internet Wİ-Fİ", qty_values: null },
      { type: "mobile_data_bundle", denomination: 300, unit: "GB", durationMonths: 1, source: "product-label-and-data-unit" }]
  ];
  for (const [product, expected] of examples) {
    assert.deepEqual(classifySupplierDenomination(product), expected, product.name);
    // Free Fire qty_values min=max=1 means one fixed order package; the diamond count is content.
    assert.equal(classifySupplierQuantity(product).classification, product.name.startsWith("Free Fire") ? "fixed-package" : "package-quantity-unknown", product.name);
  }
  assert.equal(classifySupplierDenomination({ product_type: "amount", name: "Red Accelerator", qty_values: { min: 1, max: 1 } }), null);
});

test("recognizes explicit game currency units and USDT denomination without converting them into order quantity", () => {
  const examples = [
    [{ product_type: "package", name: "FARLIGHT 80 DIAMOND", category_name: "FARLIGHT", qty_values: null },
      { type: "game_currency_bundle", denomination: 80, unit: "diamonds", source: "explicit-game-product-label" }],
    [{ product_type: "package", name: "DELTA 336 COINS", category_name: "DELTA FORCE", qty_values: null },
      { type: "game_currency_bundle", denomination: 336, unit: "coins", source: "explicit-game-product-label" }],
    [{ product_type: "package", name: "Global 325 UC", category_name: "PUBG Global", qty_values: null },
      { type: "game_currency_bundle", denomination: 325, unit: "UC", source: "explicit-game-product-label" }],
    [{ product_type: "package", name: "8Ball Pool 110 Cash", category_name: "8Ball Pool Cash", qty_values: null },
      { type: "game_currency_bundle", denomination: 110, unit: "cash", source: "explicit-game-product-label" }],
    [{ product_type: "package", name: "Ludo 830 Diamonds", category_name: "Yalla Ludo Diamonds", qty_values: null },
      { type: "game_currency_bundle", denomination: 830, unit: "diamonds", source: "explicit-game-product-label" }],
    [{ product_type: "package", name: "Ludo 68500 Gold", category_name: "Yalla Ludo Gold", qty_values: null },
      { type: "game_currency_bundle", denomination: 68500, unit: "gold", source: "explicit-game-product-label" }],
    [{ product_type: "package", name: "USDT 50", category_name: "TRC 20 / BEP 20", qty_values: null },
      { type: "digital_asset_amount", denomination: 50, unit: "USDT", source: "explicit-digital-asset-product-label" }]
  ];
  for (const [product, expected] of examples) {
    assert.deepEqual(classifySupplierDenomination(product), expected, product.name);
    assert.equal(classifySupplierQuantity(product).classification, "package-quantity-unknown", product.name);
  }
  assert.equal(classifySupplierDenomination({
    product_type: "package", name: "100 coins", category_name: "General service", qty_values: null
  }), null);
});

test("recognizes more explicit game content and provider lira denominations without treating them as order quantities", () => {
  const examples = [
    [{ product_type: "package", name: "₺ Turkcell 20", category_name: "Turkcell TL", qty_values: null },
      { type: "stored_value_card", denomination: 20, denominationCurrency: "TRY", source: "provider-label-and-lira-denomination" }],
    [{ product_type: "package", name: "BLOOD 300 GOLD", category_name: "BLOOD STRIKE", qty_values: null },
      { type: "game_currency_bundle", denomination: 300, unit: "gold", source: "explicit-game-product-label" }],
    [{ product_type: "package", name: "AVALON 500 DIAMOND", category_name: "KING OF AVALON", qty_values: null },
      { type: "game_currency_bundle", denomination: 500, unit: "diamonds", source: "explicit-game-product-label" }],
    [{ product_type: "package", name: "بيغو لايف 252 الماسة", category_name: "بيغو لايف", qty_values: null },
      { type: "virtual_currency_bundle", denomination: 252, unit: "diamonds", source: "product-label" }]
  ];
  for (const [product, expected] of examples) {
    assert.deepEqual(classifySupplierDenomination(product), expected, product.name);
    assert.equal(classifySupplierQuantity(product).classification, "package-quantity-unknown", product.name);
  }
});

test("recognizes additional live-audit product denominations without confusing them with order quantity", () => {
  const examples = [
    [{ product_type: "package", name: "₺ Türk Telekom 1000", category_name: "Türk Telekom TL", qty_values: null },
      { type: "stored_value_card", denomination: 1000, denominationCurrency: "TRY", source: "provider-label-and-lira-denomination" }],
    [{ product_type: "package", name: "+84 فيتنام", category_name: "ارقام واتساب التكويد المباشر", qty_values: null },
      { type: "country_phone_number", countryCode: "+84", source: "phone-service-label-and-calling-code" }],
    [{ product_type: "package", name: "Free Fire 1080", category_name: "Free Fire", qty_values: null },
      { type: "game_currency_bundle", denomination: 1080, unit: "diamonds", source: "free-fire-category-denomination" }],
    [{ product_type: "package", name: "HONOR 1353 COIN", category_name: "HONOR OF KINGS", qty_values: null },
      { type: "game_currency_bundle", denomination: 1353, unit: "coins", source: "explicit-game-product-label" }],
    [{ product_type: "package", name: "UN DAWN 50 RC", category_name: "UN DAWN", qty_values: null },
      { type: "game_currency_bundle", denomination: 50, unit: "RC", source: "explicit-game-product-label" }],
    [{ product_type: "package", name: "Turkish iTunes 25 code", category_name: "Turkish iTunes codes", qty_values: null },
      { type: "gift_card", denomination: 25, denominationCurrency: "TRY", brand: "iTunes", source: "turkish-gift-card-label-and-denomination" }],
    [{ product_type: "package", name: "google code 25 Turkish", category_name: "Turkish Google codes", qty_values: null },
      { type: "gift_card", denomination: 25, denominationCurrency: "TRY", brand: "Google Play", source: "turkish-gift-card-label-and-denomination" }]
  ];
  for (const [product, expected] of examples) {
    assert.deepEqual(classifySupplierDenomination(product), expected, product.name);
    assert.equal(classifySupplierQuantity(product).classification, "package-quantity-unknown", product.name);
  }
});

test("recognizes additional explicit game bundle units and game top-up denominations", () => {
  const examples = [
    [{ product_type: "package", name: "33 jewel BS", category_name: "brawl star", qty_values: null },
      { type: "game_currency_bundle", denomination: 33, unit: "jewels", source: "explicit-game-product-label" }],
    [{ product_type: "package", name: "550 jewel C R", category_name: "clash royale", qty_values: null },
      { type: "game_currency_bundle", denomination: 550, unit: "jewels", source: "explicit-game-product-label" }],
    [{ product_type: "package", name: "300 + 20 delta jewel", category_name: "delta force", qty_values: null },
      { type: "game_currency_bundle", denominationComponents: [300, 20], totalDenomination: 320, unit: "jewels", source: "explicit-game-product-label" }],
    [{ product_type: "package", name: "60 + 6 breakout jewel", category_name: "arena breakout", qty_values: null },
      { type: "game_currency_bundle", denominationComponents: [60, 6], totalDenomination: 66, unit: "jewels", source: "explicit-game-product-label" }],
    [{ product_type: "package", name: "100 point FC", category_name: "FC MOBILE FIFA", qty_values: null },
      { type: "game_currency_bundle", denomination: 100, unit: "points", source: "explicit-game-product-label" }],
    [{ product_type: "package", name: "230000 Tokens Automatic", category_name: "Jawaker", qty_values: null },
      { type: "game_currency_bundle", denomination: 230000, unit: "tokens", source: "explicit-game-product-label" }],
    [{ product_type: "package", name: "60 TR UC", category_name: "Turkish pubg", qty_values: null },
      { type: "game_currency_bundle", denomination: 60, unit: "UC", source: "explicit-game-product-label" }],
    [{ product_type: "package", name: "AGE OF LEGENDS 1$", category_name: "AGE OF LEGENDS", qty_values: null },
      { type: "game_topup_value", denomination: 1, denominationCurrency: "USD", source: "explicit-game-topup-dollar-denomination" }]
  ];
  for (const [product, expected] of examples) {
    assert.deepEqual(classifySupplierDenomination(product), expected, product.name);
    assert.equal(classifySupplierQuantity(product).classification, "package-quantity-unknown", product.name);
  }
});

test("recognizes explicit live-catalog units for games, carrier minutes, and Syrian top-ups", () => {
  const examples = [
    [{ product_type: "package", name: "110 Free Fire jewel 2", category_name: "free fire", qty_values: null },
      { type: "game_currency_bundle", denomination: 110, unit: "jewels", source: "explicit-game-product-label" }],
    [{ product_type: "package", name: "310 TR free", category_name: "Turkish Free Fire", qty_values: null },
      { type: "game_currency_bundle", denomination: 310, region: "TR", unit: "diamonds", source: "confirmed-turkish-free-fire-package-pattern" }],
    [{ product_type: "package", name: "2320 Yalla ludo Diamonds", category_name: "Yalla Ludo", qty_values: null },
      { type: "game_currency_bundle", denomination: 2320, unit: "diamonds", source: "explicit-game-product-label" }],
    [{ product_type: "package", name: "100 FC POINTS", category_name: "FC Mobile", qty_values: null },
      { type: "game_currency_bundle", denomination: 100, unit: "points", source: "explicit-game-product-label" }],
    [{ product_type: "package", name: "9800 Coins", category_name: "MEYO", qty_values: null },
      { type: "game_currency_bundle", denomination: 9800, unit: "coins", source: "explicit-game-product-label" }],
    [{ product_type: "package", name: "1000 coins", category_name: "TIKTOK", qty_values: null },
      { type: "virtual_currency_bundle", denomination: 1000, unit: "coins", source: "explicit-tiktok-coin-label" }],
    [{ product_type: "package", name: "52000 jewel BP", category_name: "pool 8", qty_values: null },
      { type: "game_currency_bundle", denomination: 52000, unit: "jewels", source: "explicit-game-product-label" }],
    [{ product_type: "package", name: "1000 DK", category_name: "Turkcell Paket", qty_values: null },
      { type: "voice_minutes_bundle", denomination: 1000, unit: "minutes", source: "explicit-call-minute-product-label" }],
    [{ product_type: "package", name: "5273 syriatel", category_name: "syriatel", qty_values: null },
      { type: "mobile_recharge_bundle", operator: "Syriatel", denomination: 5273, source: "operator-and-recharge-package-label" }],
    [{ product_type: "package", name: "5000 mtn", category_name: "mtn", qty_values: null },
      { type: "mobile_recharge_bundle", operator: "MTN", denomination: 5000, source: "operator-and-recharge-package-label" }]
  ];
  for (const [product, expected] of examples) {
    assert.deepEqual(classifySupplierDenomination(product), expected, product.name);
    assert.equal(classifySupplierQuantity(product).classification, "package-quantity-unknown", product.name);
  }
});

test("classifies explicit subscription periods, number warranties, game passes, and call minutes", () => {
  const examples = [
    [{ product_type: "package", name: "باقة سيريتل 1000", category_name: "باقات سيريتل تحويل مباشر", qty_values: null },
      { type: "mobile_recharge_bundle", operator: "Syriatel", denomination: 1000, source: "operator-and-recharge-package-label" }],
    [{ product_type: "package", name: "باقة Mtn 2000", category_name: "باقات MTN تحويل مباشر", qty_values: null },
      { type: "mobile_recharge_bundle", operator: "MTN", denomination: 2000, source: "operator-and-recharge-package-label" }],
    [{ product_type: "package", name: "VIP 7 days meyo", category_name: "meyo", qty_values: null },
      { type: "subscription_term", duration: 7, unit: "days", source: "explicit-service-duration-label" }],
    [{ product_type: "package", name: "Weekly membership", category_name: "free fire", qty_values: null },
      { type: "subscription_term", duration: 7, unit: "days", source: "explicit-service-duration-label" }],
    [{ product_type: "package", name: "Monthly membership", category_name: "free fire", qty_values: null },
      { type: "subscription_term", duration: 1, unit: "months", source: "explicit-service-duration-label" }],
    [{ product_type: "package", name: "Look trial subscription for 3 days", category_name: "LOOK TV", qty_values: null },
      { type: "subscription_term", duration: 3, unit: "days", source: "explicit-service-duration-label" }],
    [{ product_type: "package", name: "اشتراك سنة", category_name: "شاهد Vip", qty_values: null },
      { type: "subscription_term", duration: 1, unit: "years", source: "explicit-service-duration-label" }],
    [{ product_type: "package", name: "Renew 6 months warranty", category_name: "Moroccan numbers guaranteed", qty_values: null },
      { type: "phone_number_service_term", duration: 6, unit: "months", source: "explicit-service-duration-label" }],
    [{ product_type: "package", name: "ALO AVRUPA 60 DK", category_name: "YURT DIŞI PAKETLER", qty_values: null },
      { type: "voice_minutes_bundle", denomination: 60, unit: "minutes", source: "explicit-call-minute-product-label" }],
    [{ product_type: "package", name: "gold pass C O C", category_name: "clash of clans", qty_values: null },
      { type: "game_pass", source: "explicit-game-pass-product-label" }],
    [{ product_type: "package", name: "Trial subscription barakat", category_name: "BARAKAT TV", qty_values: null },
      { type: "subscription_plan", plan: "trial", source: "explicit-trial-subscription-label" }]
  ];
  for (const [product, expected] of examples) {
    assert.deepEqual(classifySupplierDenomination(product), expected, product.name);
    assert.equal(classifySupplierQuantity(product).classification, "package-quantity-unknown", product.name);
  }
});

test("recognizes explicit mobile game and Turkish carrier minute denominations", () => {
  const examples = [
    [{ product_type: "package", name: "2320 Yalla ludo Diamonds", category_name: "Yalla Ludo", qty_values: null },
      { type: "game_currency_bundle", denomination: 2320, unit: "diamonds", source: "explicit-game-product-label" }],
    [{ product_type: "package", name: "40 FC POINTS", category_name: "FC Mobile", qty_values: null },
      { type: "game_currency_bundle", denomination: 40, unit: "points", source: "explicit-game-product-label" }],
    [{ product_type: "package", name: "52000 jewel BP", category_name: "pool 8", qty_values: null },
      { type: "game_currency_bundle", denomination: 52000, unit: "jewels", source: "explicit-game-product-label" }],
    [{ product_type: "package", name: "223 jewel ML", category_name: "mobile legends", qty_values: null },
      { type: "game_currency_bundle", denomination: 223, unit: "jewels", source: "explicit-game-product-label" }],
    [{ product_type: "package", name: "1000 DK", category_name: "Turkcell Paket", qty_values: null },
      { type: "voice_minutes_bundle", denomination: 1000, unit: "minutes", source: "explicit-call-minute-product-label" }]
  ];
  for (const [product, expected] of examples) {
    assert.deepEqual(classifySupplierDenomination(product), expected, product.name);
    assert.equal(classifySupplierQuantity(product).classification, "package-quantity-unknown", product.name);
  }
});

test("uses an explicit one-order schema without inventing product denomination", () => {
  for (const name of ["Red Accelerator", "Blue Accelerator", "Black Accelerator"]) {
    const product = { product_type: "amount", name, qty_values: { min: 1, max: 1 } };
    assert.equal(classifySupplierQuantity(product).classification, "fixed-package", name);
    assert.equal(classifySupplierDenomination(product), null, name);
  }
});


test("uses the user-confirmed WhatsApp interpretation for the supplier's TikTok numbers category", () => {
  const examples = [
    [{ product_type: "package", name: "America 1+", category_name: "TikTok numbers", qty_values: null },
      { type: "country_phone_number", country: "United States", countryCode: "+1", platform: "WhatsApp", source: "user-confirmed-whatsapp-number-category" }],
    [{ product_type: "package", name: "britain 44+", category_name: "TikTok numbers", qty_values: null },
      { type: "country_phone_number", country: "United Kingdom", countryCode: "+44", platform: "WhatsApp", source: "user-confirmed-whatsapp-number-category" }],
    [{ product_type: "package", name: "Philippines 63+", category_name: "TikTok numbers", qty_values: null },
      { type: "country_phone_number", country: "Philippines", countryCode: "+63", platform: "WhatsApp", source: "user-confirmed-whatsapp-number-category" }]
  ];
  for (const [product, expected] of examples) {
    assert.deepEqual(classifySupplierDenomination(product), expected, product.name);
    assert.equal(classifySupplierQuantity(product).classification, "package-quantity-unknown");
  }
  assert.equal(classifySupplierDenomination({
    product_type: "package", name: "America 1+", category_name: "TikTok numbers", qty_values: null
  }).platform, "WhatsApp");
  assert.equal(classifySupplierDenomination({
    product_type: "package", name: "America 1+", category_name: "Other phone numbers", qty_values: null
  }).platform, undefined);
});


test("classifies the user's confirmed IPTV day and month product labels", () => {
  assert.deepEqual(classifySupplierDenomination({
    product_type: "package", name: "iptv day", category_name: "IPTVSMARTERS", qty_values: null
  }), {
    type: "subscription_term", duration: 1, unit: "days", source: "user-confirmed-iptv-product-label"
  });
  assert.deepEqual(classifySupplierDenomination({
    product_type: "package", name: "iptv day month", category_name: "IPTVSMARTERS", qty_values: null
  }), {
    type: "subscription_term", duration: 1, unit: "months", source: "user-confirmed-iptv-product-label"
  });
  assert.deepEqual(classifySupplierDenomination({
    product_type: "package", name: "iptv 3 months", category_name: "IPTVSMARTERS", qty_values: null
  }), {
    type: "subscription_term", duration: 3, unit: "months", source: "explicit-service-duration-label"
  });
  assert.deepEqual(classifySupplierDenomination({
    product_type: "package", name: "iptv 6 months", category_name: "IPTVSMARTERS", qty_values: null
  }), {
    type: "subscription_term", duration: 6, unit: "months", source: "explicit-service-duration-label"
  });
});


test("recognizes Arabic Turkcell invoice and prepaid labels without false positives", () => {
  const prepaidLabels = [
    "بدون فاتورة",
    "بلا فاتورة",
    "من دون فاتورة",
    "بدون الفاتورة",
    "مسبق الدفع",
    "مسبقة الدفع",
    "دفع مسبق",
    "مدفوع مسبقاً",
    "غير مفوتر"
  ];
  for (const label of prepaidLabels) {
    const result = classifyTurkcellLineType({ name: `باقة تركسل ${label} 10GB` });
    assert.equal(result.lineType, "faturasiz", label);
    assert.equal(result.status, "confirmed", label);
  }

  for (const label of ["فاتورة", "على الفاتورة", "مفوتر", "مفوتره"]) {
    const result = classifyTurkcellLineType({ name: `باقة تركسل ${label} 10GB` });
    assert.equal(result.lineType, "faturali", label);
    assert.equal(result.status, "confirmed", label);
  }

  for (const name of ["اسم الخدمة", "Turkcell 5GB", "باقة إنترنت 10GB"]) {
    const result = classifyTurkcellLineType({ name });
    assert.equal(result.lineType, "unknown", name);
    assert.equal(result.status, "unknown", name);
  }
});

test("classifies Turkcell Fırsat offers as probably prepaid, but respects explicit line eligibility", () => {
  assert.deepEqual(classifyTurkcellLineType({
    name: "Fırsat 5 GB",
    category_name: "Turkcell Paket",
    description: "4 hafta"
  }), {
    lineType: "faturasiz",
    confidence: 0.9,
    status: "probable",
    source: "user-informed-firsat-prepaid-prior"
  });

  assert.deepEqual(classifyTurkcellLineType({
    name: "Fırsat 5 GB Faturalı",
    category_name: "Turkcell Paket"
  }), {
    lineType: "faturali",
    confidence: 1,
    status: "confirmed",
    source: "explicit-supplier-line-type-label"
  });

  assert.deepEqual(classifyTurkcellLineType({
    name: "5GB",
    category_name: "Turkcell Paket"
  }), {
    lineType: "unknown",
    confidence: 0,
    status: "unknown",
    source: "line-type-not-stated"
  });

  assert.equal(classifyTurkcellLineType({
    name: "5GB",
    description: "Faturasız hatlara özel"
  }).lineType, "faturasiz");

  assert.equal(classifyTurkcellLineType({
    name: "Faturalı ve Faturasız 5GB"
  }).status, "conflict");
});


test("applies the user's Fırsat prepaid prior only to a multi-denomination official price-ladder match", () => {
  const products = [
    { id: "2", name: "2 GB monthly package", category_name: "turkcell", price: 534.73068 },
    { id: "5", name: "5 GB monthly package", category_name: "turkcell", price: 653.3740496249999 },
    { id: "10", name: "10 GB monthly package", category_name: "turkcell", price: 770.346385875 },
    { id: "15", name: "15 GB monthly package", category_name: "turkcell", price: 887.3187221249999 },
    { id: "25", name: "25 GB monthly package", category_name: "turkcell", price: 1121.263394625 },
    { id: "30", name: "30 GB monthly package", category_name: "turkcell", price: 1238.235730875 },
    { id: "weekly", name: "5 GB package for week", category_name: "turkcell", price: 319.16737462500004 },
    { id: "ambiguous", name: "5GB", category_name: "Turkcell Paket", price: 26090.724 },
    { id: "postpaid", name: "5 GB monthly package Faturalı", category_name: "turkcell", price: 653.374 }
  ];
  const results = assessTurkcellCatalogLineTypes(products);
  assert.deepEqual(results.slice(0, 6).map(item => item.lineType), Array(6).fill("faturasiz"));
  assert.ok(results.slice(0, 6).every(item => item.status === "probable" && item.confidence === 0.9));
  assert.equal(results[6].lineType, "unknown");
  assert.equal(results[7].lineType, "unknown");
  assert.equal(results[8].lineType, "faturali");
  assert.equal(results[8].status, "confirmed");
});

test("matches Turkcell monthly GB prices against the official Fırsat prepaid retail ladder without claiming exact equivalence", () => {
  const products = [
    { id: "2", name: "2 GB monthly package", category_name: "turkcell", price: 534.73068 },
    { id: "5", name: "5 GB monthly package", category_name: "turkcell", price: 653.3740496249999 },
    { id: "10", name: "10 GB monthly package", category_name: "turkcell", price: 770.346385875 },
    { id: "15", name: "15 GB monthly package", category_name: "turkcell", price: 887.3187221249999 },
    { id: "25", name: "25 GB monthly package", category_name: "turkcell", price: 1121.263394625 },
    { id: "30", name: "30 GB monthly package", category_name: "turkcell", price: 1238.235730875 },
    { id: "weekly", name: "5 GB package for week", category_name: "turkcell", price: 319.16737462500004 },
    { id: "wrong-category", name: "5 GB monthly package", category_name: "Turkcell Paket", price: 26090.724 }
  ];
  const result = assessTurkcellFirsatPriceLadder(products);
  assert.deepEqual(result.map(item => item.id), ["2", "5", "10", "15", "25", "30"]);
  assert.ok(result.every(item => item.currencyCandidate === "TRY"));
  assert.ok(result.every(item => item.lineTypeCandidate === "faturasiz"));
  assert.ok(result.every(item => item.confidence === "medium-high"));
  assert.ok(result.every(item => item.contentEquivalenceConfirmed === false));
  assert.ok(result.every(item => Math.abs(item.deltaPercent) <= 8));
  assert.equal(assessTurkcellFirsatPriceLadder(products.slice(0, 1))[0].currencyCandidate, null);
});

test("excludes Turkcell and Türk Telekom category labels across Arabic, English, and Turkish spellings", () => {
  const excluded = [
    "Turkcell", "TURKCELL Paket", "Türkcell Fırsat", "Turk Cell",
    "ترك سل", "تركسل", "ترك سيل", "توركسل", "تروكسل",
    "Türk Telekom", "Turk Telekom", "Turk Telecom", "TurkTelekom Paket",
    "ترك تيليكوم", "تركتليكوم", "تورك تيليكوم", "توركتليكوم"
  ];
  for (const category of excluded) assert.equal(isExcludedCarrierCategory(category), true, category);
  for (const category of ["Games", "Chat Services", "Syriatel", "MTN", "Telecom Gift Cards"]) {
    assert.equal(isExcludedCarrierCategory(category), false, category);
  }
});

test("category allowlist filtering always skips Turkcell and Türk Telekom sections", () => {
  const products = [
    { id: "1", category_name: "Games" },
    { id: "2", category_name: "Turkcell Paket" },
    { id: "3", category_name: "تركسل" },
    { id: "4", category_name: "Türk Telekom" },
    { id: "5", category_name: "تطبيقات الدردشة" }
  ];
  assert.deepEqual(filterProductsToCategories(products, ["Games", "Turkcell Paket", "تركسل", "Türk Telekom", "تطبيقات الدردشة"]).map(p => p.id), ["1", "5"]);
});

test("excludes carrier products by product name even when supplier category is unrelated", () => {
  const products = [
    { id: "keep", name: "Game top-up", category_name: "Games" },
    { id: "tc-name", name: "خط جديد تروكسل", category_name: "خدمات فودافون" },
    { id: "tt-name", name: "Türk Telekom Wi-Fi", category_name: "Internet" },
    { id: "tt-parent", name: "Other service", category_name: "Games", parent_category_name: "ترك تيليكوم" }
  ];
  assert.equal(isExcludedCarrierProduct(products[0]), false);
  assert.equal(isExcludedCarrierProduct(products[1]), true);
  assert.equal(isExcludedCarrierProduct(products[2]), true);
  assert.equal(isExcludedCarrierProduct(products[3]), true);
  assert.deepEqual(filterProductsToCategories(products, ["Games", "خدمات فودافون", "Internet"]).map(p => p.id), ["keep"]);
});
