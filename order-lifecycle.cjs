"use strict";

const CURRENCIES = new Set(["TRY", "USD", "SYP"]);

// Wallet arithmetic uses decimal text and BigInt; comparisons never use an
// epsilon that could treat an underfunded balance as sufficient.
function moneyParts(value) {
  const raw = typeof value === "number" ? (Number.isFinite(value) ? value.toString() : "") : String(value ?? "").trim();
  const match = /^([+-]?)(\d+)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(raw);
  if (!match) throw new Error("بيانات مالية عشرية غير صالحة.");
  const exponent = Number(match[4] || 0);
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 300) throw new Error("دقة المبلغ المالي خارج الحدود.");
  const fraction = match[3] || "";
  let coefficient = BigInt((match[1] === "-" ? "-" : "") + match[2] + fraction);
  let scale = fraction.length - exponent;
  if (scale < 0) { coefficient *= 10n ** BigInt(-scale); scale = 0; }
  return { coefficient, scale };
}
function moneyAlign(a, b) {
  const scale = Math.max(a.scale, b.scale);
  return { left: a.coefficient * 10n ** BigInt(scale - a.scale), right: b.coefficient * 10n ** BigInt(scale - b.scale), scale };
}
function moneyCompare(a, b) {
  const x = moneyAlign(moneyParts(a), moneyParts(b));
  return x.left < x.right ? -1 : x.left > x.right ? 1 : 0;
}
function moneyText(coefficient, scale) {
  const negative = coefficient < 0n;
  let digits = (negative ? -coefficient : coefficient).toString();
  if (scale) { digits = digits.padStart(scale + 1, "0"); digits = digits.slice(0, -scale) + "." + digits.slice(-scale); }
  return (negative ? "-" : "") + digits;
}
function moneyNext(value, upward) {
  if (value === 0) return upward ? Number.MIN_VALUE : 0;
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, value, false);
  let bits = view.getBigUint64(0, false);
  bits = (value > 0) === upward ? bits + 1n : bits - 1n;
  view.setBigUint64(0, bits, false);
  return view.getFloat64(0, false);
}
function moneyConvert(coefficient, scale, upward) {
  const exact = moneyText(coefficient, scale);
  let value = Number(exact);
  if (!Number.isFinite(value)) throw new Error("المبلغ المالي خارج النطاق.");
  while (upward && moneyCompare(value, exact) < 0) value = moneyNext(value, true);
  while (!upward && moneyCompare(value, exact) > 0) value = moneyNext(value, false);
  return value;
}
function moneyAddUp(a, b) {
  const x = moneyAlign(moneyParts(a), moneyParts(b));
  return moneyConvert(x.left + x.right, x.scale, true);
}
function moneySubtractUp(a, b) {
  const x = moneyAlign(moneyParts(a), moneyParts(b));
  return moneyConvert(x.left - x.right, x.scale, true);
}
function moneySubtractDown(a, b) {
  const x = moneyAlign(moneyParts(a), moneyParts(b));
  return moneyConvert(x.left - x.right, x.scale, false);
}


function planWalletReservation(wallet = {}, currency, amount) {
  if (!CURRENCIES.has(String(currency)) || !Number.isFinite(Number(amount)) || Number(amount) <= 0) {
    throw new Error("Invalid wallet reservation amount or currency.");
  }
  const balances = { TRY: 0, USD: 0, SYP: 0, ...(wallet.balances || {}) };
  const reservedBalances = { TRY: 0, USD: 0, SYP: 0, ...(wallet.reservedBalances || {}) };
  const debts = { TRY: 0, USD: 0, SYP: 0, ...(wallet.debts || {}) };
  const reserved = Number(reservedBalances[currency] || 0);
  if (!Number.isFinite(reserved) || reserved < 0) throw new Error("بيانات الحجز في المحفظة غير سليمة.");
  if ((wallet.walletType || "prepaid") === "prepaid") {
    if (moneyCompare(balances[currency] || 0, moneyAddUp(reserved, amount)) < 0) throw new Error("رصيدك المتاح غير كافٍ.");
  } else if (wallet.walletType === "postpaid") {
    const creditLimit = Number(wallet.creditLimit || 0);
    const currentDebt = Number(debts[currency] || 0);
    const requiredCredit = moneyAddUp(moneyAddUp(currentDebt, reserved), amount);
    if (String(wallet.creditLimitCurrency || "TRY") !== currency ||
        !Number.isFinite(creditLimit) || !Number.isFinite(currentDebt) ||
        moneyCompare(creditLimit, requiredCredit) < 0) {
      throw new Error("الحد الائتماني المتاح غير كافٍ أو بياناته غير صالحة.");
    }
  } else throw new Error("نوع المحفظة غير معروف.");
  reservedBalances[currency] = moneyAddUp(reserved, amount);
  return { balances, reservedBalances, debts };
}

