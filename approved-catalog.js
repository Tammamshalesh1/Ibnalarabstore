"use strict";

const crypto = require("crypto");
const { validateCatalogPayload } = require("./catalog-validation");
const { isExcludedCarrierCategory, isExcludedCarrierProduct } = require("./catalog-discovery");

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
  const supplierCategory = String(product.category ?? "");
  const normalizedSupplierCategory = supplierCategory.trim();
  const explicitStoreCategory = String(product.storeCategory ?? "");

  // The two supplier balance products belong in one customer-facing section.
  if (normalizedSupplierCategory === "Balances Department") return "أرصدة الهاتف";

  // An empty string is not an intentional category override. Fall back to the
  // supplier category so approved products with missing storeCategory remain visible.
  if (explicitStoreCategory.trim()) return explicitStoreCategory;
  return normalizedSupplierCategory ? supplierCategory : "";
}

function buildPrivateService(product) {
  const productType = String(product.productType).toLowerCase();
  const qtyValues = product.qtyValues ?? null;
  // The administrator explicitly approved this product from the supplier's live
  // available feed. Enable every supported supplier product type; preserve the
  // supplier's quantity constraints and let the checkout validator enforce them.
  const orderable = ["package", "amount", "specificpackage"].includes(productType);
  const pricePending = product.pricePending === true;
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
    supplierOrderable: orderable && !pricePending,
    supplierStatus: pricePending ? "price_pending" : orderable ? "available" : "unsupported_product_type",
    pricePending,
    supplierPriceReady: !pricePending,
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
    catalogVisible: !pricePending,
    enabled: orderable && !pricePending,
    fulfillment: "api",
    estimatedTime: "حسب تنفيذ المورد",
    refundPolicy: "تخضع الطلبات لنتيجة المورد وسياسة الاسترداد المعروضة في شروط المتجر."
  };
}

const PUBLIC_FIELDS = [
  "name", "category", "storeCategory", "imageUrl", "catalogVisible", "packageQuantity", "price",
  "currency", "enabled", "allowCustomAmount", "minimumOrderAmount", "serviceFee",
  "estimatedTime", "refundPolicy", "provider", "supplierParams", "supplierQtyValues",
  "supplierAvailable", "supplierUnavailable", "supplierOrderable", "pricePending", "supplierPriceReady"
];

function buildApprovedCatalogSnapshot(payload) {
  if (!validateCatalogPayload("approved", payload)) {
    throw new Error("Approved supplier catalog failed server-side validation.");
  }
  const visibleProducts = payload.products.filter(product =>
    !isExcludedCarrierProduct({
      category: product.category,
      storeCategory: product.storeCategory,
      name: product.name,
      nameAr: product.nameAr
    }) &&
    !isExcludedCarrierCategory(product.storeCategory)
  );
  const services = visibleProducts.map(product => {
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
    .update(JSON.stringify({ ...payload, products: visibleProducts }))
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
