"use strict";

const crypto = require("crypto");
const { validateCatalogPayload } = require("./catalog-validation");

function stableServiceId(providerProductId) {
  const id = String(providerProductId || "").trim();
  if (!id || id.length > 120) throw new Error("Invalid supplier product identifier.");
  return "alayham_" + crypto.createHash("sha256").update("alayhamcell:" + id).digest("hex");
}

function normalizeSupplierParams(value) {
  if (Array.isArray(value)) return value.map(item => String(item).trim()).filter(Boolean);
  if (value && typeof value === "object" && !Array.isArray(value)) return Object.keys(value).map(String);
  return [];
}

function resolveStoreCategory(product) {
  const value = (String(product.category || "") + " " + String(product.name || "")).trim().toLocaleLowerCase("ar");
  if (/(mtn|ام\s*تي\s*ان|إم\s*تي\s*إن|سيريتل|سيرياتيل|سريتل|syriatel)/i.test(value)) {
    return "الاتصالات وشحن الرصيد";
  }
  if (/(برامج الدردشة|تطبيقات الدردشة|chat|messaging|telegram|whatsapp|viber|imo)/i.test(value)) {
    return "تطبيقات الدردشة";
  }
  return "تطبيقات الدردشة";
}

function isSupportedQuantitySchema(value) {
  if (value == null) return true;
  if (Array.isArray(value)) {
    return value.length > 0 && value.every(item =>
      (typeof item === "number" || (typeof item === "string" && item.trim() !== "")) &&
      Number.isFinite(Number(item)) && Number(item) > 0 && Number(item) <= 100000000
    );
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  if (keys.some(key => !["min", "max", "step"].includes(key))) return false;
  const min = Number(value.min ?? 1), max = Number(value.max ?? min), step = Number(value.step ?? 1);
  return Number.isSafeInteger(min) && Number.isSafeInteger(max) &&
    Number.isSafeInteger(step) && min > 0 && max >= min && max <= 100000000 &&
    step > 0 && step <= max;
}

function buildPrivateService(product) {
  const productType = String(product.productType).toLowerCase();
  const isAmount = productType === "amount";
  const qtyValues = product.qtyValues ?? null;
  const supportedType = ["package", "amount", "specificpackage"].includes(productType);
  const orderable = product.available === true && supportedType && isSupportedQuantitySchema(qtyValues);
  const amountMinimum = isAmount
    ? (Array.isArray(qtyValues) ? Math.min(...qtyValues.map(Number)) :
      qtyValues && typeof qtyValues === "object" ? Number(qtyValues.min ?? 1) : 1)
    : 0;
  return {
    id: stableServiceId(product.providerProductId),
    provider: "alayhamcell",
    supplierProductId: product.providerProductId,
    supplierPrice: product.supplierPrice,
    supplierCurrency: "TRY",
    supplierProductType: productType,
    supplierParams: normalizeSupplierParams(product.params),
    supplierQtyValues: qtyValues,
    supplierAvailable: product.available === true,
    supplierUnavailable: product.available !== true,
    supplierOrderable: orderable,
    supplierStatus: !product.available ? "unavailable_at_supplier" :
      !supportedType || !isSupportedQuantitySchema(qtyValues) ? "pending_quantity_mapping_review" : "available",
    supplierAutoDisabled: false,
    name: product.name,
    category: product.category,
    storeCategory: resolveStoreCategory(product),
    ...(product.imageUrl ? { imageUrl: product.imageUrl } : {}),
    packageQuantity: 1,
    price: product.customerPrice,
    currency: "TRY",
    allowCustomAmount: isAmount,
    minimumOrderAmount: amountMinimum,
    serviceFee: 0,
    catalogVisible: true,
    enabled: orderable,
    fulfillment: "api",
    estimatedTime: "حسب تنفيذ المورد",
    refundPolicy: "تخضع الطلبات لنتيجة المورد وسياسة الاسترداد المعروضة في شروط المتجر."
  };
}

const PUBLIC_FIELDS = [
  "name", "category", "storeCategory", "imageUrl", "catalogVisible", "packageQuantity", "price",
  "currency", "enabled", "allowCustomAmount", "minimumOrderAmount", "serviceFee",
  "estimatedTime", "refundPolicy", "provider", "supplierParams", "supplierQtyValues",
  "supplierAvailable", "supplierUnavailable", "supplierOrderable"
];

function buildApprovedCatalogSnapshot(payload) {
  if (!validateCatalogPayload("approved", payload)) {
    throw new Error("Approved supplier catalog failed server-side validation.");
  }
  const services = payload.products.map(product => {
    const privateService = buildPrivateService(product);
    const publicService = { id: privateService.id };
    for (const field of PUBLIC_FIELDS) {
      if (privateService[field] !== undefined) publicService[field] = privateService[field];
    }
    return { id: privateService.id, privateService, publicService };
  });
  const ids = new Set();
  for (const item of services) {
    if (ids.has(item.id)) throw new Error("Approved catalog contains colliding internal service IDs.");
    ids.add(item.id);
  }
  const revision = crypto.createHash("sha256")
    .update(JSON.stringify(payload))
    .digest("hex");
  return { revision, updatedAt: payload.updatedAt || null, services };
}

module.exports = {
  stableServiceId,
  normalizeSupplierParams,
  resolveStoreCategory,
  buildPrivateService,
  buildApprovedCatalogSnapshot
};
