"use strict";

// One canonical reader for every documented supplier catalog response envelope.
// The supplier payload itself is never mutated or reordered.
function extractSupplierProductRows(response) {
  const candidates = [
    response,
    response?.products,
    response?.data,
    response?.data?.products,
    response?.data?.items,
    response?.items,
    response?.result?.products,
    response?.result?.data
  ];
  return candidates.find(Array.isArray) || null;
}

function normalizeSupplierAvailability(product) {
  if (!product || typeof product !== "object" || Array.isArray(product)) return null;
  const fields = [
    "available", "is_available", "isAvailable", "active", "is_active",
    "status", "status_name", "availability", "availability_status", "stock_status"
  ];
  const availableValues = new Set(["true", "1", "yes", "available", "active", "enabled", "in_stock"]);
  const unavailableValues = new Set(["false", "0", "no", "unavailable", "not_available", "inactive", "disabled", "out_of_stock", "sold_out"]);
  let explicitlyAvailable = false;
  for (const field of fields) {
    const value = product[field];
    if (value === undefined || value === null || value === "") continue;
    if (value === true || value === 1) { explicitlyAvailable = true; continue; }
    if (value === false || value === 0) return false;
    if (typeof value !== "string" && typeof value !== "number") continue;
    const normalized = String(value).trim().toLowerCase().replace(/[\s-]+/g, "_");
    if (unavailableValues.has(normalized)) return false;
    if (availableValues.has(normalized)) explicitlyAvailable = true;
  }
  return explicitlyAvailable ? true : null;
}

/**
 * Classify Turkcell line eligibility without treating a likely offer family as certainty.
 * The user's catalog knowledge says roughly 90% of Fırsat offers are prepaid.
 */
function classifyTurkcellLineType(product) {
  const fields = [
    product?.name, product?.title, product?.category_name, product?.category,
    product?.description, product?.params
  ];
  const searchable = fields.map(value =>
    typeof value === "string" ? value : JSON.stringify(value ?? "")
  ).join(" ").normalize("NFKC").toLocaleLowerCase("tr-TR")
    .replace(/[\u064B-\u065F\u0670]/g, "")
    .replace(/ـ/g, "")
    .replace(/[أإآ]/g, "ا");

  // Negative Arabic invoice phrases mean prepaid; remove them before detecting
  // a positive invoice marker so "بدون فاتورة" is not misread as postpaid.
  const arabicNoInvoicePattern = /(?:بدون|بلا|من\s*دون)\s*(?:ال)?(?:فاتورة|مفوتر(?:ة)?|فوترة)|غير\s*مفوتر(?:ة)?/g;
  const hasArabicNoInvoice = arabicNoInvoicePattern.test(searchable);
  const withoutNegatedInvoice = searchable.replace(arabicNoInvoicePattern, " ");
  const arabicPostpaid = /مفوتر(?:ة)?|(?:على|بنظام)\s*(?:ال)?فاتورة|(?:ال)?فاتورة/.test(withoutNegatedInvoice);
  const explicitlyPostpaid = /\bfatural[ıi](?=$|[^a-zA-Z])|\bpost.?paid\b/.test(searchable) || arabicPostpaid;
  const explicitlyPrepaid = /\bfaturas[ıi]z\b|\bpre.?paid\b|ön\s*ödemeli|on\s*odemeli|مسبق\s*الدفع|مسبقة\s*الدفع|دفع\s*مسبق|مدفوع(?:ة)?\s*مسبق(?:ا)?/.test(searchable) || hasArabicNoInvoice;
  const likelyFirsat = /f[ıi]rsat/.test(searchable);

  if (explicitlyPostpaid && explicitlyPrepaid) {
    return { lineType: "unknown", confidence: 0, status: "conflict", source: "conflicting-explicit-line-type-markers" };
  }
  if (explicitlyPostpaid) {
    return { lineType: "faturali", confidence: 1, status: "confirmed", source: "explicit-supplier-line-type-label" };
  }
  if (explicitlyPrepaid) {
    return { lineType: "faturasiz", confidence: 1, status: "confirmed", source: "explicit-supplier-line-type-label" };
  }
  if (likelyFirsat) {
    return { lineType: "faturasiz", confidence: 0.9, status: "probable", source: "user-informed-firsat-prepaid-prior" };
  }
  return { lineType: "unknown", confidence: 0, status: "unknown", source: "line-type-not-stated" };
}

// Official Turkcell Faturasız Fırsat 4-week retail prices observed on 2026-12-24.
const TURKCELL_FIRSAT_RETAIL_PRICE_TRY = Object.freeze({
  2: 550, 5: 700, 10: 800, 15: 900, 25: 1150, 30: 1250
});

function assessTurkcellCatalogLineTypes(products) {
  if (!Array.isArray(products)) return [];
  const ladderCandidates = assessTurkcellFirsatPriceLadder(products);
  const probablePrepaidIds = new Set(ladderCandidates
    .filter(candidate => candidate.lineTypeCandidate === "faturasiz" && candidate.confidence === "medium-high")
    .map(candidate => String(candidate.id)));
  return products.map(product => {
    const explicit = classifyTurkcellLineType(product);
    const id = String(product?.id ?? product?.product_id ?? "");
    if (explicit.lineType !== "unknown" || !probablePrepaidIds.has(id)) return explicit;
    return {
      lineType: "faturasiz",
      confidence: 0.9,
      status: "probable",
      source: "user-informed-firsat-prepaid-prior+official-retail-price-ladder"
    };
  });
}

