const MAX_MARKUP_PERCENT = 1000;
const PRICE_PRECISION = 1_000_000;

export function roundPrice(value) {
  return Math.round((Number(value) + Number.EPSILON) * PRICE_PRECISION) / PRICE_PRECISION;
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
  return price;
}

/**
 * Resolves the package price used by the storefront and order creation.
 * Supplier-backed services use the private supplier cost when a customer
 * percentage is configured. Without a customer percentage, their approved
 * catalog price remains the default. Manual services use their admin-set price.
 */
export function calculateServicePackagePrice({ service, profile, serviceId = service?.id }) {
  if (!service || typeof service !== "object") throw new Error("بيانات الخدمة غير مكتملة.");
  const storedPrice = positivePrice(service.price, "سعر الخدمة العام في قاعدة البيانات ليس رقماً صالحاً.");
  const markup = resolveUserMarkup(profile, serviceId);
  if (markup.hasPercentageMarkup) {
    const supplierBacked = String(service.provider || "") === "alayhamcell";
    const rawSupplierPrice = supplierBacked ? Number(service.supplierPrice) : NaN;
    if (supplierBacked && (!Number.isFinite(rawSupplierPrice) || rawSupplierPrice <= 0)) {
      throw new Error("تكلفة المورد غير متاحة؛ أوقفنا التسعير حتى لا تُضاف نسبة العميل فوق سعر الكتالوج.");
    }
    const basePrice = supplierBacked
      ? positivePrice(rawSupplierPrice, "تكلفة المورد غير صالحة.")
      : storedPrice;
    return roundPrice(basePrice * (1 + markup.percent / 100));
  }

  const customPrices = profile?.customPrices;
  if (customPrices && Object.prototype.hasOwnProperty.call(customPrices, serviceId)) {
    const fixedPrice = positivePrice(customPrices[serviceId], "السعر الخاص بهذا العميل ليس رقماً صالحاً.");
    if (String(service.provider || "") === "alayhamcell") {
      const supplierCost = Number(service.supplierPrice);
      if (!Number.isFinite(supplierCost) || supplierCost <= 0) {
        throw new Error("تكلفة المورد غير متاحة للتحقق من السعر الخاص بهذا العميل.");
      }
      if (fixedPrice + 0.000001 < supplierCost) {
        throw new Error("السعر الخاص بهذا العميل أقل من تكلفة المورد؛ تم إيقاف التسعير لحماية المتجر.");
      }
    }
    return fixedPrice;
  }
  return storedPrice;
}

/**
 * Calculates the exact unit/package and total amounts for an order.
 * For custom-amount manual services the entered amount is the pricing base,
 * so the configured percentage must affect the amount actually reserved.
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
  const packageQuantity = customAmount ? 1 : Number(service.packageQuantity ?? 1);
  if (!Number.isSafeInteger(packageQuantity) || packageQuantity < 1) {
    throw new Error("قيمة كمية الباقة المحفوظة في الخدمة غير صحيحة.");
  }

  const markup = resolveUserMarkup(profile, serviceId);
  const serviceFee = Number(service.serviceFee ?? 0);
  const minimumOrderAmount = Number(service.minimumOrderAmount ?? 500);
  if (!Number.isFinite(serviceFee) || serviceFee < 0 || serviceFee > 1_000_000) {
    throw new Error("رسوم الخدمة المحفوظة غير صحيحة.");
  }
  if (!Number.isFinite(minimumOrderAmount) || minimumOrderAmount < 0 || minimumOrderAmount > 100_000_000) {
    throw new Error("الحد الأدنى للطلب غير صالح.");
  }

  let packagePrice;
  if (customAmount) {
    const amount = positivePrice(requestedAmount, "المبلغ المطلوب غير صالح.");
    packagePrice = markup.hasPercentageMarkup
      ? roundPrice(amount * (1 + markup.percent / 100))
      : amount;
  } else {
    packagePrice = calculateServicePackagePrice({ service, profile, serviceId });
  }

  const orderQuantity = customAmount ? 1 : Number(quantity);
  if (!Number.isSafeInteger(orderQuantity) || orderQuantity < 1 || orderQuantity > 100_000_000) {
    throw new Error("الكمية المطلوبة غير صالحة.");
  }
  const unitPrice = customAmount ? packagePrice : roundPrice(packagePrice / packageQuantity);
  const subtotal = customAmount ? packagePrice + serviceFee : unitPrice * orderQuantity + serviceFee;
  const total = Math.max(minimumOrderAmount, roundPrice(subtotal));
  if (!Number.isFinite(unitPrice) || unitPrice <= 0 || !Number.isFinite(total) || total <= 0 || total > 100_000_000) {
    throw new Error("تعذر حساب إجمالي الطلب. تحقق من سعر الخدمة والكمية.");
  }
  return {
    packageQuantity,
    packagePrice,
    unitPrice,
    serviceFee,
    minimumOrderAmount,
    quantity: orderQuantity,
    subtotal: roundPrice(subtotal),
    total,
    hasPercentageMarkup: markup.hasPercentageMarkup,
    appliedMarkupPercent: markup.percent
  };
}

export function isValidCatalogSupplierPrice(value) {
  const price = Number(value);
  return Number.isFinite(price) && price > 0 && price <= 100_000_000;
}

export function calculateCatalogPrice(supplierPrice, markupPercent) {
  const cost = positivePrice(supplierPrice, "تكلفة المورد غير صالحة.");
  const percent = Number(markupPercent);
  if (!Number.isFinite(percent) || percent < 0 || percent > 500) {
    throw new Error("نسبة ربح الكتالوج يجب أن تكون بين 0 و500%.");
  }
  return roundPrice(cost * (1 + percent / 100));
}
