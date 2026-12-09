"use strict";

const CURRENCIES = new Set(["TRY", "USD", "SYP"]);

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
    const available = Number(balances[currency] || 0) - reserved;
    if (!Number.isFinite(available) || available + 0.000001 < amount) throw new Error("رصيدك المتاح غير كافٍ.");
  } else if (wallet.walletType === "postpaid") {
    const creditLimit = Number(wallet.creditLimit || 0);
    const currentDebt = Number(debts[currency] || 0);
    const creditAvailable = creditLimit - currentDebt - reserved;
    if (String(wallet.creditLimitCurrency || "TRY") !== currency ||
        !Number.isFinite(creditLimit) || !Number.isFinite(currentDebt) ||
        !Number.isFinite(creditAvailable) || creditAvailable + 0.000001 < amount) {
      throw new Error("الحد الائتماني المتاح غير كافٍ أو بياناته غير صالحة.");
    }
  } else throw new Error("نوع المحفظة غير معروف.");
  reservedBalances[currency] = reserved + amount;
  return { balances, reservedBalances, debts };
}

function normalizeSupplierResponseStatus(payload, orderUuid) {
  const wanted = String(orderUuid || "");
  const identified = [];
  const anonymous = [];
  const seen = new Set();
  function visit(value, depth) {
    if (!value || typeof value !== "object" || depth > 7 || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    const id = String(value.order_uuid ?? value.uuid ?? value.orderUuid ?? "");
    const status = String(value.status ?? value.order_status ?? value.state ?? "").trim().toLowerCase();
    if (status) {
      if (id) {
        if (!wanted || id === wanted) identified.push(status);
      } else anonymous.push(status);
    }
    for (const child of Object.values(value)) visit(child, depth + 1);
  }
  visit(payload, 0);
  const candidates = wanted && identified.length ? identified : (!identified.length && anonymous.length === 1 ? anonymous : !wanted ? [...identified, ...anonymous] : []);
  const distinct = [...new Set(candidates)];
  if (distinct.length !== 1) return "unknown";
  return normalizeSupplierStatus(distinct[0]);
}

function normalizeSupplierStatus(status) {
  const value = String(status || "").trim().toLowerCase();
  if (value === "accepted") return "accept";
  if (value === "rejected") return "reject";
  return ["accept", "reject", "wait"].includes(value) ? value : "unknown";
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
  if (order.supplierStatus === "accept" && ["wait", "unknown"].includes(normalized)) {
    return { noOp: true, status: order.status || "processing", accepted: true };
  }
  if (normalized !== "reject") {
    return {
      noOp: false,
      orderPatch: {
        status: "processing",
        supplierStatus: normalized,
        supplierStatusDetail: String(detail || "").slice(0, 300),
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
        !Number.isFinite(held) || held <= 0 || current + 0.000001 < held) {
      throw new Error("Wallet reservation does not match the rejected order; manual reconciliation required.");
    }
    reservedBalances[currency] = Math.max(0, current - held);
    walletPatch = { reservedBalances };
    reservationStatus = "released";
  }
  return {
    noOp: false,
    orderPatch: {
      status: "rejected",
      supplierStatus: "reject",
      supplierStatusDetail: String(detail || "Supplier rejected the order").slice(0, 300),
      reservationStatus,
    },
    walletPatch,
    releaseLock: String(lockActiveOrderId || "") === String(order.id || ""),
    notify: true,
    status: "rejected",
    released: reservationStatus === "released"
  };
}

function planOrderSettlement(order, wallet = {}, targetStatus) {
  if (!["completed", "rejected"].includes(targetStatus)) throw new Error("Unsupported terminal order status.");
  if (!order || ["completed", "rejected"].includes(String(order.status))) throw new Error("Order is already terminal.");
  if (order.fulfillment === "api") {
    if (order.reservationStatus !== "held") throw new Error("API supplier order does not have an active wallet reservation.");
    if (targetStatus === "completed" && order.supplierStatus !== "accept") throw new Error("Supplier acceptance is required before completion.");
    if (targetStatus === "rejected" && order.supplierStatus !== "reject") throw new Error("Supplier rejection is required before release.");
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
    if (!Number.isFinite(held) || held !== amount || currentReserved + 0.000001 < held) {
      throw new Error("تعذر مطابقة الحجز مع المحفظة. لم يتم تغيير الطلب أو الرصيد.");
    }
    reservedBalances[currency] = Math.max(0, currentReserved - held);
    walletChanged = true;
  }

  if (targetStatus === "completed") {
    if ((wallet.walletType || "prepaid") === "prepaid") {
      if (Number(balances[currency] || 0) + 0.000001 < amount) {
        throw new Error(order.reservationStatus === "held"
          ? "الرصيد الفعلي لا يغطي المبلغ المحجوز. أوقفنا الإكمال لحماية الحساب."
          : "رصيد المستخدم غير كافٍ لإكمال الطلب القديم.");
      }
      balances[currency] = Number(balances[currency] || 0) - amount;
    } else if (wallet.walletType === "postpaid") {
      const limitCurrency = String(wallet.creditLimitCurrency || "TRY");
      const limit = Number(wallet.creditLimit || 0);
      const nextDebt = Number(debts[currency] || 0) + amount;
      if (limitCurrency !== currency || !Number.isFinite(limit) || !Number.isFinite(nextDebt) || nextDebt > limit + 0.000001) {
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

function shouldDispatchSupplierOrder(prepared) {
  return Boolean(prepared && prepared.existing !== true);
}

module.exports = {
  planWalletReservation,
  normalizeSupplierStatus,
  normalizeSupplierResponseStatus,
  planSupplierStatusTransition,
  planOrderSettlement,
  shouldDispatchSupplierOrder
};