function assessTurkcellFirsatPriceLadder(products) {
  if (!Array.isArray(products)) return [];
  const candidates = products.flatMap(product => {
    const name = String(product?.name ?? product?.title ?? "").normalize("NFKC").trim();
    const category = String(product?.category_name ?? product?.category ?? "").trim();
    if (!/^turkcell$/i.test(category)) return [];
    const match = name.match(/^(\d+(?:[.,]\d+)?)\s*GB\s+monthly\s+package$/i);
    if (!match) return [];
    const gb = Number(match[1].replace(",", "."));
    const retail = TURKCELL_FIRSAT_RETAIL_PRICE_TRY[gb];
    const rawPrice = product?.price ?? product?.supplierPrice ?? product?.supplier_price;
    const price = Number(rawPrice);
    if (!retail || !Number.isFinite(price) || price <= 0) return [];
    const deltaPercent = (price / retail - 1) * 100;
    if (Math.abs(deltaPercent) > 8) return [];
    return [{ product, gb, retail, rawPrice, deltaPercent }];
  });
  const matchedDenominations = new Set(candidates.map(item => item.gb)).size;
  const ladderSupported = matchedDenominations >= 3;
  return candidates
    .sort((a, b) => a.gb - b.gb)
    .map(({ product, gb, retail, rawPrice, deltaPercent }) => ({
      id: String(product?.id ?? product?.product_id ?? ""),
      name: String(product?.name ?? product?.title ?? ""),
      category: String(product?.category_name ?? product?.category ?? ""),
      denominationGB: gb,
      supplierRawPrice: rawPrice,
      officialRetailPriceTRY: retail,
      deltaPercent: Number(deltaPercent.toFixed(2)),
      matchedDenominationCount: matchedDenominations,
      familyCandidate: ladderSupported ? "Fırsat-like 4-week prepaid package family" : "unconfirmed monthly package",
      currencyCandidate: ladderSupported ? "TRY" : null,
      lineTypeCandidate: ladderSupported ? "faturasiz" : null,
      confidence: ladderSupported ? "medium-high" : "low",
      contentEquivalenceConfirmed: false,
      missingEvidence: ["minutes", "SMS", "bonus data", "exact eligibility"],
      source: "official-turkcell-faturasiz-firsat-price-ladder",
      referenceDate: "2026-12-24"
    }));
}

function supplierProductId(product) {
  if (!product || typeof product !== "object" || Array.isArray(product)) return "";
  for (const key of ["providerProductId", "provider_product_id", "product_id", "product_code", "sku", "id"]) {
    const value = String(product[key] ?? "").trim();
    if (value) return value;
  }
  return "";
}

function canonicalDecimal(value) {
  const raw = typeof value === "number" ? value.toString() : String(value ?? "").trim();
  if (raw.length > 160) return null;
  const match = /^([+-]?)(\d+)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(raw);
  if (!match) return null;
  const exponent = Number(match[4] || 0);
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 300) return null;
  let digits = (match[2] + (match[3] || "")).replace(/^0+/, "") || "0";
  let scale = (match[3] || "").length - exponent;
  if (scale < 0) { digits += "0".repeat(-scale); scale = 0; }
  while (scale > 0 && digits.endsWith("0")) { digits = digits.slice(0, -1); scale--; }
  return (match[1] === "-" && digits !== "0" ? "-" : "") + digits + ":" + scale;
}

/**
 * Return supplier rows whose stable provider ID is not already in the approved
 * allowlist. Never match by product name: duplicate names are valid products.
 */
function findNewSupplierProducts(approvedProducts, supplierProducts) {
  if (!Array.isArray(approvedProducts) || !Array.isArray(supplierProducts)) {
    throw new TypeError("Expected approved and supplier product arrays.");
  }
  const approvedIds = new Set(approvedProducts.map(supplierProductId).filter(Boolean));
  const seenSupplierIds = new Set();
  const discovered = [];
  for (const product of supplierProducts) {
    const id = supplierProductId(product);
    if (!id || approvedIds.has(id) || seenSupplierIds.has(id)) continue;
    seenSupplierIds.add(id);
    discovered.push(product);
  }
  return discovered;
}

/**
 * Report supplier-cost changes for already-approved IDs. This is informational
 * only: it never mutates the approved rows or treats a price change as a new item.
 */
