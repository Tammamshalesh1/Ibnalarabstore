"use strict";

function supplierProductId(product) {
  if (!product || typeof product !== "object" || Array.isArray(product)) return "";
  for (const key of ["providerProductId", "provider_product_id", "product_id", "product_code", "sku", "id"]) {
    const value = String(product[key] ?? "").trim();
    if (value) return value;
  }
  return "";
}

/**
 * Return supplier rows whose stable provider ID is not already in the approved
 * allowlist. Never match by product name: duplicate names are valid products.
 */
function findNewSupplierProducts(approvedProducts, supplierProducts) {
  if (!Array.isArray(approvedProducts) || !Array.isArray(supplierProducts)) {
    throw new TypeError("Expected approved and supplier product arrays.");
  }
  const approvedIds = new Set(approvedProducts.map(supplierProductId).filter(Boolean));
  const seenSupplierIds = new Set();
  const discovered = [];
  for (const product of supplierProducts) {
    const id = supplierProductId(product);
    if (!id || approvedIds.has(id) || seenSupplierIds.has(id)) continue;
    seenSupplierIds.add(id);
    discovered.push(product);
  }
  return discovered;
}

module.exports = { supplierProductId, findNewSupplierProducts };
