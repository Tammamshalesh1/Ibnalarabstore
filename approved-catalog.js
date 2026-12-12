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
  // Preserve the supplier's original category exactly: spelling, language,
  // whitespace and case are all part of the imported catalog label.
  return String(product.category ?? "");
}

function buildPrivateService(product) {
  const productType = String(product.productType).toLowerCase();
  const qtyValues = product.qtyValues ?? null;
  // The administrator explicitly approved this product from the supplier's live
  // available feed. Enable every supported supplier product type; preserve the
  // supplier's quantity constraints and let the checkout validator enforce them.
  const orderable = ["package", "amount", "specificpackage"].includes(productType);
  return {
    id: stableServiceId(product.providerProductId),
    provider: "alayhamcell",
    supplierProductId: product.providerProductId,
    supplierPrice: product.supplierPrice,
    supplierCurrency: "TRY",
    supplierProductType: productType,
    supplierParams: normalizeSupplierParams(product.params),
    supplierQtyValues: qtyValues,
    supplierAvailable: true,
    supplierUnavailable: false,
    supplierOrderable: orderable,
    supplierStatus: orderable ? "available" : "unsupported_product_type",
    supplierAutoDisabled: false,
    name: product.name,
    category: product.category,
    storeCategory: resolveStoreCategory(product),
    ...(product.imageUrl ? { imageUrl: product.imageUrl } : {}),
    packageQuantity: 1,
    price: product.customerPrice,
    currency: "TRY",
    allowCustomAmount: false,
    minimumOrderAmount: 0,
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
  const availableCategories = [...new Set(payload.products.map(product => String(product.category || "").trim()).filter(Boolean))];
  const savedOrder = Array.isArray(payload.categoryOrder) ? payload.categoryOrder.filter(category => availableCategories.includes(category)) : [];
  const categoryOrder = [...savedOrder, ...availableCategories.filter(category => !savedOrder.includes(category))];
  return { revision, updatedAt: payload.updatedAt || null, categoryOrder, services };
}

module.exports = {
  stableServiceId,
  normalizeSupplierParams,
  resolveStoreCategory,
  buildPrivateService,
  buildApprovedCatalogSnapshot
};
