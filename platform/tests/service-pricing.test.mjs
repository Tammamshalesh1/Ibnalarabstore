import test from "node:test";
import assert from "node:assert/strict";
import { calculateUserServicePrice, getUserMarkupBasePrice } from "../src/servicePricing.js";

const service = {
  id: "game-topup",
  provider: "alayhamcell",
  supplierPrice: "100",
  supplierCurrency: "TRY",
  price: 110,
  currency: "TRY",
  allowCustomAmount: false
};

test("catalog margin remains the price for users without a personal percentage", () => {
  assert.equal(calculateUserServicePrice(service, null), 110);
});

test("general user percentage replaces catalog markup instead of compounding", () => {
  assert.equal(calculateUserServicePrice(service, { customMarkupPercent: 8 }), 108);
});

test("application-specific percentage takes precedence over general percentage", () => {
  assert.equal(calculateUserServicePrice(service, {
    customMarkupPercent: 10,
    customServiceMarkupPercents: { "game-topup": 8 }
  }), 108);
});

test("zero percent is a valid override and returns supplier cost", () => {
  assert.equal(calculateUserServicePrice(service, { customMarkupPercent: 0 }), 100);
});

test("legacy explicit customer price is retained when no percentage is set", () => {
  assert.equal(calculateUserServicePrice(service, { customPrices: { "game-topup": 105 } }), 105);
});

test("non-AlayhamCell services continue to apply user markup to their stored price", () => {
  assert.equal(calculateUserServicePrice({ id: "manual", price: 100, currency: "TRY" }, { customMarkupPercent: 8 }), 108);
});

test("supplier base is used only when supplier and service currencies match", () => {
  assert.equal(getUserMarkupBasePrice({ ...service, supplierCurrency: "USD" }), 110);
});

test("custom-amount services apply user markup to the entered amount", () => {
  assert.equal(calculateUserServicePrice({ ...service, allowCustomAmount: true }, { customMarkupPercent: 8 }, 50), 54);
  assert.equal(calculateUserServicePrice({ ...service, allowCustomAmount: true }, null, 50), 50);
});