function findSupplierPriceChanges(approvedProducts, supplierProducts) {
  if (!Array.isArray(approvedProducts) || !Array.isArray(supplierProducts)) {
    throw new TypeError("Expected approved and supplier product arrays.");
  }
  const liveById = new Map();
  for (const product of supplierProducts) {
    const id = supplierProductId(product);
    if (!id || liveById.has(id)) continue;
    liveById.set(id, product);
  }
  const changes = [];
  const seenApprovedIds = new Set();
  for (const approved of approvedProducts) {
    const id = supplierProductId(approved);
    if (!id || seenApprovedIds.has(id)) continue;
    seenApprovedIds.add(id);
    const live = liveById.get(id);
    if (!live) continue;
    const oldPrice = Number(approved.supplierPrice ?? approved.supplier_price);
    const newPrice = Number(live.price ?? live.supplierPrice ?? live.supplier_price);
    if (!Number.isFinite(oldPrice) || oldPrice <= 0 ||
        !Number.isFinite(newPrice) || newPrice <= 0) continue;
    const oldExact = approved.supplierPrice ?? approved.supplier_price;
    const newExact = live.price ?? live.supplierPrice ?? live.supplier_price;
    if (canonicalDecimal(oldExact) === canonicalDecimal(newExact)) continue;
    changes.push({
      id,
      name: String(live.name ?? live.title ?? approved.name ?? ""),
      oldSupplierPrice: oldExact,
      newSupplierPrice: newExact,
      currency: null
    });
  }
  return changes;
}

function stableJson(value) {
  if (Array.isArray(value)) return "[" + value.map(stableJson).join(",") + "]";
  if (value && typeof value === "object") {
    return "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + stableJson(value[key])).join(",") + "}";
  }
  return JSON.stringify(value ?? null);
}

function duplicateServiceKey(product) {
  if (!product || typeof product !== "object") return "";
  const name = String(product.name ?? product.title ?? product.product_name ?? "").normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
  if (!name) return "";
  const quantity = product.qtyValues ?? product.qty_values ?? product.quantity ?? product.qty ?? product.packageQuantity ?? product.package_quantity ?? null;
  return JSON.stringify([name, stableJson(quantity)]);
}

function compareSupplierPrices(left, right) {
  const a = canonicalDecimal(left), b = canonicalDecimal(right);
  if (a === null || b === null) return null;
  const parse = value => {
    const [digits, scaleText] = value.split(":");
    const negative = digits.startsWith("-");
    return { negative, digits: negative ? digits.slice(1) : digits, scale: Number(scaleText) };
  };
  const x = parse(a), y = parse(b);
  if (x.negative !== y.negative) return x.negative ? -1 : 1;
  const scale = Math.max(x.scale, y.scale);
  const ax = BigInt(x.digits + "0".repeat(scale - x.scale));
  const by = BigInt(y.digits + "0".repeat(scale - y.scale));
  const result = ax < by ? -1 : ax > by ? 1 : 0;
  return x.negative ? -result : result;
}

/**
 * Keep the cheapest supplier row for each genuinely equivalent service.
 * Product identity (supplier ID) is preserved on the winning row.
 */
function selectCheapestDuplicateProducts(products) {
  if (!Array.isArray(products)) throw new TypeError("Expected a supplier product array.");
  const winners = new Map();
  const ungrouped = [];
  for (const product of products) {
    const key = duplicateServiceKey(product);
    const price = product?.supplierPrice ?? product?.supplier_price ?? product?.price;
    if (!key) {
      ungrouped.push(product);
      continue;
    }
    const current = winners.get(key);
    if (!current) {
      winners.set(key, product);
      continue;
    }
    const currentPrice = current?.supplierPrice ?? current?.supplier_price ?? current?.price;
    const nextIsPriced = Number.isFinite(Number(price)) && Number(price) > 0 && compareSupplierPrices(price, "0") > 0;
    const currentIsPriced = Number.isFinite(Number(currentPrice)) && Number(currentPrice) > 0 && compareSupplierPrices(currentPrice, "0") > 0;
    const comparison = nextIsPriced && currentIsPriced ? compareSupplierPrices(price, currentPrice) : 0;
    const currentId = supplierProductId(current), nextId = supplierProductId(product);
    if ((nextIsPriced && !currentIsPriced) ||
        (nextIsPriced && currentIsPriced && comparison < 0) ||
        (nextIsPriced === currentIsPriced && comparison === 0 && nextId.localeCompare(currentId) < 0)) winners.set(key, product);
  }
  return [...winners.values(), ...ungrouped];
}

function quantityNumber(product) {
  const raw = product?.qtyValues ?? product?.qty_values ?? product?.quantity ?? product?.qty ?? product?.packageQuantity ?? product?.package_quantity;
  const candidate = Array.isArray(raw) ? (raw.length === 1 ? raw[0] : null) : raw && typeof raw === "object" ? (raw.quantity ?? raw.value ?? raw.amount ?? raw.min) : raw;
  const value = Number(candidate);
  return Number.isFinite(value) && value > 0 ? candidate : null;
}

function decimalParts(value) {
  const canonical = canonicalDecimal(value);
  if (canonical === null) return null;
  const [digits, scaleText] = canonical.split(":");
  const negative = digits.startsWith("-");
  return { numerator: BigInt(negative ? digits.slice(1) : digits) * (negative ? -1n : 1n), scale: Number(scaleText) };
}

