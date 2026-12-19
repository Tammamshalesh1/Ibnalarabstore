// Exact base-10 arithmetic for supplier prices and wallet protection.
// Inputs are parsed from their decimal text (never through fixed decimal-place rounding).
function parseDecimal(value) {
  if (value && typeof value === "object" && typeof value.coefficient === "bigint" &&
      Number.isSafeInteger(value.scale) && value.scale >= 0) return normalize(value);
  const raw = typeof value === "number" ? (Number.isFinite(value) ? value.toString() : "") : String(value ?? "").trim();
  const match = /^([+-]?)(\d+)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(raw);
  if (!match) throw new Error("قيمة عشرية غير صالحة.");
  const fraction = match[3] || "";
  const exponent = Number(match[4] || 0);
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 300 || raw.length > 160) throw new Error("دقة السعر خارج الحدود المدعومة.");
  let coefficient = BigInt((match[1] === "-" ? "-" : "") + (match[2] + fraction));
  let scale = fraction.length - exponent;
  if (scale < 0) { coefficient *= 10n ** BigInt(-scale); scale = 0; }
  if (scale > 300) throw new Error("عدد الخانات العشرية يتجاوز الحد الآمن.");
  return normalize({ coefficient, scale });
}
function normalize(value) {
  let { coefficient, scale } = value;
  while (scale > 0 && coefficient % 10n === 0n) { coefficient /= 10n; scale--; }
  return { coefficient, scale };
}
function align(a, b) {
  const scale = Math.max(a.scale, b.scale);
  return {
    left: a.coefficient * 10n ** BigInt(scale - a.scale),
    right: b.coefficient * 10n ** BigInt(scale - b.scale),
    scale
  };
}
function add(a, b) {
  const x = align(parseDecimal(a), parseDecimal(b));
  return normalize({ coefficient: x.left + x.right, scale: x.scale });
}
function subtract(a, b) {
  const x = align(parseDecimal(a), parseDecimal(b));
  return normalize({ coefficient: x.left - x.right, scale: x.scale });
}
function multiply(a, b) {
  const x = parseDecimal(a), y = parseDecimal(b);
  return normalize({ coefficient: x.coefficient * y.coefficient, scale: x.scale + y.scale });
}
function compare(a, b) {
  const x = align(parseDecimal(a), parseDecimal(b));
  return x.left < x.right ? -1 : x.left > x.right ? 1 : 0;
}
function format(value) {
  const x = normalize(value);
  const negative = x.coefficient < 0n;
  let digits = (negative ? -x.coefficient : x.coefficient).toString();
  if (x.scale) {
    digits = digits.padStart(x.scale + 1, "0");
    digits = digits.slice(0, -x.scale) + "." + digits.slice(-x.scale);
  }
  return (negative ? "-" : "") + digits;
}
function divideToScale(a, b, places = 36) {
  const x = parseDecimal(a), y = parseDecimal(b);
  if (y.coefficient === 0n) throw new Error("لا يمكن القسمة على صفر.");
  if (!Number.isSafeInteger(places) || places < 0 || places > 300) throw new Error("دقة القسمة غير صالحة.");
  let numerator = x.coefficient * 10n ** BigInt(y.scale + places);
  let denominator = y.coefficient * 10n ** BigInt(x.scale);
  if (denominator < 0n) { numerator = -numerator; denominator = -denominator; }
  let quotient = numerator / denominator;
  const remainder = numerator % denominator;
  // All supplier prices and checkout totals are non-negative. Round upward so
  // a finite representation can never understate the exact rational result.
  if (remainder !== 0n && numerator > 0n) quotient += 1n;
  return normalize({ coefficient: quotient, scale: places });
}
function nextUp(value) {
  if (!Number.isFinite(value)) return value;
  if (value === 0) return Number.MIN_VALUE;
  const buffer = new ArrayBuffer(8);
  const view = new DataView(buffer);
  view.setFloat64(0, value, false);
  let bits = view.getBigUint64(0, false);
  bits = value > 0 ? bits + 1n : bits - 1n;
  view.setBigUint64(0, bits, false);
  return view.getFloat64(0, false);
}
export function decimalToNumberAtLeast(value) {
  const exact = typeof value === "object" && value && typeof value.coefficient === "bigint" ? normalize(value) : parseDecimal(value);
  let result = Number(format(exact));
  if (!Number.isFinite(result)) throw new Error("المبلغ خارج النطاق العددي الآمن.");
  // Firestore and the wallet currently store numeric amounts. Move to the next
  // representable Number only if nearest conversion would round below the exact
  // decimal amount. This can over-reserve by at most one floating-point ULP.
  while (compare(result.toString(), format(exact)) < 0) result = nextUp(result);
  if (result < 0) throw new Error("المبلغ المحسوب سالب.");
  return result;
}
export function decimalCompare(a, b) { return compare(a, b); }
export function decimalDivideToScale(a, b, places = 36) { return format(divideToScale(a, b, places)); }
export function decimalApplyMarkup(base, percent) {
  const product = multiply(base, add("100", percent));
  return format({ coefficient: product.coefficient, scale: product.scale + 2 });
}
export function decimalAdd(a, b) { return format(add(a, b)); }
export function decimalSubtract(a, b) { return format(subtract(a, b)); }
export function decimalMultiply(a, b) { return format(multiply(a, b)); }
export function decimalMultiplyToNumberAtLeast(a, b) { return decimalToNumberAtLeast(multiply(a, b)); }
export function decimalDivideToNumberAtLeast(a, b) {
  const numerator = parseDecimal(a);
  // Keep enough fractional places relative to the input magnitude so small
  // prices are not rounded up to an arbitrary fixed decimal quantum.
  return decimalToNumberAtLeast(divideToScale(a, b, Math.max(36, numerator.scale + 30)));
}
export function decimalAddToNumberAtLeast(a, b) { return decimalToNumberAtLeast(add(a, b)); }
export function decimalApplyMarkupToNumberAtLeast(base, percent) {
  const product = multiply(base, add("100", percent));
  // Division by 100 is an exact decimal-scale shift, not a rounded division.
  return decimalToNumberAtLeast({ coefficient: product.coefficient, scale: product.scale + 2 });
}
export function decimalCeilToNumber(value, places = 2) {
  const x = parseDecimal(value);
  if (!Number.isSafeInteger(places) || places < 0 || places > 30) throw new Error("دقة التقريب غير صالحة.");
  const factor = 10n ** BigInt(places);
  const scaled = x.coefficient * factor / 10n ** BigInt(x.scale);
  const remainder = x.coefficient * factor % 10n ** BigInt(x.scale);
  const rounded = scaled + (remainder > 0n ? 1n : 0n);
  return decimalToNumberAtLeast({ coefficient: rounded, scale: places });
}
