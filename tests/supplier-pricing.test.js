"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { getSupplierAwareMarkupBasePrice, calculateSupplierAwareSalePrice } = require("../supplier-pricing.cjs");

const service = {
  provider: "alayhamcell",
  supplierPrice: "100",
  supplierCurrency: "TRY",
  price: 110,
  currency: "TRY"
};

test("8 percent user markup replaces the 10 percent catalog margin", () => {
  assert.equal(calculateSupplierAwareSalePrice(service, 8), 108);
});

test("zero percent returns supplier cost rather than catalog-marked price", () => {
  assert.equal(calculateSupplierAwareSalePrice(service, 0), 100);
});

test("server calculates the general user percentage from supplier cost", () => {
  const catalogService = { ...service, supplierPrice: "500", price: 550 };
  assert.equal(calculateSupplierAwareSalePrice(catalogService, 20), 600);
});

test("server calculates app-specific percentage from supplier cost", () => {
  const catalogService = { ...service, supplierPrice: "500", price: 550 };
  assert.equal(calculateSupplierAwareSalePrice(catalogService, 30), 650);
});

test("supplier cost is not used when currencies differ or are missing", () => {
  assert.equal(getSupplierAwareMarkupBasePrice({ ...service, supplierCurrency: "USD" }), 110);
  assert.equal(getSupplierAwareMarkupBasePrice({ ...service, supplierCurrency: "" }), 110);
});

test("non-AlayhamCell services retain their stored base price", () => {
  assert.equal(calculateSupplierAwareSalePrice({ ...service, provider: "manual" }, 8), 118.8);
});