function comparePricePerQuantity(left, right) {
  const leftPrice = left?.supplierPrice ?? left?.supplier_price ?? left?.price;
  const rightPrice = right?.supplierPrice ?? right?.supplier_price ?? right?.price;
  const leftQty = quantityNumber(left), rightQty = quantityNumber(right);
  const lp = decimalParts(leftPrice), rp = decimalParts(rightPrice);
  if (!lp || !rp || !leftQty || !rightQty) return null;
  const lq = decimalParts(leftQty), rq = decimalParts(rightQty);
  if (!lq || !rq || lq.numerator <= 0n || rq.numerator <= 0n) return null;
  const leftCross = lp.numerator * rq.numerator;
  const rightCross = rp.numerator * lq.numerator;
  const leftScale = lp.scale + rq.scale, rightScale = rp.scale + lq.scale;
  const scale = Math.max(leftScale, rightScale);
  const a = leftCross * 10n ** BigInt(scale - leftScale);
  const b = rightCross * 10n ** BigInt(scale - rightScale);
  return a < b ? -1 : a > b ? 1 : 0;
}

function selectBestUnitPriceDuplicateProducts(products) {
  if (!Array.isArray(products)) throw new TypeError("Expected a supplier product array.");
  const winners = new Map();
  const ungrouped = [];
  for (const product of products) {
    const name = String(product?.name ?? product?.title ?? product?.product_name ?? "").normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
    const price = product?.supplierPrice ?? product?.supplier_price ?? product?.price;
    if (!name) { ungrouped.push(product); continue; }
    const current = winners.get(name);
    if (!current) { winners.set(name, product); continue; }
    const currentPrice = current?.supplierPrice ?? current?.supplier_price ?? current?.price;
    const nextIsPriced = Number.isFinite(Number(price)) && Number(price) > 0 && compareSupplierPrices(price, "0") > 0;
    const currentIsPriced = Number.isFinite(Number(currentPrice)) && Number(currentPrice) > 0 && compareSupplierPrices(currentPrice, "0") > 0;
    const unitComparison = nextIsPriced && currentIsPriced ? comparePricePerQuantity(product, current) : null;
    const comparison = unitComparison ?? (nextIsPriced && currentIsPriced ? compareSupplierPrices(price, currentPrice) : 0);
    const currentId = supplierProductId(current), nextId = supplierProductId(product);
    if ((nextIsPriced && !currentIsPriced) || (nextIsPriced && currentIsPriced && comparison < 0) ||
      (nextIsPriced === currentIsPriced && comparison === 0 && nextId.localeCompare(currentId) < 0)) winners.set(name, product);
  }
  return [...winners.values(), ...ungrouped];
}


function supplierQuantityNumber(value) {
  const normalized = String(value ?? "").replace(/[٠-٩۰-۹]/g, digit => {
    const code = digit.charCodeAt(0);
    return String(code >= 0x06f0 ? code - 0x06f0 : code - 0x0660);
  }).replace(/٬/g, "").replace(/٫/g, ".");
  const number = Number(normalized);
  return Number.isFinite(number) ? number : null;
}

function supplierQuantityRange(product) {
  const raw = product?.qty_values ?? product?.qtyValues;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const min = supplierQuantityNumber(raw.min), max = supplierQuantityNumber(raw.max);
  if (min === null || max === null || min <= 0 || max < min) return null;
  return { min, max };
}

function supplierNamedQuantity(product) {
  const match = String(product?.name ?? "").match(/^\s*([\d,.]+)\s+/);
  if (!match) return null;
  const value = Number(match[1].replace(/,/g, ""));
  return Number.isFinite(value) && value > 0 ? value : null;
}

