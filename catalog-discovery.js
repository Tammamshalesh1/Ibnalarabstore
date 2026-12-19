"use strict";

function supplierProductId(product) {
  if (!product || typeof product !== "object" || Array.isArray(product)) return "";
  for (const key of ["providerProductId", "provider_product_id", "product_id", "product_code", "sku", "id"]) {
    const value = String(product[key] ?? "").trim();
    if (value) return value;
  }
  return "";
}

function canonicalDecimal(value) {
  const raw = typeof value === "number" ? value.toString() : String(value ?? "").trim();
  if (raw.length > 160) return null;
  const match = /^([+-]?)(\\d+)(?:\\.(\\d*))?(?:[eE]([+-]?\\d+))?$/.exec(raw);
  if (!match) return null;
  const exponent = Number(match[4] || 0);
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 300) return null;
  let digits = (match[2] + (match[3] || "")).replace(/^0+/, "") || "0";
  let scale = (match[3] || "").length - exponent;
  if (scale < 0) { digits += "0".repeat(-scale); scale = 0; }
  while (scale > 0 && digits.endsWith("0")) { digits = digits.slice(0, -1); scale--; }
  return (match[1] === "-" && digits !== "0" ? "-" : "") + digits + ":" + scale;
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

/**
 * Report supplier-cost changes for already-approved IDs. This is informational
 * only: it never mutates the approved rows or treats a price change as a new item.
 */
function findSupplierPriceChanges(approvedProducts, supplierProducts) {
  if (!Array.isArray(approvedProducts) || !Array.isArray(supplierProducts)) {
    throw new TypeError("Expected approved and supplier product arrays.");
  }
  const liveById = new Map();
  for (const product of supplierProducts) {
    const id = supplierProductId(product);
    if (!id || liveById.has(id)) continue;
    liveById.set(id, product);
  }
  const changes = [];
  const seenApprovedIds = new Set();
  for (const approved of approvedProducts) {
    const id = supplierProductId(approved);
    if (!id || seenApprovedIds.has(id)) continue;
    seenApprovedIds.add(id);
    const live = liveById.get(id);
    if (!live) continue;
    const oldPrice = Number(approved.supplierPrice ?? approved.supplier_price);
    const newPrice = Number(live.price ?? live.supplierPrice ?? live.supplier_price);
    if (!Number.isFinite(oldPrice) || oldPrice <= 0 ||
        !Number.isFinite(newPrice) || newPrice <= 0) continue;
    const oldExact = approved.supplierPrice ?? approved.supplier_price;
    const newExact = live.price ?? live.supplierPrice ?? live.supplier_price;
    if (canonicalDecimal(oldExact) === canonicalDecimal(newExact)) continue;
    changes.push({
      id,
      name: String(live.name ?? live.title ?? approved.name ?? ""),
      oldSupplierPrice: oldExact,
      newSupplierPrice: newExact,
      currency: "TRY"
    });
  }
  return changes;
}

module.exports = { supplierProductId, findNewSupplierProducts, findSupplierPriceChanges };