function normalizeSupplierResponseStatus(payload, orderUuid) {
  const wanted = String(orderUuid || "");
  const records = [];
  const seen = new Set();
  const idKeys = ["order_uuid", "uuid", "orderUuid", "order_id", "orderId", "supplier_order_id", "supplierOrderId", "provider_order_id", "providerOrderId"];
  function visit(value, depth) {
    if (!value || typeof value !== "object" || depth > 7 || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    const hasStatusField = ["status", "order_status", "state"].some(key => value[key] !== undefined && value[key] !== null);
    const rawStatus = String(value.status ?? value.order_status ?? value.state ?? "").trim().toLowerCase();
    const status = normalizeSupplierStatus(rawStatus);
    const ids = idKeys.map(key => String(value[key] ?? "").trim()).filter(Boolean);
    const explicitSupplierStyleId = String(value.id ?? "").trim();
    if (/^ID_[A-Za-z0-9_-]+$/i.test(explicitSupplierStyleId)) ids.push(explicitSupplierStyleId);
    const uniqueIds = [...new Set(ids)];
    const isEnvelopeStatus = ["ok", "success", "error"].includes(rawStatus);
    // Count explicit order-status records, including unknown states, but do not
    // mistake an ID-only wrapper object or transport envelope for another order.
    if (hasStatusField && (uniqueIds.length || (rawStatus && !isEnvelopeStatus))) {
      records.push({ ids: uniqueIds, status });
    }
    for (const child of Object.values(value)) visit(child, depth + 1);
  }
  visit(payload, 0);
  const exact = wanted ? records.filter(record => record.ids.includes(wanted)).map(record => record.status) : [];
  // The server checks one order per request. A single returned record can be
  // bound to that request even if the supplier returns its own order_id.
  // Multi-order or conflicting responses are never assigned by position.
  const candidates = exact.length ? exact : (records.length === 1 ? [records[0].status] : []);
  const distinct = [...new Set(candidates)];
  if (distinct.length !== 1) return "unknown";
  return distinct[0];
}

function normalizeSupplierStatus(status) {
  const value = String(status || "").trim().toLowerCase();
  if (["accepted", "done", "successful", "completed", "complete", "finished", "succeeded"].includes(value)) return "accept";
  if (["rejected", "fail"].includes(value)) return "reject";
  return ["accept", "reject", "wait"].includes(value) ? value : "unknown";
}


function extractSupplierOrderId(payload, internalOrderUuid = "") {
  const internal = String(internalOrderUuid || "").trim();
  const keys = ["supplier_order_id", "supplierOrderId", "provider_order_id", "providerOrderId", "order_id", "orderId"];
  const values = new Set();
  const seen = new Set();
  function visit(value, depth) {
    if (!value || typeof value !== "object" || depth > 7 || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    for (const key of keys) {
      const candidate = String(value[key] ?? "").trim();
      if (candidate && candidate !== internal && candidate.length <= 180) values.add(candidate);
    }
    const explicitSupplierStyleId = String(value.id ?? "").trim();
    if (/^ID_[A-Za-z0-9_-]+$/i.test(explicitSupplierStyleId) && explicitSupplierStyleId !== internal) {
      values.add(explicitSupplierStyleId);
    }
    for (const child of Object.values(value)) visit(child, depth + 1);
  }
  visit(payload, 0);
  return values.size === 1 ? [...values][0] : "";
}

function extractSupplierReplay(payload, orderUuid) {
  const wanted = String(orderUuid || "").trim();
  const candidates = [];
  const seen = new Set();
  const idKeys = ["order_uuid", "uuid", "orderUuid", "order_id", "orderId", "supplier_order_id", "supplierOrderId", "provider_order_id", "providerOrderId"];
  function visit(value, depth) {
    if (!value || typeof value !== "object" || depth > 7 || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    if (Object.prototype.hasOwnProperty.call(value, "replay_api")) {
      const ids = idKeys.map(key => String(value[key] ?? "").trim()).filter(Boolean);
      candidates.push({ ids, replay: value.replay_api });
    }
    for (const child of Object.values(value)) visit(child, depth + 1);
  }
  visit(payload, 0);
  const exact = wanted ? candidates.filter(item => item.ids.includes(wanted)) : [];
  const selected = exact.length === 1 ? exact[0] : (!exact.length && candidates.length === 1 ? candidates[0] : null);
  if (!selected || !Array.isArray(selected.replay)) return [];
  const output = [];
  for (const item of selected.replay) {
    const values = typeof item === "string" ? [item] :
      item && typeof item === "object" && Array.isArray(item.replay) ? item.replay :
      item && typeof item === "object" && typeof item.replay === "string" ? [item.replay] : [];
    for (const raw of values) {
      if (typeof raw !== "string" && typeof raw !== "number") continue;
      const value = String(raw ?? "").replace(/[\u0000-\u001F\u007F]/g, " ").trim().slice(0, 500);
      if (value && !output.includes(value)) output.push(value);
      if (output.length >= 20) return output;
    }
  }
  return output;
}
function extractSupplierResponseDetails(payload, orderUuid) {
  const wanted = String(orderUuid || "");
  const matching = [];
  const general = [];
  const seen = new Set();
  const pick = (value, keys) => {
    for (const key of keys) {
      const item = value[key];
      if (item !== undefined && item !== null && String(item).trim()) return String(item).trim();
    }
    return "";
  };
  function visit(value, depth) {
    if (!value || typeof value !== "object" || depth > 7 || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    const id = String(value.order_uuid ?? value.uuid ?? value.orderUuid ?? "");
    const entry = {
      code: pick(value, ["code", "error_code", "errorCode", "status_code", "reason_code", "reasonCode"]),
      message: pick(value, ["message", "status_message", "msg", "error_description", "error_msg", "detail", "error", "description", "reason", "reason_text"])
    };
    if (entry.code || entry.message) {
      if (id && (!wanted || id === wanted)) matching.push(entry);
      else if (!id) general.push(entry);
    }
    for (const child of Object.values(value)) visit(child, depth + 1);
  }
  visit(payload, 0);
  const distinct = (source, key) => [...new Set(source.map(item => item[key]).filter(Boolean))];
  const matchingCodes = distinct(matching, "code");
  const matchingMessages = distinct(matching, "message");
  const codes = matchingCodes.length ? matchingCodes : distinct(general, "code");
  const messages = matchingMessages.length ? matchingMessages : distinct(general, "message");
  return {
    code: codes.length === 1 ? codes[0] : "",
    message: messages.length === 1 ? messages[0] : ""
  };
}

function classifySupplierRejectionMessage(message) {
  const value = String(message || "").trim().toLocaleLowerCase();
  if (!value) return "رفض المورد الطلب. راجع بيانات الطلب وتواصل مع الدعم إذا احتجت المساعدة.";
  const phoneContext = /(رقم|هاتف|موبايل|phone|mobile|msisdn|mtn|operator|telefon|numara)/i.test(value);
  const phoneInvalid = /(غير صحيح|غير صالح|خطأ|لا يتبع|مو تابع|ليس تابع|غير تابع|invalid|incorrect|not valid|does not belong|not belong|wrong|operator mismatch|geçersiz|yanlış|ait değil)/i.test(value);
  if (phoneContext && phoneInvalid) {
    return "رقم الهاتف غير صحيح أو لا يتبع لشركة الاتصالات المطلوبة. تحقق من الرقم والشركة ثم أرسل طلباً جديداً.";
  }
  if (/(حساب|اشتراك|account|subscriber|customer id)/i.test(value) && /(غير صحيح|غير صالح|خطأ|invalid|incorrect|not found|geçersiz|yanlış)/i.test(value)) {
    return "بيانات الحساب أو الاشتراك غير صحيحة. تحقق من البيانات قبل إرسال طلب جديد.";
  }
  if (/(غير متاح|نفد|غير موجود|not available|unavailable|out of stock|not found|mevcut değil)/i.test(value)) {
    return "الخدمة أو المنتج غير متاح لدى المورد حالياً. لا تعاود الطلب قبل التأكد من توفره.";
  }
  return "رفض المورد الطلب. راجع رقم الهاتف والبيانات المدخلة، وتواصل مع الدعم إذا استمر الرفض.";
}

function supplierDetailFields(detail) {
  if (!detail || typeof detail !== "object") return { text: String(detail || ""), diagnostics: {} };
  const text = String(detail.customerMessage || detail.detail || "");
  const diagnostics = {};
  if (detail.code) diagnostics.supplierCode = String(detail.code).slice(0, 80);
  if (detail.message) diagnostics.supplierMessage = String(detail.message).slice(0, 180);
  if (Array.isArray(detail.reply) && detail.reply.length) diagnostics.supplierReply = detail.reply.slice(0, 20).map(value => String(value).slice(0, 500));
  return { text, diagnostics };
}

function planSupplierStatusTransition(order, wallet, supplierStatus, lockActiveOrderId, detail = "") {
  if (!order) return { missing: true, noOp: true };
  if (["completed", "rejected"].includes(String(order.status))) {
    return { noOp: true, terminal: true, status: order.status };
  }
  if (order.fulfillment === "api" && order.reservationStatus !== "held") {
    throw new Error("API supplier order does not have an active wallet reservation.");
  }
  const normalized = normalizeSupplierStatus(supplierStatus);
  const detailFields = supplierDetailFields(detail);
  if (order.supplierStatus === "accept" && ["wait", "unknown"].includes(normalized)) {
    return { noOp: true, status: order.status || "processing", accepted: true };
  }
  if (normalized === "accept") {
    const settlement = planOrderSettlement({ ...order, supplierStatus: "accept" }, wallet || {}, "completed");
    return {
      noOp: false,
      orderPatch: {
        status: "completed",
        supplierStatus: "accept",
        supplierStatusDetail: (detailFields.text || "أكد المورد تنفيذ الشحن بنجاح.").slice(0, 300),
        ...detailFields.diagnostics,
        reservationStatus: settlement.reservationStatus,
      },
      walletPatch: settlement.walletPatch,
      releaseLock: String(lockActiveOrderId || "") === String(order.id || ""),
      notify: true,
      createLedger: settlement.createLedger,
      capturedAmount: settlement.capturedAmount,
      status: "completed",
      completed: true
    };
  }

  if (normalized !== "reject") {
    return {
      noOp: false,
      orderPatch: {
        status: "processing",
        supplierStatus: normalized,
        supplierStatusDetail: detailFields.text.slice(0, 300),
        ...detailFields.diagnostics,
      },
      walletPatch: null,
      releaseLock: false,
      notify: false
    };
  }

  let walletPatch = null;
  let reservationStatus = order.reservationStatus;
  if (order.reservationStatus === "held") {
    if (!wallet) throw new Error("Wallet is missing while releasing a supplier order reservation.");
    const currency = String(order.currency || "");
    const amount = Number(order.amount);
    const held = Number(order.reservedAmount ?? amount);
    const reservedBalances = { TRY: 0, USD: 0, SYP: 0, ...(wallet.reservedBalances || {}) };
    const current = Number(reservedBalances[currency] || 0);
    if (!CURRENCIES.has(currency) || !Number.isFinite(amount) || amount <= 0 ||
        !Number.isFinite(held) || held <= 0 || moneyCompare(current, held) < 0) {
      throw new Error("Wallet reservation does not match the rejected order; manual reconciliation required.");
    }
    reservedBalances[currency] = Math.max(0, moneySubtractUp(current, held));
    walletPatch = { reservedBalances };
    reservationStatus = "released";
  }
  return {
    noOp: false,
    orderPatch: {
      status: "rejected",
      supplierStatus: "reject",
      supplierStatusDetail: (detailFields.text || "رفض المورد الطلب.").slice(0, 300),
      ...detailFields.diagnostics,
      reservationStatus,
    },
    walletPatch,
    releaseLock: String(lockActiveOrderId || "") === String(order.id || ""),
    notify: true,
    status: "rejected",
    released: reservationStatus === "released"
  };
}

function planOrderSettlement(order, wallet = {}, targetStatus, options = {}) {
  if (!["completed", "rejected"].includes(targetStatus)) throw new Error("Unsupported terminal order status.");
  if (!order || ["completed", "rejected"].includes(String(order.status))) throw new Error("Order is already terminal.");
  if (order.fulfillment === "api") {
    if (order.reservationStatus !== "held") throw new Error("API supplier order does not have an active wallet reservation.");
    if (targetStatus === "completed" && order.supplierStatus !== "accept") throw new Error("Only confirmed supplier acceptance can complete an API order.");
    const explicitlyReviewedUnknownRejection = options?.allowUnknownApiRejection === true &&
      targetStatus === "rejected" && order.supplierStatus === "unknown";
    if (targetStatus === "rejected" && order.supplierStatus !== "reject" && !explicitlyReviewedUnknownRejection) {
      throw new Error("Only confirmed supplier rejection can release an API order.");
    }
  }
  const currency = String(order.currency || "");
  const amount = Number(order.amount);
  if (!CURRENCIES.has(currency) || !Number.isFinite(amount) || amount <= 0) {
    throw new Error("قيمة الطلب أو عملته غير صالحة.");
  }
  const balances = { TRY: 0, USD: 0, SYP: 0, ...(wallet.balances || {}) };
  const debts = { TRY: 0, USD: 0, SYP: 0, ...(wallet.debts || {}) };
  const reservedBalances = { TRY: 0, USD: 0, SYP: 0, ...(wallet.reservedBalances || {}) };
  let walletChanged = false;

  if (order.reservationStatus === "held") {
    const held = Number(order.reservedAmount ?? amount);
    const currentReserved = Number(reservedBalances[currency] || 0);
    if (!Number.isFinite(held) || moneyCompare(held, amount) !== 0 || moneyCompare(currentReserved, held) < 0) {
      throw new Error("تعذر مطابقة الحجز مع المحفظة. لم يتم تغيير الطلب أو الرصيد.");
    }
    reservedBalances[currency] = Math.max(0, moneySubtractUp(currentReserved, held));
    walletChanged = true;
  }

  if (targetStatus === "completed") {
    if ((wallet.walletType || "prepaid") === "prepaid") {
      if (moneyCompare(balances[currency] || 0, amount) < 0) {
        throw new Error(order.reservationStatus === "held"
          ? "الرصيد الفعلي لا يغطي المبلغ المحجوز. أوقفنا الإكمال لحماية الحساب."
          : "رصيد المستخدم غير كافٍ لإكمال الطلب القديم.");
      }
      balances[currency] = Math.max(0, moneySubtractDown(balances[currency] || 0, amount));
    } else if (wallet.walletType === "postpaid") {
      const limitCurrency = String(wallet.creditLimitCurrency || "TRY");
      const limit = Number(wallet.creditLimit || 0);
      const nextDebt = moneyAddUp(debts[currency] || 0, amount);
      if (limitCurrency !== currency || !Number.isFinite(limit) || !Number.isFinite(nextDebt) || moneyCompare(nextDebt, limit) > 0) {
        throw new Error("إكمال الطلب يتجاوز الحد الائتماني.");
      }
      debts[currency] = nextDebt;
    } else throw new Error("نوع المحفظة غير معروف.");
    walletChanged = true;
  }

  return {
    walletPatch: walletChanged ? { balances, debts, reservedBalances } : null,
    reservationStatus: targetStatus === "completed" ? "captured" :
      order.reservationStatus === "held" ? "released" : order.reservationStatus,
    createLedger: targetStatus === "completed",
    capturedAmount: targetStatus === "completed" ? amount : 0
  };
}


function istanbulDayKey(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Istanbul", year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return values.year + "-" + values.month + "-" + values.day;
}

function buildAlayhamOrderPath(productId, supplierQty, target, params, orderUuid) {
  const id = String(productId ?? "").trim();
  const uuid = String(orderUuid ?? "").trim();
  const qty = Number(supplierQty);
  if (!id || id.length > 180) throw new Error("Invalid AlayhamCell product ID.");
  if (!Number.isFinite(qty) || qty <= 0) throw new Error("Invalid AlayhamCell quantity.");
  if (!uuid) throw new Error("AlayhamCell order UUID is required.");
  const query = new URLSearchParams();
  query.set("qty", String(supplierQty));
  const playerId = resolveSupplierPlayerId(target, params);
  // playerId is conditional in the supplier documentation; do not send an empty value.
  if (playerId) query.set("playerId", playerId);
  query.set("order_uuid", uuid);
  for (const [rawKey, rawValue] of Object.entries(params || {})) {
    const key = String(rawKey).trim();
    const value = String(rawValue ?? "").trim();
    if (!key || !value) continue;
    const normalizedReservedKey = key.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (["qty", "playerid", "orderuuid"].includes(normalizedReservedKey) || isSupplierPlayerIdParam(key)) continue;
    query.set(key, value);
  }
  return "/client/api/newOrder/" + encodeURIComponent(id) + "/params?" + query.toString();
}

function classifyAlayhamApiErrorCode(code) {
  const value = String(code ?? "").trim();
  if (value === "111") return "wait";
  if (["100", "105", "106", "107", "108", "109", "110", "112", "113", "120", "121", "122", "123", "130"].includes(value)) return "reject";
  return "unknown";
}
function buildSupplierStatusLookup(orderData = {}) {
  const supplierOrderId = String(orderData.supplierOrderId || "").trim();
  if (supplierOrderId) return { id: supplierOrderId, useUuid: false };
  const orderUuid = String(orderData.supplierOrderUuid || "").trim();
  return orderUuid ? { id: orderUuid, useUuid: true } : null;
}

function normalizeSupplierParamKey(key) {
  return String(key || "")
    .normalize("NFKC")
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
}

const SUPPLIER_PLAYER_ID_PARAM_KEYS = new Set([
  "playerid", "userid", "uid",
  "الايدي", "الاي دي", "معرفاللاعب", "رقماللاعب",
  "معرفالمستخدم", "رقمالمستخدم"
].map(normalizeSupplierParamKey));

function isSupplierPlayerIdParam(key) {
  return SUPPLIER_PLAYER_ID_PARAM_KEYS.has(normalizeSupplierParamKey(key));
}

function cleanSupplierPlayerIdValue(rawValue) {
  // Strip an optional display label; AlayhamCell player IDs must contain digits only.
  return String(rawValue ?? "").trim().replace(
    /^(?:USER[ _-]*ID|PLAYER[ _-]*ID|UID|معرف\s*المستخدم|رقم\s*المستخدم|معرف\s*اللاعب|رقم\s*اللاعب|الآ?يدي)\s*[:：=#-]\s*/i,
    ""
  ).trim();
}

function isValidSupplierPlayerId(value) {
  const text = String(value ?? "").trim();
  return /^[0-9]{1,500}$/.test(text);
}

function resolveSupplierPlayerId(target, params = {}) {
  const explicitTarget = String(target ?? "").trim();
  if (explicitTarget) {
    const value = cleanSupplierPlayerIdValue(explicitTarget);
    if (isValidSupplierPlayerId(value)) return value;
  }
  // The stored/display target may contain several labelled fields (for example,
  // "playerId: 141714 | server: EU"). If it is not itself a bare numeric ID,
  // continue to the original structured supplier parameters instead of failing.
  for (const [key, rawValue] of Object.entries(params || {})) {
    if (!isSupplierPlayerIdParam(key)) continue;
    const value = cleanSupplierPlayerIdValue(rawValue);
    if (isValidSupplierPlayerId(value)) return value;
  }
  return "";
}

function shouldDispatchSupplierOrder(prepared) {
  return Boolean(prepared && prepared.existing !== true);
}

module.exports = {
  planWalletReservation,
  normalizeSupplierStatus,
  normalizeSupplierResponseStatus,
  extractSupplierOrderId,
  extractSupplierResponseDetails,
  extractSupplierReplay,
  classifySupplierRejectionMessage,
  planSupplierStatusTransition,
  planOrderSettlement,
  shouldDispatchSupplierOrder,
  resolveSupplierPlayerId,
  isValidSupplierPlayerId,
  isSupplierPlayerIdParam,
  buildSupplierStatusLookup,
  buildAlayhamOrderPath,
  classifyAlayhamApiErrorCode,
  istanbulDayKey
};
