"use strict";

const ID_KEYS = ["providerProductId", "product_id", "productId", "service_id", "serviceId", "id"];
const NAME_KEYS = ["name", "product_name", "title", "service", "productName"];
const PRICE_KEYS = ["price", "amount", "cost", "selling_price", "supplierPrice", "supplier_price", "rate"];
const CURRENCY_KEYS = ["currency", "currency_code", "currencyCode"];
const STATUS_KEYS = ["available", "is_available", "isAvailable", "active", "enabled", "status"];

function rawObjectAt(raw, position) {
  const stack = [];
  let quoted = false, escaped = false;
  for (let i = 0; i <= position; i++) {
    const ch = raw[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (ch.charCodeAt(0) === 92) escaped = true;
      else if (ch === '"') quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === "{") stack.push(i);
    else if (ch === "}") stack.pop();
  }
  const start = stack[stack.length - 1];
  if (start == null) return "";
  let depth = 0; quoted = false; escaped = false;
  for (let i = start; i < raw.length; i++) {
    const ch = raw[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (ch.charCodeAt(0) === 92) escaped = true;
      else if (ch === '"') quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) return raw.slice(start, i + 1);
  }
  return "";
}

function rawField(objectRaw, keys) {
  for (const key of keys) {
    const needle = JSON.stringify(key);
    let pos = objectRaw.indexOf(needle);
    if (pos < 0) continue;
    pos += needle.length;
    while (pos < objectRaw.length && /\\s/.test(objectRaw[pos])) pos++;
    if (objectRaw[pos] !== ":") continue;
    pos++;
    while (pos < objectRaw.length && /\\s/.test(objectRaw[pos])) pos++;
    const start = pos;
    if (objectRaw[pos] === '"') {
      pos++;
      let escaped = false;
      while (pos < objectRaw.length) {
        const ch = objectRaw[pos++];
        if (escaped) escaped = false;
        else if (ch.charCodeAt(0) === 92) escaped = true;
        else if (ch === '"') break;
      }
      return objectRaw.slice(start, pos);
    }
    while (pos < objectRaw.length && ![",", "}", "]"].includes(objectRaw[pos])) pos++;
    const value = objectRaw.slice(start, pos).trim();
    if (value) return value;
  }
  return "";
}


function buildRawProductIndex(rawText) {
  const index = new Map();
  const stack = [];
  let quoted = false, escaped = false;
  for (let i = 0; i < rawText.length; i++) {
    const ch = rawText[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (ch.charCodeAt(0) === 92) escaped = true;
      else if (ch === '"') quoted = false;
      continue;
    }
    if (ch === '"') { quoted = true; continue; }
    if (ch === "{") { stack.push(i); continue; }
    if (ch !== "}") continue;
    const start = stack.pop();
    if (start === undefined) continue;
    const snippet = rawText.slice(start, i + 1);
    try {
      const object = JSON.parse(snippet);
      const idKey = ID_KEYS.find(key => object && object[key] !== undefined && object[key] !== null && String(object[key]).trim() !== "");
      const looksLikeProduct = NAME_KEYS.some(k => object[k] !== undefined) || PRICE_KEYS.some(k => object[k] !== undefined) || object.productType !== undefined || object.product_type !== undefined;
      if (idKey && looksLikeProduct) {
        const id = String(object[idKey]).trim();
        if (!index.has(id)) index.set(id, snippet);
      }
    } catch {}
  }
  return index;
}

function firstScalar(object, keys) {
  for (const key of keys) {
    const value = object && object[key];
    if (value !== undefined && value !== null && typeof value !== "object") return String(value);
  }
  return "";
}

function decimalKey(value) {
  if (value === undefined || value === null || value === "") return "";
  let s = String(value).trim().replace(/^"+|"+$/g, "");
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(s)) return s;
  let sign = "";
  if (s[0] === "-" || s[0] === "+") { if (s[0] === "-") sign = "-"; s = s.slice(1); }
  const expParts = s.toLowerCase().split("e");
  const exponent = expParts.length > 1 ? Number(expParts[1]) : 0;
  const parts = expParts[0].split(".");
  let digits = (parts[0] || "0") + (parts[1] || "");
  let scale = (parts[1] || "").length - exponent;
  digits = digits.replace(/^0+/, "") || "0";
  if (scale < 0) { digits += "0".repeat(-scale); scale = 0; }
  while (scale > 0 && digits.endsWith("0")) { digits = digits.slice(0, -1); scale--; }
  if (/^0+$/.test(digits)) return "0";
  return sign + digits + "@" + scale;
}

function isUnavailable(value) {
  const s = String(value ?? "").trim().toLowerCase();
  return value === false || value === 0 || ["false", "0", "inactive", "disabled", "unavailable", "off", "stopped", "no"].includes(s);
}

