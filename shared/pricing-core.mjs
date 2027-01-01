import {
  decimalCompare, decimalAddToNumberAtLeast, decimalMultiplyToNumberAtLeast,
  decimalDivideToNumberAtLeast, decimalApplyMarkupToNumberAtLeast,
  decimalDivideToScale, decimalApplyMarkup, decimalAdd, decimalMultiply,
  decimalToNumberAtLeast
} from "./decimal-math.mjs";

const MAX_MARKUP_PERCENT = 1000;

export function roundPrice(value) {
  // Compatibility name retained for existing callers. Do not round supplier
  // prices to a fixed number of decimal places; only make Number conversion
  // conservative so the represented amount is never below the exact decimal.
  return decimalToNumberAtLeast(value);
}

export function resolveUserMarkup(profile, serviceId) {
  const appOverrides = profile?.customServiceMarkupPercents;
  const hasAppOverride = !!appOverrides && Object.prototype.hasOwnProperty.call(appOverrides, serviceId);
  const hasGeneralOverride = profile?.customMarkupPercent !== undefined;
  if (!hasAppOverride && !hasGeneralOverride) {
    return { hasPercentageMarkup: false, percent: null };
  }
  const raw = hasAppOverride ? appOverrides[serviceId] : profile.customMarkupPercent;
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0 || raw > MAX_MARKUP_PERCENT) {
    throw new Error("نسبة الربح الخاصة بهذا العميل غير صالحة. راجع إعدادات التسعير من لوحة الإدارة.");
  }
  return { hasPercentageMarkup: true, percent: raw };
}

function positivePrice(value, label) {
  const price = Number(value);
  if (!Number.isFinite(price) || price <= 0 || price > 100_000_000) {
    throw new Error(label || "سعر الخدمة غير صالح.");
  }
  // Keep the original decimal text whenever it is available (especially for
  // supplierPrice strings); Number is used only for range validation.
  return String(value).trim();
}

function resolveQuantityTierRate(service, quantity) {
  const tiers = service?.quantityTiers;
  if (!Array.isArray(tiers) || tiers.length === 0) {
    throw new Error("شرائح تسعير الخدمة غير مكتملة.");
  }
  const matches = tiers.filter(tier => {
    const minimum = Number(tier?.minQuantity);
    const maximum = Number(tier?.maxQuantity);
    return Number.isSafeInteger(minimum) && Number.isSafeInteger(maximum) &&
      minimum >= 1 && maximum >= minimum && quantity >= minimum && quantity <= maximum;
  });
  if (matches.length !== 1) {
    throw new Error("لم يتم العثور على شريحة سعر واحدة مطابقة للكمية المطلوبة.");
  }
  return positivePrice(matches[0].unitPrice, "سعر الماسة في شريحة الكمية غير صالح.");
}

/**
 * Resolves the package price used by the storefront and order creation.
 * Supplier-backed services use the private supplier cost when a customer
 * percentage is configured. Without a customer percentage, their approved
 * catalog price remains the default. Manual services use their admin-set price.
 */