function classifySupplierDenomination(product) {
  const name = String(product?.name ?? product?.title ?? "").normalize("NFKC").trim();
  const category = String(product?.category_name ?? product?.categoryName ?? product?.category ?? "").normalize("NFKC").toLowerCase();
  const lower = name.toLowerCase();
  const context = category + " " + lower;
  if (!name) return null;

  // Syriatel and MTN top-up amounts are product denominations, not order quantities.
  // Their currency is deliberately left unspecified until the live comparisons resolve it.
  const rechargeOperator = /syriatel|سيريتل/i.test(context) ? "Syriatel"
    : /\bmtn\b/i.test(context) ? "MTN" : null;
  if (rechargeOperator && (/باقة|recharge|top.?up|تحويل مباشر/i.test(context) || /^(?:syriatel|mtn)$/.test(category))) {
    const rechargeAmount = name.match(/[0-9٠-٩۰-۹]{2,7}/);
    const amount = rechargeAmount ? supplierQuantityNumber(rechargeAmount[0]) : null;
    if (amount !== null && amount > 0) {
      return { type: "mobile_recharge_bundle", operator: rechargeOperator, denomination: amount, source: "operator-and-recharge-package-label" };
    }
  }

  const countryCodes = [
    { pattern: /\bchile\b/i, country: "Chile", code: "56" },
    { pattern: /\bkenya\b/i, country: "Kenya", code: "254" },
    { pattern: /\bcolombia\b/i, country: "Colombia", code: "57" },
    { pattern: /\bsouth\s+africa\b/i, country: "South Africa", code: "27" },
    { pattern: /\b(?:britain|uk|united kingdom)\b/i, country: "United Kingdom", code: "44" },
    { pattern: /\bmalaysia\b/i, country: "Malaysia", code: "60" },
    { pattern: /\bvietnam\b/i, country: "Vietnam", code: "84" },
    { pattern: /\bindonesia\b/i, country: "Indonesia", code: "62" },
    { pattern: /\brussia\b/i, country: "Russia", code: "7" },
    { pattern: /\b(?:thailand|thailanda)\b/i, country: "Thailand", code: "66" },
    { pattern: /\bphilippines\b/i, country: "Philippines", code: "63" },
    { pattern: /\bukraine\b/i, country: "Ukraine", code: "380" },
    { pattern: /\b(?:america|usa|united states)\b/i, country: "United States", code: "1" }
  ];
  const suffixCode = name.match(/(?:\+\s*(\d{1,3})|(\d{1,3})\s*\+)\s*$/);
  const prefixCode = name.match(/^\s*\+\s*(\d{1,3})\b/);
  const numericCode = suffixCode ? (suffixCode[1] || suffixCode[2]) : prefixCode?.[1] || null;
  const countryMatch = countryCodes.find(item => item.pattern.test(name));
  const phoneContext = /number|numbers|gmail|whatsapp|telegram|رقم|ارقام|تلجرام|تليجرام|واتساب/i.test(context);
  if (numericCode && countryMatch && numericCode === countryMatch.code) {
    const whatsappOnlyCategory = /^tiktok numbers$/i.test(category.trim());
    return {
      type: "country_phone_number",
      country: countryMatch.country,
      countryCode: "+" + numericCode,
      ...(whatsappOnlyCategory ? { platform: "WhatsApp", source: "user-confirmed-whatsapp-number-category" } : { source: "country-label-and-calling-code" })
    };
  }
  if (numericCode && !countryMatch && phoneContext) {
    return { type: "country_phone_number", countryCode: "+" + numericCode, source: "phone-service-label-and-calling-code" };
  }

  if (/paycell/i.test(category) || (/paycell/i.test(name) && /lira|₺/i.test(name))) {
    const value = name.match(/\b(\d{2,5})\b/);
    if (value) return { type: "stored_value_card", denomination: Number(value[1]), denominationCurrency: "TRY", source: "user-confirmed-paycell-denomination" };
  }
  if (/t[uü]rk\s*telekom|vodafone|turkcell/i.test(context)) {
    const lira = name.match(/(\d+(?:[.,]\d+)?)\s*(?:tl|lira|₺)(?:\s|$)/i)
      || name.match(/₺\s*(?:t[uü]rk\s*telekom|vodafone|turkcell)?\s*(\d+(?:[.,]\d+)?)/i);
    if (lira) return { type: "stored_value_card", denomination: Number(lira[1].replace(",", ".")), denominationCurrency: "TRY", source: "provider-label-and-lira-denomination" };
  }

  const code = /(?:كود|code)/i.test(name) ? name.match(/(\d+(?:[.,]\d+)?)\s*\$/) : null;
  if (code) {
    return { type: "digital_code", denomination: Number(code[1].replace(",", ".")), denominationCurrency: "USD", source: "product-code-value-not-supplier-price-currency" };
  }
  if (/بطاقات?\s*(?:آيتونز|ايتونز|itunes|apple)/i.test(context)) {
    const card = name.match(/(\d+(?:[.,]\d+)?)\s*\$/);
    if (card) return { type: "gift_card", denomination: Number(card[1].replace(",", ".")), denominationCurrency: "USD", brand: "iTunes", source: "gift-card-label-and-denomination" };
  }
  if (/turkish\s+itunes\s+codes|turkish\s+google\s+codes/i.test(category)) {
    const card = name.match(/\b(\d+(?:[.,]\d+)?)\s*(?:code|kod)\b/i)
      || name.match(/\b(?:code|kod)\s*(\d+(?:[.,]\d+)?)/i);
    if (card) {
      const isGoogle = /google/i.test(category);
      return { type: "gift_card", denomination: Number(card[1].replace(",", ".")), denominationCurrency: "TRY", brand: isGoogle ? "Google Play" : "iTunes", source: "turkish-gift-card-label-and-denomination" };
    }
  }

  if (/free\s*fire/i.test(name) && /\bTR\b/i.test(name)) {
    const diamonds = name.match(/(\d+)\s*\+\s*(\d+)/);
    if (diamonds) {
      const components = [Number(diamonds[1]), Number(diamonds[2])];
      return { type: "game_currency_bundle", region: "TR", denominationComponents: components, totalDenomination: components.reduce((sum, value) => sum + value, 0), unit: "diamonds", source: "confirmed-product-label" };
    }
  }
  if (/free\s*fire/i.test(context)) {
    const diamonds = name.match(/\bfree\s*fire\s*(?:tr\s*)?(\d+)\b/i);
    if (diamonds) return { type: "game_currency_bundle", denomination: Number(diamonds[1]), unit: "diamonds", source: "free-fire-category-denomination" };
  }
  if (/bigo\s*live|بيغو\s*لايف/i.test(name) || /bigo\s*live|بيغو\s*لايف/i.test(category)) {
    const diamonds = name.match(/(\d+)\s*(?:الماسة|ماسة|diamonds?)/i);
    if (diamonds) return { type: "virtual_currency_bundle", denomination: Number(diamonds[1]), unit: "diamonds", source: "product-label" };
  }

  // TikTok coin amounts are explicit virtual-currency content, not order quantity.
  if (/tiktok/i.test(context)) {
    const coins = name.match(/(\d+(?:[,.]\d+)?)\s*coins?\b/i);
    if (coins) return {
      type: "virtual_currency_bundle",
      denomination: Number(coins[1].replace(",", ".")),
      unit: "coins",
      source: "explicit-tiktok-coin-label"
    };
  }

  // Explicit game top-up dollar values describe the product, not supplier price currency.
  if (/age\s*of\s*legends/i.test(context)) {
    const topupValue = name.match(/(\d+(?:[,.]\d+)?)\s*\$/);
    if (topupValue) return {
      type: "game_topup_value",
      denomination: Number(topupValue[1].replace(",", ".")),
      denominationCurrency: "USD",
      source: "explicit-game-topup-dollar-denomination"
    };
  }

  // Explicit in-game units are product content, never order quantity.
  const gameContext = /farlight|delta\s*force|pubg|8\s*ball|pool\s*8|yalla\s*ludo|ludo|mobile\s*legends?|arena\s*breakout|age\s*of\s*legends|brawl\s*star|clash\s*(?:royale|of\s*clans)|blood\s*strike|king\s*of\s*avalon|honor\s*of\s*kings|un\s*dawn|undawn|jawaker|fc\s*mobile|free\s*fire|meyo/i.test(context);
  const turkishFreeFireBundle = /turkish\s*free\s*fire/i.test(context) ? name.match(/(\d+(?:[,.]\d+)?)\s*TR\s*free/i) : null;
  if (turkishFreeFireBundle) return {
    type: "game_currency_bundle",
    denomination: Number(turkishFreeFireBundle[1].replace(",", ".")),
    region: "TR",
    unit: "diamonds",
    source: "confirmed-turkish-free-fire-package-pattern"
  };
  const freeFireJewel = /free\s*fire/i.test(context) ? name.match(/(\d+(?:[,.]\d+)?)\s*free\s*fire\s*jewels?/i) : null;
  if (freeFireJewel) return {
    type: "game_currency_bundle",
    denomination: Number(freeFireJewel[1].replace(",", ".")),
    unit: "jewels",
    source: "explicit-game-product-label"
  };
  const gameBundleParts = name.match(/(\d+(?:[,.]\d+)?)\s*\+\s*(\d+(?:[,.]\d+)?)\s*(?:[a-z\s]{0,20})?(diamonds?|gems?|coins?|cash|gold|UC|CP|RC|jewels?|points?|tokens?)\b/i);
  const gameUnit = name.match(/(\d+(?:[,.]\d+)?)\s*(?:TR\s*)?(?:FC\s*)?(diamonds?|gems?|coins?|cash|gold|UC|CP|RC|jewels?|points?|tokens?)\b/i);
  if (/yalla\s*ludo/i.test(context)) {
    const ludoDiamonds = name.match(/(\d+(?:[,.]\d+)?)\s*(?:yalla\s*ludo\s*)?diamonds?/i);
    if (ludoDiamonds) return {
      type: "game_currency_bundle", denomination: Number(ludoDiamonds[1].replace(",", ".")),
      unit: "diamonds", source: "explicit-game-product-label"
    };
  }
  if (gameContext && gameBundleParts) {
    const components = [Number(gameBundleParts[1].replace(",", ".")), Number(gameBundleParts[2].replace(",", "."))];
    const rawUnit = gameBundleParts[3].toLowerCase();
    const unit = /diamond/.test(rawUnit) ? "diamonds"
      : /gem/.test(rawUnit) ? "gems"
      : /coin/.test(rawUnit) ? "coins"
      : /cash/.test(rawUnit) ? "cash"
      : /gold/.test(rawUnit) ? "gold"
      : /jewel/.test(rawUnit) ? "jewels"
      : /point/.test(rawUnit) ? "points"
      : /token/.test(rawUnit) ? "tokens"
      : rawUnit.toUpperCase();
    return { type: "game_currency_bundle", denominationComponents: components, totalDenomination: components.reduce((sum, value) => sum + value, 0), unit, source: "explicit-game-product-label" };
  }
  if (gameUnit && gameContext) {
    const rawUnit = gameUnit[2].toLowerCase();
    const unit = /diamond/.test(rawUnit) ? "diamonds"
      : /gem/.test(rawUnit) ? "gems"
      : /coin/.test(rawUnit) ? "coins"
      : /cash/.test(rawUnit) ? "cash"
      : /gold/.test(rawUnit) ? "gold"
      : /jewel/.test(rawUnit) ? "jewels"
      : /point/.test(rawUnit) ? "points"
      : /token/.test(rawUnit) ? "tokens"
      : rawUnit.toUpperCase();
    return {
      type: "game_currency_bundle",
      denomination: Number(gameUnit[1].replace(",", ".")),
      unit,
      source: "explicit-game-product-label"
    };
  }

  if (/trc\s*20|bep\s*20|usdt/i.test(context)) {
    const asset = name.match(/(?:USDT\s*(\d+(?:[,.]\d+)?)|(\d+(?:[,.]\d+)?)\s*USDT)\b/i);
    if (asset) return {
      type: "digital_asset_amount",
      denomination: Number((asset[1] || asset[2]).replace(",", ".")),
      unit: "USDT",
      source: "explicit-digital-asset-product-label"
    };
  }

  const dataAmount = name.match(/(\d+(?:[.,]\d+)?)\s*GB\b/i);
  if (dataAmount && /package|paket|aylık|internet|wi[\s-]?fi|turkcell|vodafone|telekom|mtn|syriatel|جيجابايت|انترنت/i.test(context)) {
    const durationMatch = name.match(/(\d+)\s*(?:month|months|ay|أشهر|شهر)/i);
    const arabicSixMonths = /(?:سته|ستة)\s*اشهر/i.test(name);
    return {
      type: "mobile_data_bundle",
      denomination: Number(dataAmount[1].replace(",", ".")),
      unit: "GB",
      durationMonths: durationMatch ? Number(durationMatch[1]) : arabicSixMonths ? 6 : undefined,
      source: "product-label-and-data-unit"
    };
  }
  const minutes = name.match(/(\d+(?:[.,]\d+)?)\s*(?:\bDK\b|\bminutes?\b|\bdakika\b|دقيقة|دقائق)/i);
  if (minutes && (/yurt\s*dişi|uluslararası|international|alo\b|مكالمات|دقائق/i.test(context) ||
      (/\bDK\b/i.test(name) && /turkcell|vodafone|telekom/i.test(context)))) {
    return { type: "voice_minutes_bundle", denomination: Number(minutes[1].replace(",", ".")), unit: "minutes", source: "explicit-call-minute-product-label" };
  }

  if (gameContext && /\b(?:gold\s+)?pass\b/i.test(name)) {
    return { type: "game_pass", source: "explicit-game-pass-product-label" };
  }

  // The supplier's IPTV labels are abbreviated; their meanings were confirmed by the user.
  if (/^iptv\s+day$/i.test(name) && /iptv/i.test(context)) {
    return { type: "subscription_term", duration: 1, unit: "days", source: "user-confirmed-iptv-product-label" };
  }
  if (/^iptv\s+day\s+month$/i.test(name) && /iptv/i.test(context)) {
    return { type: "subscription_term", duration: 1, unit: "months", source: "user-confirmed-iptv-product-label" };
  }

  const durationMatch = name.match(/\b(\d+)\s*(days?|months?|years?|ay|gün|hafta)\b/i)
    || name.match(/(\d+)\s*(أيام|يوم|أشهر|شهر|سنوات|سنة)/i)
    || name.match(/\b(one|a)\s+(day|month|year)\b/i);
  const implicitArabicDuration = !durationMatch && /اشتراك\s*(?:شهر|سنة)/i.test(name)
    ? { 1: /سنة/.test(name) ? "year" : "month" } : null;
  const durationUnitRaw = durationMatch?.[2] || (durationMatch?.[1] && /^(one|a)$/i.test(durationMatch[1]) ? durationMatch[2] : null)
    || implicitArabicDuration?.[1];
  const durationValue = durationMatch
    ? (/^(one|a)$/i.test(durationMatch[1]) ? 1 : Number(durationMatch[1]))
    : implicitArabicDuration ? 1 : null;
  const durationUnit = /day|gün|أيام|يوم/i.test(durationUnitRaw || "") ? "days"
    : /month|ay|أشهر|شهر/i.test(durationUnitRaw || "") ? "months"
    : /year|سنوات|سنة/i.test(durationUnitRaw || "") ? "years" : null;
  const numberServiceTerm = /guaranteed|warranty|renew|numbers?|أرقام|ارقام|رقم|ضمان|تكويد/i.test(context);
  const weeklyMembership = /\bweekly membership\b/i.test(name);
  const monthlyMembership = /\bmonthly membership\b/i.test(name);
  const resolvedDurationValue = durationValue ?? (weeklyMembership ? 7 : monthlyMembership ? 1 : null);
  const resolvedDurationUnit = durationUnit ?? (weeklyMembership ? "days" : monthlyMembership ? "months" : null);
  const subscriptionContext = /subscription|اشتراك|trial|iptv|shahid|tv\b|premium|\bvip\b|membership/i.test(context);
  if (resolvedDurationValue && resolvedDurationUnit && (numberServiceTerm || subscriptionContext)) {
    return {
      type: numberServiceTerm ? "phone_number_service_term" : "subscription_term",
      duration: resolvedDurationValue,
      unit: resolvedDurationUnit,
      source: "explicit-service-duration-label"
    };
  }
  if (subscriptionContext && /trial subscription|subscription trial|اشتراك تجريبي/i.test(context)) {
    return { type: "subscription_plan", plan: "trial", source: "explicit-trial-subscription-label" };
  }

  return null;
}

