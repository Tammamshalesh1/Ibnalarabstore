const DEFAULT_WALLET_DEPOSIT_RATES = Object.freeze({
  usdFrom: 164,
  usdToTry: 8190,
  sypFrom: 30000,
  sypToTry: 9080,
  targetCurrency: "TRY"
});

class WalletDepositError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.name = "WalletDepositError";
    this.statusCode = statusCode;
  }
}

function normalizeWalletDepositRates(data = {}) {
  return {
    usdFrom: Number(data.usdFrom ?? DEFAULT_WALLET_DEPOSIT_RATES.usdFrom),
    usdToTry: Number(data.usdToTry ?? DEFAULT_WALLET_DEPOSIT_RATES.usdToTry),
    sypFrom: Number(data.sypFrom ?? DEFAULT_WALLET_DEPOSIT_RATES.sypFrom),
    sypToTry: Number(data.sypToTry ?? DEFAULT_WALLET_DEPOSIT_RATES.sypToTry),
    targetCurrency: "TRY"
  };
}

async function reviewWalletDeposit({ db, admin, requestId, decision, adminUid }) {
  const id = String(requestId || "").trim();
  if (!id || id.length > 150 || !["approved", "rejected"].includes(decision)) {
    throw new WalletDepositError("بيانات مراجعة الإيداع غير صحيحة.", 400);
  }
  if (!db || !admin || !adminUid) {
    throw new WalletDepositError("خدمة مراجعة الإيداع غير متاحة.", 503);
  }

  const FieldValue = admin.firestore.FieldValue;
  let outcome = { ok: true, decision };
  const depositRef = db.collection("depositRequests").doc(id);

  await db.runTransaction(async tx => {
    const depositSnap = await tx.get(depositRef);
    if (!depositSnap.exists) throw new WalletDepositError("طلب الإيداع غير موجود.", 404);

    const deposit = depositSnap.data() || {};
    const uid = String(deposit.userId || "").trim();
    if (!uid || uid.length > 128) throw new WalletDepositError("بيانات صاحب طلب الإيداع غير صالحة.", 409);

    const lockRef = db.collection("depositLocks").doc(uid);
    const statsRef = db.collection("publicStats").doc("daily");
    const lockSnap = await tx.get(lockRef);
    const statsSnap = decision === "approved" ? await tx.get(statsRef) : null;

    if (deposit.status !== "pending") {
      throw new WalletDepositError("تمت مراجعة هذا الطلب مسبقاً.", 409);
    }

    const amount = Number(deposit.amount);
    const currency = String(deposit.currency || "");
    if (!Number.isFinite(amount) || amount <= 0 || !["TRY", "USD", "SYP"].includes(currency)) {
      throw new WalletDepositError("بيانات طلب الإيداع غير صالحة.", 409);
    }

    let creditedAmount = null;
    let paid = 0;
    let remainder = 0;
    let balanceBefore = 0;
    let due = 0;

    if (decision === "approved") {
      const walletRef = db.collection("wallets").doc(uid);
      const ratesRef = db.collection("settings").doc("walletDepositRates");
      const [walletSnap, ratesSnap] = await Promise.all([tx.get(walletRef), tx.get(ratesRef)]);
      const wallet = walletSnap.data() || {};
      const rates = normalizeWalletDepositRates(deposit.walletDepositRate || ratesSnap.data() || {});
      const balances = { TRY: 0, USD: 0, SYP: 0, ...(wallet.balances || {}) };
      const debts = { TRY: 0, USD: 0, SYP: 0, ...(wallet.debts || {}) };

      creditedAmount = amount;
      if (currency === "USD") {
        if (!(rates.usdFrom > 0) || !(rates.usdToTry > 0)) {
          throw new WalletDepositError("سعر تحويل الدولار غير مضبوط.", 409);
        }
        creditedAmount = amount * rates.usdToTry / rates.usdFrom;
      } else if (currency === "SYP") {
        if (!(rates.sypFrom > 0) || !(rates.sypToTry > 0)) {
          throw new WalletDepositError("سعر تحويل الليرة السورية غير مضبوط.", 409);
        }
        creditedAmount = amount * rates.sypToTry / rates.sypFrom;
      }

      creditedAmount = Math.round((creditedAmount + Number.EPSILON) * 100) / 100;
      if (!Number.isFinite(creditedAmount) || creditedAmount <= 0) {
        throw new WalletDepositError("قيمة الرصيد الناتج غير صالحة.", 409);
      }

      balanceBefore = Number(balances.TRY || 0);
      due = Number(debts.TRY || 0);
      paid = (wallet.walletType || "prepaid") === "postpaid" ? Math.min(due, creditedAmount) : 0;
      remainder = creditedAmount - paid;
      debts.TRY = due - paid;
      balances.TRY = balanceBefore + remainder;

      tx.set(walletRef, {
        walletType: wallet.walletType || "prepaid",
        creditLimit: Number(wallet.creditLimit || 0),
        creditLimitCurrency: wallet.creditLimitCurrency || "TRY",
        balances,
        debts,
        updatedAt: FieldValue.serverTimestamp()
      }, { merge: true });

      if (paid > 0) {
        const paymentRef = db.collection("walletTransactions").doc();
        tx.set(paymentRef, {
          userId: uid,
          type: "payment",
          amount: -paid,
          currency: "TRY",
          description: "سداد دين من إيداع المحفظة بعد تحويل العملة",
          amountAppliedToDebt: paid,
          balanceBefore,
          balanceAfter: balanceBefore,
          debtBefore: due,
          debtAfter: due - paid,
          relatedRequestId: id,
          createdAt: FieldValue.serverTimestamp(),
          createdBy: adminUid
        });
      }

      if (remainder > 0) {
        const ledgerRef = db.collection("walletTransactions").doc();
        tx.set(ledgerRef, {
          userId: uid,
          type: "deposit",
          amount: remainder,
          currency: "TRY",
          sourceAmount: amount,
          sourceCurrency: currency,
          creditedAmount,
          walletDepositRate: currency === "USD"
            ? { from: rates.usdFrom, toTry: rates.usdToTry }
            : currency === "SYP"
              ? { from: rates.sypFrom, toTry: rates.sypToTry }
              : { from: 1, toTry: 1 },
          description: "شحن محفظة بعد تحويل عملة الإيداع",
          balanceBefore,
          balanceAfter: balanceBefore + remainder,
          debtBefore: due - paid,
          debtAfter: due - paid,
          relatedRequestId: id,
          createdAt: FieldValue.serverTimestamp(),
          createdBy: adminUid
        });
      }
    }

    if (lockSnap.exists && lockSnap.get("requestId") === id) tx.delete(lockRef);

    if (decision === "approved") {
      const dateKey = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Europe/Istanbul",
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
      }).format(new Date());
      const previous = statsSnap?.exists ? statsSnap.data() : {};
      const sameDay = previous?.dateKey === dateKey;
      tx.set(statsRef, {
        dateKey,
        deposits: (sameDay ? Number(previous?.deposits || 0) : 0) + 1,
        depositAmountTry: (sameDay ? Number(previous?.depositAmountTry || 0) : 0) + Number(creditedAmount || 0),
        shipments: sameDay ? Number(previous?.shipments || 0) : 0,
        shipmentAmounts: sameDay
          ? { TRY: Number(previous?.shipmentAmounts?.TRY || 0), USD: Number(previous?.shipmentAmounts?.USD || 0), SYP: Number(previous?.shipmentAmounts?.SYP || 0) }
          : { TRY: 0, USD: 0, SYP: 0 }
      }, { merge: true });
    }

    const notificationRef = db.collection("users").doc(uid).collection("notifications").doc();
    tx.set(notificationRef, {
      title: decision === "approved" ? "تمت الموافقة على الإيداع" : "تم رفض طلب الإيداع",
      message: decision === "approved"
        ? "تم اعتماد طلب الإيداع وتحديث رصيد محفظتك."
        : "تم رفض طلب الإيداع.",
      kind: "deposit_" + decision,
      read: false,
      createdAt: FieldValue.serverTimestamp()
    });

    tx.update(depositRef, {
      status: decision,
      reviewedAt: FieldValue.serverTimestamp(),
      reviewedBy: adminUid
    });

    outcome = {
      ok: true,
      decision,
      sourceAmount: amount,
      sourceCurrency: currency,
      creditedAmount,
      amountAppliedToDebt: paid,
      amountAddedToBalance: remainder
    };
  });

  return outcome;
}

module.exports = {
  DEFAULT_WALLET_DEPOSIT_RATES,
  WalletDepositError,
  normalizeWalletDepositRates,
  reviewWalletDeposit
};
