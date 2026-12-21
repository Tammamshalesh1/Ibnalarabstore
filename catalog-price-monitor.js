"use strict";

function supplierProductId(product) {
  if (!product || typeof product !== "object" || Array.isArray(product)) return "";
  return String(product.providerProductId ?? product.provider_product_id ?? product.product_id ?? product.product_code ?? product.sku ?? product.id ?? "").trim();
}

function supplierPrice(product) {
  const raw = product?.price ?? product?.supplierPrice ?? product?.supplier_price;
  const price = Number(raw);
  return Number.isFinite(price) && price > 0 && price <= 100000000
    ? (typeof raw === "string" ? raw.trim() : price)
    : null;
}

function canonicalDecimal(value) {
  const raw = typeof value === "number" ? value.toString() : String(value ?? "").trim();
  const match = /^([+-]?)(\d+)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(raw);
  if (!match) return null;
  const exponent = Number(match[4] || 0);
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 300 || raw.length > 160) return null;
  let digits = (match[2] + (match[3] || "")).replace(/^0+/, "") || "0";
  let scale = (match[3] || "").length - exponent;
  if (scale < 0) { digits += "0".repeat(-scale); scale = 0; }
  while (scale > 0 && digits.endsWith("0")) { digits = digits.slice(0, -1); scale--; }
  return (match[1] === "-" && digits !== "0" ? "-" : "") + digits + ":" + scale;
}
function sameDecimal(a, b) {
  const left = canonicalDecimal(a), right = canonicalDecimal(b);
  return left !== null && left === right;
}

function supplierAvailable(product) {
  const value = product?.available;
  const status = String(product?.status || "").trim().toLowerCase();
  return !(value === false || value === 0 || value === "0" || value === "false" || status === "unavailable");
}

function planApprovedCatalogPriceUpdate(payload, supplierProducts, calculateCatalogPrice) {
  if (!payload || !Array.isArray(payload.products) || !Array.isArray(supplierProducts) || typeof calculateCatalogPrice !== "function") {
    throw new TypeError("Invalid approved catalog price-monitor input.");
  }
  const liveById = new Map();
  for (const product of supplierProducts) {
    const id = supplierProductId(product);
    if (id && !liveById.has(id)) liveById.set(id, product);
  }

  const pendingPayload = structuredClone(payload);
  const newlyPending = [];
  const finalPayload = structuredClone(payload);
  const changes = [];
  const recovered = [];
  const remainingPending = [];

  for (let index = 0; index < payload.products.length; index++) {
    const approved = payload.products[index];
    const id = supplierProductId(approved);
    const live = liveById.get(id);
    if (!id) continue;
    if (!live) {
      pendingPayload.products[index].pricePending = true;
      if (approved.pricePending !== true) newlyPending.push({ id, name: approved.name || id, reason: "missing_from_supplier_feed" });
      remainingPending.push({ id, name: approved.name || id, reason: "missing_from_supplier_feed" });
      continue;
    }

    const nextPrice = supplierPrice(live);
    const available = supplierAvailable(live);
    const oldPrice = approved.supplierPrice;
    const oldPending = approved.pricePending === true;
    const validOldPrice = Number.isFinite(Number(oldPrice)) && Number(oldPrice) > 0;
    const changed = nextPrice !== null && validOldPrice && !sameDecimal(oldPrice, nextPrice);

    if (!available || nextPrice === null) {
      pendingPayload.products[index].pricePending = true;
      if (!oldPending) newlyPending.push({
        id, name: String(live.name ?? approved.name ?? id),
        reason: !available ? "supplier_unavailable" : "invalid_supplier_price"
      });
      remainingPending.push({
        id, name: String(live.name ?? approved.name ?? id),
        reason: !available ? "supplier_unavailable" : "invalid_supplier_price"
      });
      continue;
    }

    if (changed || oldPending) {
      pendingPayload.products[index].pricePending = true;
      const profitPercent = Number(approved.profitPercent);
      const nextCustomerPrice = calculateCatalogPrice(nextPrice, profitPercent);
      finalPayload.products[index].supplierPrice = nextPrice;
      finalPayload.products[index].customerPrice = nextCustomerPrice;
      finalPayload.products[index].pricePending = false;
      if (changed) changes.push({
        id,
        name: String(live.name ?? approved.name ?? id),
        oldSupplierPrice: oldPrice,
        newSupplierPrice: nextPrice,
        oldCustomerPrice: Number(approved.customerPrice),
        newCustomerPrice: nextCustomerPrice,
        profitPercent
      });
      else recovered.push({ id, name: String(live.name ?? approved.name ?? id) });
    }
  }

  for (let index = 0; index < finalPayload.products.length; index++) {
    if (pendingPayload.products[index].pricePending === true) finalPayload.products[index].pricePending = true;
  }

  for (const item of finalPayload.products) {
    if (item.pricePending === true) {
      const live = liveById.get(supplierProductId(item));
      if (live && supplierAvailable(live) && supplierPrice(live) !== null) {
        const index = finalPayload.products.indexOf(item);
        const current = finalPayload.products[index];
        current.supplierPrice = supplierPrice(live);
        current.customerPrice = calculateCatalogPrice(current.supplierPrice, Number(current.profitPercent));
        current.pricePending = false;
      }
    }
  }

  const pendingChanged = newlyPending.length > 0;
  const finalChanged = changes.length > 0 || recovered.length > 0;
  const pendingCount = finalPayload.products.filter(item => item.pricePending === true).length;
  if (pendingChanged || finalChanged) {
    pendingPayload.updatedAt = new Date().toISOString();
    finalPayload.updatedAt = new Date().toISOString();
  }

  return {
    pendingPayload,
    finalPayload,
    newlyPending,
    changes,
    recovered,
    remainingPending,
    pendingChanged,
    finalChanged,
    pendingCount,
    hasPendingCommit: pendingChanged,
    hasFinalCommit: finalChanged
  };
}

module.exports = { supplierProductId, supplierPrice, supplierAvailable, planApprovedCatalogPriceUpdate };
