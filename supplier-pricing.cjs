"use strict";

function getSupplierAwareMarkupBasePrice(service) {
  const storedPrice = Number(service?.price);
  const serviceCurrency = String(service?.currency || "").trim().toUpperCase();
  const supplierCurrency = String(service?.supplierCurrency || "").trim().toUpperCase();
  const supplierPrice = Number(service?.supplierPrice);
  if (
    service?.provider === "alayhamcell" &&
    serviceCurrency &&
    supplierCurrency === serviceCurrency &&
    Number.isFinite(supplierPrice) &&
    supplierPrice > 0
  ) {
    return supplierPrice;
  }
  return storedPrice;
}

function calculateSupplierAwareSalePrice(service, markupPercent) {
  const percent = Number(markupPercent);
  if (!Number.isFinite(percent) || percent < 0 || percent > 1000) {
    throw new Error("Invalid user markup percentage.");
  }
  const basePrice = getSupplierAwareMarkupBasePrice(service);
  const result = Number((basePrice * (1 + percent / 100)).toFixed(6));
  if (!Number.isFinite(result) || result <= 0) {
    throw new Error("Invalid supplier-aware sale price.");
  }
  return result;
}

module.exports = { getSupplierAwareMarkupBasePrice, calculateSupplierAwareSalePrice };