function collectProducts(parsed, rawText) {
  const found = new Map(), duplicates = [];
  const rawById = buildRawProductIndex(rawText);
  function walk(value) {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) { for (const item of value) walk(item); return; }
    const idKey = ID_KEYS.find(key => value[key] !== undefined && value[key] !== null && String(value[key]).trim() !== "");
    const looksLikeProduct = NAME_KEYS.some(k => value[k] !== undefined) || PRICE_KEYS.some(k => value[k] !== undefined) || value.productType !== undefined || value.product_type !== undefined;
    if (idKey && looksLikeProduct) {
      const id = String(value[idKey]).trim();
      const key = id;
      if (found.has(key)) duplicates.push(id);
      else {
        const raw = rawById.get(id) || "";
        found.set(key, {
          id, idKey, name: firstScalar(value, NAME_KEYS),
          priceRaw: rawField(raw, PRICE_KEYS) || (value[PRICE_KEYS.find(k => value[k] !== undefined)] === undefined ? "" : String(value[PRICE_KEYS.find(k => value[k] !== undefined)])),
          currency: firstScalar(value, CURRENCY_KEYS),
          status: firstScalar(value, STATUS_KEYS),
          productType: firstScalar(value, ["productType", "product_type", "type"]),
          category: firstScalar(value, ["category", "category_name", "categoryName"]),
          params: value.params ?? value.parameters ?? value.fields ?? null,
          qtyValues: value.qtyValues ?? value.qty_values ?? value.quantity ?? value.limits ?? null,
          parentId: firstScalar(value, ["parentId", "parent_id", "parent"]),
          min: firstScalar(value.qtyValues || value.quantity || value.limits || {}, ["min", "minimum", "minQty"]),
          max: firstScalar(value.qtyValues || value.quantity || value.limits || {}, ["max", "maximum", "maxQty"]),
          raw
        });
      }
    }
    for (const child of Object.values(value)) walk(child);
  }
  walk(parsed);
  return { products: [...found.values()], duplicates: [...new Set(duplicates)] };
}

function collectProfileCurrency(profile) {
  let currency = "";
  function walk(value) {
    if (!value || typeof value !== "object" || currency) return;
    if (!Array.isArray(value)) {
      currency = firstScalar(value, CURRENCY_KEYS);
      if (currency) return;
    }
    for (const child of Object.values(value)) walk(child);
  }
  walk(profile);
  return currency;
}

function compareCatalog({ supplierParsed, supplierRawText, profileParsed, approvedCatalog }) {
  const { products: supplier, duplicates } = collectProducts(supplierParsed, supplierRawText);
  const approved = Array.isArray(approvedCatalog?.products) ? approvedCatalog.products : [];
  const approvedById = new Map(approved.map(p => [String(p.providerProductId ?? ""), p]).filter(([id]) => id));
  const supplierById = new Map(supplier.map(p => [p.id, p]));
  const missingFromSupplier = [];
  const newAtSupplier = [];
  const priceChanges = [];
  const unavailable = [];
  const currencyChanges = [];
  const typeChanges = [];
  const limitChanges = [];
  const nameChanges = [];
  const categoryChanges = [];
  const paramsChanges = [];
  for (const [id, saved] of approvedById) {
    const live = supplierById.get(id);
    if (!live) { missingFromSupplier.push({ id, name: saved.name || "" }); continue; }
    if (live.priceRaw && decimalKey(live.priceRaw) !== decimalKey(saved.supplierPrice)) {
      priceChanges.push({ id, name: live.name || saved.name || "", approvedPrice: String(saved.supplierPrice), supplierPriceRaw: live.priceRaw });
    }
    if (live.currency && saved.currency && live.currency.toUpperCase() !== String(saved.currency).toUpperCase()) {
      currencyChanges.push({ id, name: live.name || saved.name || "", approvedCurrency: saved.currency, supplierCurrency: live.currency });
    }
    if (live.status && isUnavailable(live.status)) unavailable.push({ id, name: live.name || saved.name || "", supplierStatus: live.status });
    if (live.productType && saved.productType && live.productType.toLowerCase() !== String(saved.productType).toLowerCase()) {
      typeChanges.push({ id, name: live.name || saved.name || "", approvedType: saved.productType, supplierType: live.productType });
    }
    if (live.name && saved.name && live.name !== saved.name) nameChanges.push({ id, approvedName: saved.name, supplierName: live.name });
    if (live.category && saved.category && live.category !== saved.category) categoryChanges.push({ id, name: live.name || saved.name || "", approvedCategory: saved.category, supplierCategory: live.category });
    const stable = value => value == null ? "" : JSON.stringify(value);
    if (live.params != null && saved.params != null && stable(live.params) !== stable(saved.params)) paramsChanges.push({ id, name: live.name || saved.name || "", approvedParams: saved.params, supplierParams: live.params });
    const savedQty = stable(saved.qtyValues);
    const liveQty = stable(live.qtyValues);
    if (savedQty && liveQty && savedQty !== liveQty) limitChanges.push({ id, name: live.name || saved.name || "", approvedLimits: saved.qtyValues, supplierLimits: live.qtyValues });
  }
  for (const live of supplier) if (!approvedById.has(live.id)) newAtSupplier.push({ id: live.id, name: live.name, priceRaw: live.priceRaw, currency: live.currency, status: live.status });
  const profileCurrency = collectProfileCurrency(profileParsed);
  return {
    generatedAt: new Date().toISOString(),
    mode: "server-side-read-only-supplier-vs-approved-catalog",
    approvedCatalogUpdatedAt: approvedCatalog.updatedAt || null,
    profileCurrency,
    counts: {
      supplierServices: supplier.length,
      approvedServices: approved.length,
      matched: supplier.filter(p => approvedById.has(p.id)).length,
      missingFromSupplier: missingFromSupplier.length,
      newAtSupplier: newAtSupplier.length,
      priceChanges: priceChanges.length,
      unavailableApproved: unavailable.length,
      currencyChanges: currencyChanges.length,
      typeChanges: typeChanges.length,
      limitChanges: limitChanges.length,
      nameChanges: nameChanges.length,
      categoryChanges: categoryChanges.length,
      paramsChanges: paramsChanges.length,
      duplicateSupplierIds: duplicates.length,
      supplierServicesWithoutPrice: supplier.filter(p => !p.priceRaw).length
    },
    findings: { missingFromSupplier, newAtSupplier, priceChanges, unavailable, currencyChanges, typeChanges, limitChanges, nameChanges, categoryChanges, paramsChanges, duplicateSupplierIds: duplicates },
    // The complete supplier record list is retained in the server report for follow-up inspection.
    supplierProducts: supplier
  };
}

module.exports = { compareCatalog, collectProducts, decimalKey };