function classifySupplierQuantity(product) {
  const type = String(product?.product_type ?? product?.productType ?? "");
  const rawOptions = product?.qty_values ?? product?.qtyValues;
  const range = supplierQuantityRange(product);
  const productDenomination = classifySupplierDenomination(product);
  const namedQuantity = productDenomination ? null : supplierNamedQuantity(product);
  if (type === "amount" && range && range.min === range.max) {
    // qty_values is the order-quantity authority. A number in the product name
    // remains product content, not the requested order quantity.
    return { classification: "fixed-package", quantity: range.min, range };
  }
  if (type === "amount" && range && range.min < range.max) {
    // A leading number in an open-amount product name may be its denomination/content,
    // not the quantity ordered. The actual order range comes only from qty_values.
    return { classification: "open-amount", min: range.min, max: range.max, namedQuantity: null };
  }
  if (type === "specificPackage" && Array.isArray(rawOptions) && rawOptions.length) {
    return { classification: "fixed-options", options: rawOptions.map(Number).filter(Number.isFinite) };
  }
  if (type === "package" && range && range.min === range.max) {
    return { classification: "fixed-package", quantity: range.min, range };
  }
  if (type === "package" && range) {
    return { classification: "package-order-range", min: range.min, max: range.max };
  }
  // A number in a package name describes its content/denomination unless the
  // supplier's qty_values explicitly identifies it as the order quantity.
  if (type === "package") return { classification: "package-quantity-unknown" };
  return { classification: "unknown" };
}

