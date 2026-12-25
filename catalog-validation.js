"use strict";

const CURRENCIES = new Set(["TRY", "USD", "SYP"]);
const PRODUCT_TYPES = new Set(["package", "amount", "specificpackage"]);
const TOP_LEVEL_KEYS = new Set(["schemaVersion", "provider", "updatedAt", "pricing", "products", "excludedProductIds", "selectedCategories"]);
const PRODUCT_KEYS = new Set([
  "id", "providerProductId", "name", "nameAr", "category", "storeCategory", "imageUrl",
  "supplierPrice", "basePrice", "currency", "customerPrice", "profitPercent",
  "available", "supplierAvailable", "pricePending", "productType", "parentId", "params", "qtyValues", "raw"
]);
const SECRET_KEY = /(?:token|secret|password|authorization|api[_-]?key|credential|private[_-]?key)/i;

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function finiteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}
function validSupplierPrice(value) {
  const raw = typeof value === "number" ? value.toString()
    : typeof value === "string" ? value.trim() : "";
  return raw.length > 0 && raw.length <= 160 &&
    /^[+]?\d+(?:\.\d*)?(?:[eE][+-]?\d+)?$/.test(raw) &&
    Number.isFinite(Number(raw)) && Number(raw) > 0 && Number(raw) <= 100000000;
}
function validDraftSupplierPrice(value) {
  // Review staging accepts any finite numeric supplier price, including zero,
  // negative and very large values. Numeric strings are allowed without
  // coercing arbitrary text such as "not-a-price" into a staged price.
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "string" || value.length > 160) return false;
  const raw = value.trim();
  if (!raw || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw)) return false;
  return Number.isFinite(Number(raw));
}
function boundedText(value, max, required = false) {
  return typeof value === "string" && value.length <= max && (!required || value.trim().length > 0);
}
function validateJsonTree(value, depth = 0, budget = { bytes: 0 }) {
  if (depth > 5) return false;
  if (value === null || typeof value === "boolean") { budget.bytes += 5; return true; }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return false;
    budget.bytes += 16; return true;
  }
  if (typeof value === "string") {
    budget.bytes += Buffer.byteLength(value, "utf8");
    return budget.bytes <= 64 * 1024 && value.length <= 4000;
  }
  if (Array.isArray(value)) {
    if (value.length > 100) return false;
    for (const item of value) if (!validateJsonTree(item, depth + 1, budget)) return false;
    return budget.bytes <= 64 * 1024;
  }
  if (!isPlainObject(value) || Object.keys(value).length > 100) return false;
  for (const [key, child] of Object.entries(value)) {
    if (!boundedText(key, 100, true) || SECRET_KEY.test(key)) return false;
    budget.bytes += Buffer.byteLength(key, "utf8");
    if (budget.bytes > 64 * 1024 || !validateJsonTree(child, depth + 1, budget)) return false;
  }
  return true;
}
function validateParams(value) {
  if (value == null) return true;
  // Supplier parameter definitions may be strings or structured objects.
  if (Array.isArray(value)) return value.length <= 30 && value.every(item =>
    boundedText(item, 100, true) || (isPlainObject(item) && validateJsonTree(item))
  );
  return isPlainObject(value) && validateJsonTree(value);
}
function validateQtyValues(value) {
  if (value == null) return true;
  if (Array.isArray(value)) return value.length > 0 && value.length <= 500 && value.every(item =>
    ((typeof item === "number" || (typeof item === "string" && item.trim() !== "")) &&
      Number.isFinite(Number(item)) && Number(item) > 0 && Number(item) <= 100000000) ||
    (isPlainObject(item) && validateJsonTree(item))
  );
  if (!isPlainObject(value)) return false;
  const keys = Object.keys(value);
  if (keys.some(key => !["min", "max", "step"].includes(key))) return validateJsonTree(value);
  if (!Object.prototype.hasOwnProperty.call(value, "min") || !Object.prototype.hasOwnProperty.call(value, "max")) return false;
  const min = Number(value.min), max = Number(value.max), step = Number(value.step ?? 1);
  return Number.isFinite(min) && Number.isFinite(max) && Number.isFinite(step) &&
    min > 0 && max >= min && max <= 100000000 && step > 0 && step <= max;
}

