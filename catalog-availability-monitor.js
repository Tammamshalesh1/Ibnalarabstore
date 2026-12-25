"use strict";

const { normalizeSupplierAvailability } = require("./catalog-discovery");

function supplierProductId(product) {
  if (!product || typeof product !== "object" || Array.isArray(product)) return "";
  return String(product.providerProductId ?? product.provider_product_id ?? product.product_id ?? product.product_code ?? product.sku ?? product.id ?? "").trim();
}

function planApprovedCatalogAvailabilityUpdate(payload, supplierProducts) {
  if (!payload || !Array.isArray(payload.products) || !Array.isArray(supplierProducts)) {
    throw new TypeError("Invalid approved catalog availability-monitor input.");
  }
  const rowsById = new Map();
  const ambiguousIds = new Set();
  for (const row of supplierProducts) {
    const id = supplierProductId(row);
    if (!id) continue;
    if (rowsById.has(id)) ambiguousIds.add(id);
    else rowsById.set(id, row);
  }

  const nextPayload = structuredClone(payload);
  const unavailable = [];
  const recovered = [];
  const unchanged = [];
  for (let index = 0; index < payload.products.length; index++) {
    const approved = payload.products[index];
    const id = supplierProductId(approved);
    if (!id || ambiguousIds.has(id)) continue;
    const live = rowsById.get(id);
    if (!live) continue;
    const available = normalizeSupplierAvailability(live);
    if (available === null) continue;

    const wasAvailable = approved.supplierAvailable !== false;
    if (wasAvailable === available) {
      unchanged.push(id);
      continue;
    }
    nextPayload.products[index].supplierAvailable = available;
    if (available) recovered.push({ id, name: String(live.name ?? approved.name ?? id) });
    else unavailable.push({ id, name: String(live.name ?? approved.name ?? id) });
  }

  const changed = unavailable.length > 0 || recovered.length > 0;
  if (changed) nextPayload.updatedAt = new Date().toISOString();
  return { payload: nextPayload, unavailable, recovered, unchanged, changed, checked: payload.products.length };
}

module.exports = { supplierProductId, planApprovedCatalogAvailabilityUpdate };
