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

function buildPrivateService(product) {
  const productType = String(product.productType).toLowerCase();
  const isAmount = productType === "amount";
  const qtyValues = product.qtyValues ?? null;
  // AlayhamCell amount products use a rate per 1,000 units. Keep the supplier's
  // min/max quantity constraints and let the storefront calculate rate * qty / 1,000.
  const amountMin = isAmount && qtyValues && typeof qtyValues === "object" && !Array.isArray(qtyValues)
    ? Number(qtyValues.min ?? 1) : 1;
  const amountMax = isAmount && qtyValues && typeof qtyValues === "object" && !Array.isArray(qtyValues)
    ? Number(qtyValues.max ?? amountMin) : amountMin;
  const amountRangeValid = !isAmount || (
    Number.isSafeInteger(amountMin) && amountMin > 0 &&
    Number.isSafeInteger(amountMax) && amountMax >= amountMin
  );
  const orderable = amountRangeValid;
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
    supplierStatus: orderable ? "available" : "invalid_amount_quantity_range",
    supplierAutoDisabled: false,
    name: product.name,
    category: product.category,
    ...(product.imageUrl ? { imageUrl: product.imageUrl } : {}),
    packageQuantity: isAmount ? 1000 : 1,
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
  "name", "category", "imageUrl", "catalogVisible", "packageQuantity", "price",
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
  buildPrivateService,
  buildApprovedCatalogSnapshot
};