function calculateServicePackagePriceExact({ service, profile, serviceId = service?.id }) {
  if (!service || typeof service !== "object") throw new Error("بيانات الخدمة غير مكتملة.");
  const storedPrice = positivePrice(service.price, "سعر الخدمة العام في قاعدة البيانات ليس رقماً صالحاً.");
  if (service.pricingMode === "fixed_quantity_rate" || service.pricingMode === "quantity_tiers") return storedPrice;
  const markup = resolveUserMarkup(profile, serviceId);
  if (markup.hasPercentageMarkup) {
    const supplierBacked = String(service.provider || "") === "alayhamcell";
    const rawSupplierPrice = supplierBacked ? service.supplierPrice : null;
    if (supplierBacked && (!Number.isFinite(Number(rawSupplierPrice)) || Number(rawSupplierPrice) <= 0)) {
      throw new Error("تكلفة المورد غير متاحة؛ أوقفنا التسعير حتى لا تُضاف نسبة العميل فوق سعر الكتالوج.");
    }
    const basePrice = supplierBacked
      ? positivePrice(rawSupplierPrice, "تكلفة المورد غير صالحة.")
      : storedPrice;
    return decimalApplyMarkup(basePrice, String(markup.percent));
  }
  const customPrices = profile?.customPrices;
  if (customPrices && Object.prototype.hasOwnProperty.call(customPrices, serviceId)) {
    const fixedPrice = positivePrice(customPrices[serviceId], "السعر الخاص بهذا العميل ليس رقماً صالحاً.");
    if (String(service.provider || "") === "alayhamcell") {
      const supplierCost = service.supplierPrice;
      if (!Number.isFinite(Number(supplierCost)) || Number(supplierCost) <= 0) throw new Error("تكلفة المورد غير متاحة للتحقق من السعر الخاص بهذا العميل.");
      if (decimalCompare(fixedPrice, supplierCost) < 0) throw new Error("السعر الخاص بهذا العميل أقل من تكلفة المورد؛ تم إيقاف التسعير لحماية المتجر.");
    }
    return fixedPrice;
  }
  return storedPrice;
}
export function calculateServicePackagePrice(args) {
  return decimalToNumberAtLeast(calculateServicePackagePriceExact(args));
}

/**
 * Calculates package, unit and total amounts without fixed-six-decimal loss.
 * All positive decimal results are converted upward to Number only at the
 * persistence boundary, never downward below the exact amount.
 */
