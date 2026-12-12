/**
 * Shared storefront/order pricing rules.
 * AlayhamCell service.price is the customer price after the catalog markup;
 * when a user-specific percentage exists, calculate it from the saved supplier
 * cost instead so the user's percentage replaces (rather than compounds with)
 * the catalog percentage.
 */
export function getUserMarkupBasePrice(service) {
  const savedPrice = Number(service?.price);
  if (
    service?.provider === "alayhamcell" &&
    service?.allowCustomAmount !== true &&
    String(service?.supplierCurrency ?? "").trim().toUpperCase() === String(service?.currency ?? "").trim().toUpperCase()
  ) {
    const supplierPrice = Number(service?.supplierPrice);
    if (Number.isFinite(supplierPrice) && supplierPrice > 0) return supplierPrice;
  }
  return savedPrice;
}

export function calculateUserServicePrice(service, profile, amountOverride) {
  const serviceId = String(service?.id ?? "");
  const appOverrides = profile?.customServiceMarkupPercents;
  const hasAppOverride = !!appOverrides && Object.prototype.hasOwnProperty.call(appOverrides, serviceId);
  const appPercent = hasAppOverride ? Number(appOverrides[serviceId]) : NaN;
  const generalPercent = Number(profile?.customMarkupPercent);
  const hasAppPercent = hasAppOverride && Number.isFinite(appPercent) && appPercent >= 0 && appPercent <= 1000;
  const hasGeneralPercent = profile?.customMarkupPercent !== undefined && Number.isFinite(generalPercent) && generalPercent >= 0 && generalPercent <= 1000;
  const hasPercentage = hasAppPercent || hasGeneralPercent;
  const basePrice = amountOverride !== undefined
    ? Number(amountOverride)
    : getUserMarkupBasePrice(service);

  if (hasPercentage) {
    return Number((basePrice * (1 + (hasAppPercent ? appPercent : generalPercent) / 100)).toFixed(6));
  }
  if (amountOverride !== undefined) return basePrice;

  const legacyPrice = Number(profile?.customPrices?.[serviceId]);
  return Number.isFinite(legacyPrice) && legacyPrice > 0 ? legacyPrice : Number(service?.price);
}