function validateCatalogPayload(kind, body) {
  if (!["draft", "approved"].includes(kind) || !isPlainObject(body)) return false;
  const maximumPayloadBytes = kind === "approved" ? 10 * 1024 * 1024 : 900 * 1024;
  if (Buffer.byteLength(JSON.stringify(body), "utf8") > maximumPayloadBytes) return false;
  if (Object.keys(body).some(key => !TOP_LEVEL_KEYS.has(key))) return false;
  if (body.schemaVersion !== 1 || body.provider !== "alayhamcell" ||
      !Array.isArray(body.products) || body.products.length > 10000) return false;
  if (body.updatedAt !== undefined && !boundedText(body.updatedAt, 40)) return false;
  if (body.selectedCategories !== undefined) {
    if (!Array.isArray(body.selectedCategories) || body.selectedCategories.length > 500) return false;
    const categories = new Set();
    for (const category of body.selectedCategories) {
      if (!boundedText(category, 120, true) || categories.has(category.trim())) return false;
      categories.add(category.trim());
    }
  }
  if (body.excludedProductIds !== undefined) {
    if (kind !== "approved" || !Array.isArray(body.excludedProductIds) ||
        body.excludedProductIds.length > 10000) return false;
    const excluded = new Set();
    for (const id of body.excludedProductIds) {
      if (!boundedText(id, 120, true) || !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(id) || excluded.has(id)) return false;
      excluded.add(id);
    }
  }
  if (body.pricing !== undefined) {
    if (kind !== "approved" || !isPlainObject(body.pricing) ||
        Object.keys(body.pricing).some(key => !["mode", "globalProfitPercent"].includes(key)) ||
        !["global", "per_product"].includes(body.pricing.mode)) return false;
    if (body.pricing.globalProfitPercent !== undefined &&
        (!finiteNumber(body.pricing.globalProfitPercent) || body.pricing.globalProfitPercent < 0 || body.pricing.globalProfitPercent > 500)) return false;
  }
  if (kind === "approved" && !body.pricing) return false;

  const seen = new Set();
  for (const item of body.products) {
    if (!isPlainObject(item) || Object.keys(item).some(key => !PRODUCT_KEYS.has(key))) return false;
    const id = item.id;
    if (!boundedText(id, 120, true) || !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(id) || seen.has(id)) return false;
    seen.add(id);
    if (item.providerProductId !== id || !boundedText(item.name, 180, true) ||
        !boundedText(item.nameAr ?? "", 180) || !boundedText(item.category, 120, true) ||
        !boundedText(item.storeCategory ?? "", 120) || !boundedText(item.imageUrl ?? "", 2048)) return false;
    if (item.imageUrl && (!/^https:\/\//i.test(item.imageUrl) || /[\r\n]/.test(item.imageUrl))) return false;
    if (kind === "draft" ? !validDraftSupplierPrice(item.supplierPrice) : !validSupplierPrice(item.supplierPrice)) return false;
    if (item.basePrice !== undefined && item.basePrice !== null &&
        (!finiteNumber(item.basePrice) || item.basePrice < 0 || item.basePrice > 100000000)) return false;
    if (!CURRENCIES.has(item.currency)) {
      if (!(kind === "draft" && item.currency === "")) return false;
    }
    if (item.available !== undefined && typeof item.available !== "boolean") return false;
    if (item.supplierAvailable !== undefined && typeof item.supplierAvailable !== "boolean") return false;
    if (item.pricePending !== undefined && typeof item.pricePending !== "boolean") return false;
    if (!boundedText(item.productType ?? "", 40) || !boundedText(item.parentId ?? "", 120)) return false;
    if (!validateParams(item.params) || !validateQtyValues(item.qtyValues)) return false;
    if (item.raw !== undefined && !validateJsonTree(item.raw)) return false;

    if (kind === "approved") {
      if (item.currency !== "TRY" || item.available !== true ||
          !PRODUCT_TYPES.has(String(item.productType || "").toLowerCase()) ||
          !finiteNumber(item.customerPrice) || item.customerPrice < Number(item.supplierPrice) ||
          item.customerPrice > 100000000 ||
          !finiteNumber(item.profitPercent) || item.profitPercent < 0 || item.profitPercent > 500 ||
          item.raw !== undefined) return false;
    } else {
      if (item.customerPrice !== undefined || item.profitPercent !== undefined) return false;
    }
  }
  return true;
}

function catalogValidationIssues(kind, body) {
  if (validateCatalogPayload(kind, body)) return [];
  if (!isPlainObject(body) || !Array.isArray(body.products)) return ["بنية القائمة الأساسية"];
  const issues = [], common = { ...body, products: [] };
  for (let index = 0; index < body.products.length; index++) {
    const product = body.products[index];
    if (!isPlainObject(product)) { issues.push("المنتج رقم " + (index + 1) + ": بنية المنتج"); continue; }
    const candidate = field => ({ ...common, products: [{ ...product, ...(field ? { [field]: null } : {}) }] });
    if (validateCatalogPayload(kind, candidate())) continue;
    const identified = ["params", "qtyValues", "raw"].filter(field =>
      Object.prototype.hasOwnProperty.call(product, field) && validateCatalogPayload(kind, candidate(field)));
    issues.push("المنتج " + String(product.id || (index + 1)).slice(0, 80) + ": " +
      (identified.length ? identified.join(" / ") : "حقل أساسي أو قيمة غير مطابقة للمخطط"));
    if (issues.length >= 5) break;
  }
  if (!issues.length) issues.push("تكرار المعرّفات أو حجم القائمة أو حقولها العامة");
  return issues;
}
module.exports = { validateCatalogPayload, catalogValidationIssues };