function supplierProductContentSignature(product) {
  const denomination = classifySupplierDenomination(product);
  if (denomination) return JSON.stringify(denomination);
  return String(product?.name ?? product?.title ?? "").normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

function compareSupplierQuantityBasis(left, right) {
  const a = classifySupplierQuantity(left), b = classifySupplierQuantity(right);
  if (["fixed-package", "fixed-named-amount"].includes(a.classification) &&
      ["fixed-package", "fixed-named-amount"].includes(b.classification)) {
    if (a.quantity !== b.quantity) return { comparable: false, reason: "different-fixed-package-quantities" };
    const leftContent = supplierProductContentSignature(left);
    const rightContent = supplierProductContentSignature(right);
    return leftContent && leftContent === rightContent
      ? { comparable: true, basis: "same-fixed-package-quantity", quantity: a.quantity }
      : { comparable: false, reason: "different-product-content" };
  }
  if (a.classification === "open-amount" && b.classification === "open-amount") {
    const min = Math.max(a.min, b.min), max = Math.min(a.max, b.max);
    return min <= max
      ? { comparable: true, basis: "overlapping-open-amount-range", min, max, linearityVerified: false }
      : { comparable: false, reason: "non-overlapping-open-amount-ranges" };
  }
  return { comparable: false, reason: "incompatible-or-unverified-quantity-types" };
}

function isExcludedCarrierCategory(value) {
  const normalized = String(value ?? "").normalize("NFKC").toLocaleLowerCase("tr-TR")
    .replace(/[ü]/g, "u").replace(/[ö]/g, "o").replace(/[ş]/g, "s")
    .replace(/[ç]/g, "c").replace(/[ğ]/g, "g").replace(/ı/g, "i")
    .replace(/[أإآ]/g, "ا").replace(/ـ/g, "");
  const latin = normalized.replace(/[^a-z0-9]/g, "");
  const arabic = normalized.replace(/\s+/g, "").replace(/[.,:;_\-]/g, "");
  return /turkcell|turktelekom|turktelecom/.test(latin) ||
    /(?:تركسل|تركسيل|توركسل|توركسيل|تروكسل|تروكسيل|تركتليكوم|تركتيليكوم|تركتيلكوم|تركتليكم|توركتليكوم|توركتيلكوم|توركتليكم|توركتيليكوم|توركتيليكم|ترکسل|ترکسیل|ترکتيليکوم|تورکتيليکوم)/.test(arabic);
}

function isExcludedCarrierProduct(product) {
  if (!product || typeof product !== "object") return false;
  return [
    product.category_name, product.categor_name, product.category, product.categoryName,
    product.parent_category_name, product.parentCategoryName, product.parent_category, product.parentCategory,
    product.name, product.title, product.product_name, product.nameAr, product.name_ar
  ].some(value => isExcludedCarrierCategory(value));
}

function filterProductsToCategories(products, selectedCategories) {
  if (!Array.isArray(products) || !Array.isArray(selectedCategories)) return [];
  const allowed = new Set(selectedCategories.map(value => String(value ?? "").trim()).filter(Boolean));
  return products.filter(product => {
    const category = String(product?.category_name ?? product?.categor_name ?? product?.category ?? product?.categoryName ?? "").trim();
    return category && !isExcludedCarrierProduct(product) && allowed.has(category);
  });
}

module.exports = { assessTurkcellCatalogLineTypes, assessTurkcellFirsatPriceLadder, classifyTurkcellLineType, classifySupplierDenomination, extractSupplierProductRows, normalizeSupplierAvailability, supplierProductId, canonicalDecimal, findNewSupplierProducts, findSupplierPriceChanges, selectCheapestDuplicateProducts, selectBestUnitPriceDuplicateProducts, supplierQuantityRange, supplierNamedQuantity, supplierQuantityNumber, classifySupplierQuantity, compareSupplierQuantityBasis, filterProductsToCategories, isExcludedCarrierCategory, isExcludedCarrierProduct };