export function calculateOrderPricing({
  service,
  profile,
  serviceId = service?.id,
  quantity = 1,
  requestedAmount = null
}) {
  if (!service || typeof service !== "object") throw new Error("بيانات الخدمة غير مكتملة.");
  const customAmount = service.allowCustomAmount === true;
  const fixedQuantityRate = service.pricingMode === "fixed_quantity_rate";
  const quantityTiered = service.pricingMode === "quantity_tiers";
  const packageQuantity = customAmount || quantityTiered ? 1 : Number(service.packageQuantity ?? 1);
  if (!Number.isSafeInteger(packageQuantity) || packageQuantity < 1) {
    throw new Error("قيمة كمية الباقة المحفوظة في الخدمة غير صحيحة.");
  }

  const markup = fixedQuantityRate || quantityTiered
    ? { hasPercentageMarkup: false, percent: null }
    : resolveUserMarkup(profile, serviceId);
  const serviceFeeRaw = String(service.serviceFee ?? 0);
  const minimumOrderAmountRaw = String(service.minimumOrderAmount ?? 500);
  const serviceFee = Number(serviceFeeRaw);
  const minimumOrderAmount = Number(minimumOrderAmountRaw);
  if (!Number.isFinite(serviceFee) || serviceFee < 0 || serviceFee > 1_000_000) {
    throw new Error("رسوم الخدمة المحفوظة غير صحيحة.");
  }
  if (!Number.isFinite(minimumOrderAmount) || minimumOrderAmount < 0 || minimumOrderAmount > 100_000_000) {
    throw new Error("الحد الأدنى للطلب غير صالح.");
  }

  let packagePriceExact;
  if (customAmount) {
    const amount = positivePrice(requestedAmount, "المبلغ المطلوب غير صالح.");
    packagePriceExact = markup.hasPercentageMarkup ? decimalApplyMarkup(amount, String(markup.percent)) : amount;
  } else {
    packagePriceExact = calculateServicePackagePriceExact({ service, profile, serviceId });
  }
  const packagePrice = decimalToNumberAtLeast(packagePriceExact);
  const orderQuantity = customAmount ? 1 : Number(quantity);
  // Alayham "amount" products represent monetary top-up denominations and may
  // legitimately expose decimal qtyValues (for example 1.92). All other
  // supplier products, manual services, and quantity-tier services stay integer-only.
  const supplierQtyValues = service.supplierQtyValues;
  const hasFractionalSupplierOptions = Array.isArray(supplierQtyValues)
    ? supplierQtyValues.some(value => Number.isFinite(Number(value)) && !Number.isInteger(Number(value)))
    : !!supplierQtyValues && typeof supplierQtyValues === "object" && !Array.isArray(supplierQtyValues) &&
      ["min", "max", "step"].some(key => supplierQtyValues[key] !== undefined &&
        Number.isFinite(Number(supplierQtyValues[key])) && !Number.isInteger(Number(supplierQtyValues[key])));
  const decimalSupplierAmount = service.provider === "alayhamcell" &&
    hasFractionalSupplierOptions && !fixedQuantityRate && !quantityTiered;
  const minimumQuantity = fixedQuantityRate || quantityTiered ? Number(service.minQuantity ?? 1) : 1;
  const maximumQuantity = fixedQuantityRate || quantityTiered
    ? Number(service.maxQuantity ?? (quantityTiered ? 10_000_000 : 1_000_000_000))
    : 100_000_000;
  const validQuantity = decimalSupplierAmount
    ? Number.isFinite(orderQuantity) && orderQuantity > 0
    : Number.isSafeInteger(orderQuantity);
  const validBounds = decimalSupplierAmount
    ? Number.isFinite(minimumQuantity) && Number.isFinite(maximumQuantity)
    : Number.isSafeInteger(minimumQuantity) && Number.isSafeInteger(maximumQuantity);
  if (!validQuantity || !validBounds || minimumQuantity < 1 ||
      maximumQuantity < minimumQuantity || orderQuantity < minimumQuantity || orderQuantity > maximumQuantity) {
    throw new Error("الكمية المطلوبة غير صالحة.");
  }
  const divisionPlaces = Math.max(36, (packagePriceExact.split(".")[1] || "").length + 30);
  const unitPriceExact = customAmount
    ? packagePriceExact
    : quantityTiered
      ? resolveQuantityTierRate(service, orderQuantity)
      : decimalDivideToScale(packagePriceExact, packageQuantity, divisionPlaces);
  const unitPrice = decimalToNumberAtLeast(unitPriceExact);
  const subtotalBaseExact = customAmount
    ? packagePriceExact
    : quantityTiered
      ? decimalMultiply(unitPriceExact, String(orderQuantity))
      : decimalDivideToScale(decimalMultiply(packagePriceExact, orderQuantity), packageQuantity, divisionPlaces);
  const subtotalExact = decimalAdd(subtotalBaseExact, serviceFeeRaw);
  const totalExact = decimalCompare(subtotalExact, minimumOrderAmountRaw) >= 0 ? subtotalExact : minimumOrderAmountRaw;
  const subtotal = decimalToNumberAtLeast(subtotalExact);
  const total = decimalToNumberAtLeast(totalExact);
  const maximumTotal = fixedQuantityRate || quantityTiered ? 200_000_000 : 100_000_000;
  if (!Number.isFinite(unitPrice) || unitPrice <= 0 || !Number.isFinite(total) || total <= 0 || total > maximumTotal) {
    throw new Error("تعذر حساب إجمالي الطلب. تحقق من سعر الخدمة والكمية.");
  }
  return {
    packageQuantity,
    packagePrice,
    packagePriceExact,
    unitPrice,
    unitPriceExact,
    serviceFee: decimalToNumberAtLeast(serviceFeeRaw),
    serviceFeeExact: serviceFeeRaw,
    minimumOrderAmount: decimalToNumberAtLeast(minimumOrderAmountRaw),
    quantity: orderQuantity,
    subtotal,
    subtotalExact,
    total,
    totalExact,
    hasPercentageMarkup: markup.hasPercentageMarkup,
    appliedMarkupPercent: markup.percent
  };
}

export function isValidCatalogSupplierPrice(value) {
  const price = Number(value);
  return Number.isFinite(price) && price > 0 && price <= 100_000_000 &&
    (typeof value === "number" || (typeof value === "string" && value.trim() !== ""));
}

export function calculateCatalogPrice(supplierPrice, markupPercent) {
  const cost = positivePrice(supplierPrice, "تكلفة المورد غير صالحة.");
  const percent = Number(markupPercent);
  if (!Number.isFinite(percent) || percent < 0 || percent > 500) {
    throw new Error("نسبة ربح الكتالوج يجب أن تكون بين 0 و500%.");
  }
  return decimalApplyMarkupToNumberAtLeast(cost, String(percent));
}
