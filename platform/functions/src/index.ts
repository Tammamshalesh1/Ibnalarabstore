import { initializeApp } from "firebase-admin/app";
import { FieldPath, getFirestore, FieldValue } from "firebase-admin/firestore";
import { getAuth } from "firebase-admin/auth";
import { calculateAvailableWalletAmounts } from "./wallet-accounting.js";
import { onCall, HttpsError } from "firebase-functions/v2/https";

initializeApp();
const db = getFirestore();
const STORE_OWNER_ADMIN_UID = "MSch8kbQtcbJd8bZwZUyMqIahcs2";
const allowedCurrencies = ["TRY", "USD", "SYP"] as const;

function readWalletAmountMap(value: unknown, label: string): Record<string, number> {
  const source = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const result: Record<string, number> = {};
  for (const currency of allowedCurrencies) {
    const amount = Number(source[currency] ?? 0);
    if (!Number.isFinite(amount) || amount < 0) {
      throw new HttpsError("failed-precondition", label + " يحتوي قيمة غير صالحة بعملة " + currency + ".");
    }
    result[currency] = amount;
  }
  return result;
}

async function requireAdmin(uid?: string) {
  if (!uid) throw new HttpsError("unauthenticated", "يجب تسجيل الدخول.");
  const snap = await db.collection("users").doc(uid).get();
  if (uid !== STORE_OWNER_ADMIN_UID || !snap.exists || !['admin', 'Admin'].includes(String(snap.data()?.role || ''))) {
    throw new HttpsError("permission-denied", "هذه العملية متاحة للإدارة فقط.");
  }
}

export const adminGetWalletTotals = onCall({ region: "europe-west3", timeoutSeconds: 540, memory: "512MiB" }, async (request) => {
  await requireAdmin(request.auth?.uid);
  const totals = { TRY: 0, USD: 0, SYP: 0 };
  let walletCount = 0;
  let cursor: FirebaseFirestore.QueryDocumentSnapshot | undefined;
  while (true) {
    let walletQuery = db.collection("wallets").orderBy(FieldPath.documentId()).limit(1000);
    if (cursor) walletQuery = walletQuery.startAfter(cursor);
    const page = await walletQuery.get();
    for (const walletDoc of page.docs) {
      const wallet = walletDoc.data();
      if (walletDoc.id === STORE_OWNER_ADMIN_UID || wallet.accountDeleted === true) continue;
      const available = calculateAvailableWalletAmounts(wallet);
      totals.TRY += available.TRY;
      totals.USD += available.USD;
      totals.SYP += available.SYP;
      walletCount += 1;
    }
    if (page.size < 1000) break;
    cursor = page.docs[page.docs.length - 1];
  }
  return { totals, walletCount };
});

export const adminDeleteAccounts = onCall({ region: "europe-west3", timeoutSeconds: 540, memory: "512MiB" }, async (request) => {
  const adminUid = request.auth?.uid;
  await requireAdmin(adminUid);
  const rawUids = request.data?.uids;
  if (!Array.isArray(rawUids) || rawUids.length < 1 || rawUids.length > 50 ||
      rawUids.some((value: unknown) => typeof value !== "string" || !value.trim() || value.length > 128)) {
    throw new HttpsError("invalid-argument", "حدد من حساب واحد إلى 50 حساباً صالحاً في كل دفعة.");
  }
  const uids = Array.from(new Set((rawUids as string[]).map(value => value.trim())));
  if (uids.includes(STORE_OWNER_ADMIN_UID)) {
    throw new HttpsError("failed-precondition", "لا يمكن حذف حساب مالك المتجر الأساسي.");
  }

  const deleted: string[] = [];
  const failed: Array<{ uid: string; reason: string }> = [];
  const auth = getAuth();

  for (const uid of uids) {
    try {
      const walletRef = db.collection("wallets").doc(uid);
      await db.runTransaction(async transaction => {
        const walletSnap = await transaction.get(walletRef);
        if (walletSnap.exists) {
          transaction.set(walletRef, {
            accountDeleted: true,
            accountDeletedAt: FieldValue.serverTimestamp(),
            accountDeletedBy: adminUid
          }, { merge: true });
        }
      });

      let depositCursor: FirebaseFirestore.QueryDocumentSnapshot | undefined;
      while (true) {
        let depositsQuery = db.collection("depositRequests")
          .where("userId", "==", uid)
          .orderBy(FieldPath.documentId())
          .limit(400);
        if (depositCursor) depositsQuery = depositsQuery.startAfter(depositCursor);
        const depositsPage = await depositsQuery.get();
        const pendingDeposits = depositsPage.docs.filter(item => item.data().status === "pending");
        for (let offset = 0; offset < pendingDeposits.length; offset += 400) {
          const batch = db.batch();
          pendingDeposits.slice(offset, offset + 400).forEach(item => {
            batch.update(item.ref, {
              status: "rejected",
              reviewedAt: FieldValue.serverTimestamp(),
              reviewedBy: adminUid
            });
          });
          await batch.commit();
        }
        if (depositsPage.size < 400) break;
        depositCursor = depositsPage.docs[depositsPage.docs.length - 1];
      }

      await db.collection("depositLocks").doc(uid).delete();
      await db.recursiveDelete(db.collection("users").doc(uid));
      const auditRef = db.collection("accountDeletionAudit").doc(uid);
      await auditRef.set({
        uid,
        deletedBy: adminUid,
        deletionStatus: "firestore_cleaned",
        firestoreCleanedAt: FieldValue.serverTimestamp(),
        financialHistoryRetained: true,
        walletArchivedInPlace: true
      }, { merge: true });

      // Delete Auth only after the Firestore archive, pending-deposit handling,
      // lock cleanup, and mandatory audit record have all succeeded. A retry is
      // safe if Auth deletion succeeds but the final audit update is interrupted.
      try {
        await auth.deleteUser(uid);
      } catch (error: any) {
        if (error?.code !== "auth/user-not-found") throw error;
      }

      await auditRef.set({
        deletionStatus: "completed",
        authDeleted: true,
        completedAt: FieldValue.serverTimestamp()
      }, { merge: true });
      deleted.push(uid);
    } catch (error: any) {
      const reason = String(error?.message || "تعذر إكمال حذف الحساب.");
      failed.push({ uid, reason: reason.slice(0, 240) });
    }
  }

  return { deleted, failed };
});

export const adminSetWalletSettings = onCall({ region: "europe-west3" }, async (request) => {
  await requireAdmin(request.auth?.uid);
  const uid = String(request.data?.uid || "");
  const walletType = request.data?.walletType;
  const creditLimit = Number(request.data?.creditLimit ?? 0);
  const creditLimitCurrency = String(request.data?.creditLimitCurrency || "TRY");
  if (!uid || !["prepaid", "postpaid"].includes(walletType) ||
      (uid === STORE_OWNER_ADMIN_UID && walletType !== "prepaid") ||
      !Number.isFinite(creditLimit) || creditLimit < 0 || creditLimit > 100000000 ||
      !allowedCurrencies.includes(creditLimitCurrency as any)) {
    throw new HttpsError("invalid-argument", "إعدادات المحفظة غير صحيحة. محفظة المالك المركزية يجب أن تبقى مسبقة الدفع.");
  }
  const userSnap = await db.collection("users").doc(uid).get();
  if (!userSnap.exists) throw new HttpsError("not-found", "المستخدم غير موجود.");
  const walletRef = db.collection("wallets").doc(uid);
  const effectiveCreditLimit = uid === STORE_OWNER_ADMIN_UID ? 0 : creditLimit;
  const effectiveCreditLimitCurrency = uid === STORE_OWNER_ADMIN_UID ? "TRY" : creditLimitCurrency;
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(walletRef);
    const old = snap.data() || {};
    const existingDebts = old.debts || {};
    const reserved = old.reservedBalances || {};
    if (walletType === "prepaid" &&
        (Object.values(existingDebts).some((value) => Number(value) > 0) ||
         Object.values(reserved).some((value) => Number(value) > 0))) {
      throw new HttpsError("failed-precondition", "لا يمكن تحويل المحفظة إلى مسبقة الدفع قبل تسوية جميع الديون وتحرير المبالغ المحجوزة.");
    }
    if (walletType === "postpaid") {
      if (Object.entries(reserved).some(([currency, value]) => Number(value) > 0 && currency !== creditLimitCurrency)) {
        throw new HttpsError("failed-precondition", "لا يمكن تغيير عملة الحد الائتماني مع وجود مبالغ محجوزة بعملة أخرى.");
      }
      const committed = Number(existingDebts[creditLimitCurrency] || 0) + Number(reserved[creditLimitCurrency] || 0);
      if (committed > creditLimit) throw new HttpsError("failed-precondition", "الحد الائتماني أقل من الديون والمبالغ المحجوزة الحالية.");
    }
    tx.set(walletRef, {
      walletType, creditLimit: effectiveCreditLimit, creditLimitCurrency: effectiveCreditLimitCurrency,
      balances: old.balances || { TRY: 0, USD: 0, SYP: 0 },
      reservedBalances: old.reservedBalances || { TRY: 0, USD: 0, SYP: 0 },
      debts: old.debts || { TRY: 0, USD: 0, SYP: 0 },
      updatedAt: FieldValue.serverTimestamp()
    }, { merge: true });
  });
  return { ok: true };
});

export const ownerFundWallet = onCall({ region: "europe-west3", invoker: "public" }, async (request) => {
  const ownerUid = request.auth?.uid || "";
  await requireAdmin(ownerUid);
  const operationId = String(request.data?.operationId || "");
  const amount = Number(request.data?.amount);
  const currency = String(request.data?.currency || "TRY");
  const note = String(request.data?.note || "").trim().slice(0, 300);
  if (!/^[A-Za-z0-9_-]{8,100}$/.test(operationId) ||
      !Number.isFinite(amount) || amount <= 0 || amount > 100000000 ||
      !allowedCurrencies.includes(currency as any)) {
    throw new HttpsError("invalid-argument", "بيانات تمويل محفظة المالك غير صحيحة.");
  }

  const walletRef = db.collection("wallets").doc(STORE_OWNER_ADMIN_UID);
  const ledgerRef = db.collection("walletTransactions").doc("owner_funding_" + operationId);
  console.info("OWNER_WALLET_FUNDING_STARTED", {
    operationId, ownerUid, amount, currency
  });
  try {
    const result = await db.runTransaction(async (tx) => {
    const [walletSnap, ledgerSnap] = await Promise.all([tx.get(walletRef), tx.get(ledgerRef)]);
    if (ledgerSnap.exists) {
      const prior = ledgerSnap.data() || {};
      if (prior.transferId !== operationId || prior.userId !== STORE_OWNER_ADMIN_UID || prior.createdBy !== ownerUid || prior.amount !== amount || prior.currency !== currency) {
        throw new HttpsError("already-exists", "معرّف عملية التمويل مستخدم مسبقاً.");
      }
      return { ok: true, duplicate: true, transactionId: ledgerRef.id };
    }

    const wallet = walletSnap.data() || {};
    const balances = readWalletAmountMap(wallet.balances, "أرصدة محفظة المالك");
    const debts = readWalletAmountMap(wallet.debts, "ديون محفظة المالك");
    const reserved = readWalletAmountMap(wallet.reservedBalances, "أرصدة المالك المحجوزة");
    if (allowedCurrencies.some(currency => reserved[currency] > balances[currency])) {
      throw new HttpsError("failed-precondition", "المبالغ المحجوزة في محفظة المالك تتجاوز الرصيد المسجل.");
    }
    if (wallet.accountDeleted === true || ![undefined, "prepaid"].includes(wallet.walletType) || Object.values(debts).some(value => value > 0)) {
      throw new HttpsError("failed-precondition", "محفظة المالك المركزية يجب أن تكون مسبقة الدفع وخالية من الديون.");
    }
    const balanceBefore = balances[currency];
    balances[currency] = balanceBefore + amount;
    tx.set(walletRef, {
      walletType: "prepaid",
      creditLimit: 0,
      creditLimitCurrency: "TRY",
      balances,
      reservedBalances: reserved,
      debts,
      updatedAt: FieldValue.serverTimestamp()
    }, { merge: true });
    tx.create(ledgerRef, {
      userId: STORE_OWNER_ADMIN_UID,
      type: "owner_funding",
      amount,
      currency,
      description: note || "تمويل مركزي لمحفظة مالك المتجر",
      balanceBefore,
      balanceAfter: balances[currency],
      debtBefore: 0,
      debtAfter: 0,
      transferId: operationId,
      createdAt: FieldValue.serverTimestamp(),
      createdBy: ownerUid
    });
    return { ok: true, duplicate: false, transactionId: ledgerRef.id };
    });
    console.info("OWNER_WALLET_FUNDING_COMMITTED", {
      operationId, ownerUid, amount, currency,
      transactionId: result.transactionId, duplicate: result.duplicate
    });
    return result;
  } catch (error: any) {
    console.error("OWNER_WALLET_FUNDING_FAILED", {
      operationId, ownerUid, amount, currency,
      code: String(error?.code || "unknown"),
      message: String(error?.message || "Unknown owner wallet funding error").slice(0, 500)
    });
    throw error;
  }
});

export const adminAddWalletBalance = onCall({ region: "europe-west3" }, async (request) => {
  const ownerUid = request.auth?.uid || "";
  await requireAdmin(ownerUid);
  const uid = String(request.data?.uid || "");
  const operationId = String(request.data?.operationId || "");
  const amount = Number(request.data?.amount);
  const currency = String(request.data?.currency || "TRY");
  if (!uid || uid === STORE_OWNER_ADMIN_UID ||
      !/^[A-Za-z0-9_-]{8,100}$/.test(operationId) ||
      !Number.isFinite(amount) || amount <= 0 || amount > 100000000 ||
      !allowedCurrencies.includes(currency as any)) {
    throw new HttpsError("invalid-argument", "بيانات إضافة الرصيد غير صحيحة. تمويل المالك له عملية مستقلة.");
  }

  const userRef = db.collection("users").doc(uid);
  const ownerWalletRef = db.collection("wallets").doc(STORE_OWNER_ADMIN_UID);
  const customerWalletRef = db.collection("wallets").doc(uid);
  const ownerLedgerRef = db.collection("walletTransactions").doc(operationId + "_owner");
  const customerLedgerRef = db.collection("walletTransactions").doc(operationId + "_customer");
  const statsRef = db.collection("publicStats").doc("daily");
  const ratesRef = db.collection("settings").doc("walletDepositRates");

  const result = await db.runTransaction(async (tx) => {
    const [userSnap, ownerWalletSnap, customerWalletSnap, ownerLedgerSnap, customerLedgerSnap, statsSnap, ratesSnap] =
      await Promise.all([
        tx.get(userRef), tx.get(ownerWalletRef), tx.get(customerWalletRef),
        tx.get(ownerLedgerRef), tx.get(customerLedgerRef), tx.get(statsRef), tx.get(ratesRef)
      ]);
    if (ownerLedgerSnap.exists || customerLedgerSnap.exists) {
      const ownerEntry = ownerLedgerSnap.data() || {};
      const customerEntry = customerLedgerSnap.data() || {};
      if (ownerLedgerSnap.exists && customerLedgerSnap.exists &&
          ownerEntry.transferId === operationId && customerEntry.transferId === operationId &&
          ownerEntry.createdBy === ownerUid && customerEntry.createdBy === ownerUid &&
          ownerEntry.userId === STORE_OWNER_ADMIN_UID && customerEntry.userId === uid &&
          ownerEntry.amount === -amount && customerEntry.amount === amount &&
          ownerEntry.currency === currency && customerEntry.currency === currency) {
        return { ok: true, duplicate: true, transferId: operationId };
      }
      throw new HttpsError("already-exists", "معرّف التحويل موجود بسجل غير مكتمل؛ أوقف العملية واطلب مراجعة السجل.");
    }
    if (!userSnap.exists || userSnap.data()?.accountDeleted === true) {
      throw new HttpsError("not-found", "المستخدم غير موجود أو حسابه مؤرشف.");
    }
    if (!ownerWalletSnap.exists) throw new HttpsError("failed-precondition", "محفظة المالك المركزية غير ممولة بعد.");
    const ownerWallet = ownerWalletSnap.data() || {};
    const ownerBalances = readWalletAmountMap(ownerWallet.balances, "أرصدة محفظة المالك");
    const ownerDebts = readWalletAmountMap(ownerWallet.debts, "ديون محفظة المالك");
    const ownerReserved = readWalletAmountMap(ownerWallet.reservedBalances, "أرصدة المالك المحجوزة");
    if (ownerWallet.accountDeleted === true || ![undefined, "prepaid"].includes(ownerWallet.walletType) || Object.values(ownerDebts).some(value => value > 0)) {
      throw new HttpsError("failed-precondition", "محفظة المالك المركزية يجب أن تكون مسبقة الدفع وخالية من الديون.");
    }
    if (allowedCurrencies.some(item => ownerReserved[item] > ownerBalances[item])) {
      throw new HttpsError("failed-precondition", "المبالغ المحجوزة في محفظة المالك تتجاوز الرصيد المسجل.");
    }
    const ownerAvailable = ownerBalances[currency] - ownerReserved[currency];
    if (ownerAvailable < amount) {
      throw new HttpsError("failed-precondition", "رصيد المالك المتاح غير كافٍ لإتمام التحويل.");
    }

    const customerWallet = customerWalletSnap.data() || {};
    if (customerWallet.accountDeleted === true || ![undefined, "prepaid", "postpaid"].includes(customerWallet.walletType)) {
      throw new HttpsError("failed-precondition", "نوع محفظة العميل أو حالتها غير صالحة للتحويل.");
    }
    const customerBalances = readWalletAmountMap(customerWallet.balances, "أرصدة محفظة العميل");
    const customerDebts = readWalletAmountMap(customerWallet.debts, "ديون محفظة العميل");
    const ownerBalanceBefore = ownerBalances[currency];
    const customerBalanceBefore = customerBalances[currency];
    const customerDebtBefore = customerDebts[currency];
    const appliedToDebt = (customerWallet.walletType || "prepaid") === "postpaid"
      ? Math.min(customerDebtBefore, amount) : 0;
    ownerBalances[currency] = ownerBalanceBefore - amount;
    customerDebts[currency] = customerDebtBefore - appliedToDebt;
    customerBalances[currency] = customerBalanceBefore + amount - appliedToDebt;

    const rates = ratesSnap.data() || { usdFrom: 164, usdToTry: 8190, sypFrom: 30000, sypToTry: 9080 };
    let amountTry = amount;
    if (currency === "USD") {
      if (!(Number(rates.usdFrom) > 0) || !(Number(rates.usdToTry) > 0)) throw new HttpsError("failed-precondition", "سعر تحويل الدولار غير مضبوط لإحصائية اليوم.");
      amountTry = amount * Number(rates.usdToTry) / Number(rates.usdFrom);
    } else if (currency === "SYP") {
      if (!(Number(rates.sypFrom) > 0) || !(Number(rates.sypToTry) > 0)) throw new HttpsError("failed-precondition", "سعر تحويل الليرة السورية غير مضبوط لإحصائية اليوم.");
      amountTry = amount * Number(rates.sypToTry) / Number(rates.sypFrom);
    }
    amountTry = Math.round((amountTry + Number.EPSILON) * 100) / 100;
    if (!Number.isFinite(amountTry) || amountTry <= 0) throw new HttpsError("failed-precondition", "قيمة الإحصائية المحوّلة غير صالحة.");

    const dateKey = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Europe/Istanbul", year: "numeric", month: "2-digit", day: "2-digit"
    }).format(new Date());
    const previousStats = statsSnap.exists ? statsSnap.data() || {} : {};
    const sameDay = previousStats.dateKey === dateKey;
    const previousShipmentAmounts = sameDay ? previousStats.shipmentAmounts || {} : {};
    tx.set(ownerWalletRef, { balances: ownerBalances, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    tx.set(customerWalletRef, {
      walletType: customerWallet.walletType || "prepaid",
      creditLimit: Number(customerWallet.creditLimit || 0),
      creditLimitCurrency: customerWallet.creditLimitCurrency || "TRY",
      balances: customerBalances,
      debts: customerDebts,
      updatedAt: FieldValue.serverTimestamp()
    }, { merge: true });
    tx.create(ownerLedgerRef, {
      userId: STORE_OWNER_ADMIN_UID, type: "owner_transfer", amount: -amount, currency,
      description: "تحويل من محفظة المالك إلى حساب العميل",
      balanceBefore: ownerBalanceBefore, balanceAfter: ownerBalances[currency],
      debtBefore: 0, debtAfter: 0, transferId: operationId,
      createdAt: FieldValue.serverTimestamp(), createdBy: ownerUid
    });
    tx.create(customerLedgerRef, {
      userId: uid, type: "admin_credit", amount, currency,
      amountAppliedToDebt: appliedToDebt,
      description: appliedToDebt > 0
        ? "إضافة من الإدارة؛ سداد دين " + appliedToDebt + " " + currency + " وإضافة المتبقي للرصيد"
        : "إضافة رصيد من الإدارة",
      balanceBefore: customerBalanceBefore, balanceAfter: customerBalances[currency],
      debtBefore: customerDebtBefore, debtAfter: customerDebts[currency],
      transferId: operationId, createdAt: FieldValue.serverTimestamp(), createdBy: ownerUid
    });
    tx.set(statsRef, {
      dateKey,
      deposits: (sameDay ? Number(previousStats.deposits || 0) : 0) + 1,
      depositAmountTry: (sameDay ? Number(previousStats.depositAmountTry || 0) : 0) + amountTry,
      shipments: sameDay ? Number(previousStats.shipments || 0) : 0,
      shipmentAmounts: {
        TRY: Number(previousShipmentAmounts.TRY || 0),
        USD: Number(previousShipmentAmounts.USD || 0),
        SYP: Number(previousShipmentAmounts.SYP || 0)
      }
    }, { merge: true });
    return { ok: true, duplicate: false, transferId: operationId, amountAppliedToDebt: appliedToDebt };
  });
  return result;
});

export const adminReviewDeposit = onCall({ region: "europe-west3" }, async (request) => {
  const ownerUid = request.auth?.uid || "";
  await requireAdmin(ownerUid);
  const requestId = String(request.data?.requestId || "");
  const decision = request.data?.decision;
  if (!requestId || requestId.length > 150 || requestId.includes("/") ||
      !["approved", "rejected"].includes(decision)) {
    throw new HttpsError("invalid-argument", "بيانات المراجعة غير صحيحة.");
  }
  const depositRef = db.collection("depositRequests").doc(requestId);
  const result = await db.runTransaction(async (tx) => {
    const depositSnap = await tx.get(depositRef);
    if (!depositSnap.exists) throw new HttpsError("not-found", "طلب الإيداع غير موجود.");
    const deposit = depositSnap.data()!;
    const uid = String(deposit.userId || "");
    if (!uid || uid === STORE_OWNER_ADMIN_UID) {
      throw new HttpsError("failed-precondition", "صاحب طلب الإيداع غير صالح لعملية تحويل المحافظ.");
    }
    if (deposit.status !== "pending") {
      if (deposit.status === decision && decision === "rejected") {
        return { ok: true, duplicate: true, decision, creditedAmount: 0, amountAppliedToDebt: 0, amountAddedToBalance: 0, transferId: null };
      }
      if (deposit.status === "approved" && decision === "approved") {
        const priorOwnerLedgerRef = db.collection("walletTransactions").doc("deposit_" + requestId + "_owner");
        const priorOwnerLedgerSnap = await tx.get(priorOwnerLedgerRef);
        const priorOwnerLedger = priorOwnerLedgerSnap.data() || {};
        if (priorOwnerLedgerSnap.exists && priorOwnerLedger.transferId === "deposit:" + requestId) {
          return { ok: true, duplicate: true, decision, creditedAmount: Number(priorOwnerLedger.creditedAmount || Math.abs(Number(priorOwnerLedger.amount || 0))), transferId: priorOwnerLedger.transferId };
        }
      }
      throw new HttpsError("failed-precondition", "تمت مراجعة هذا الطلب مسبقاً بقرار مختلف أو دون سجل تحويل مكتمل.");
    }

    const lockRef = db.collection("depositLocks").doc(uid);
    const statsRef = db.collection("publicStats").doc("daily");
    const notificationRef = db.collection("users").doc(uid).collection("notifications").doc();
    const lockSnap = await tx.get(lockRef);
    if (lockSnap.exists && lockSnap.data()?.requestId !== requestId) {
      throw new HttpsError("failed-precondition", "قفل الإيداع مرتبط بطلب آخر؛ أوقف المراجعة حتى تتم مطابقة السجل.");
    }
    let creditedAmount = 0;
    let paid = 0;
    let remainder = 0;
    let transferId: string | null = null;

    if (decision === "approved") {
      const userRef = db.collection("users").doc(uid);
      const customerWalletRef = db.collection("wallets").doc(uid);
      const ownerWalletRef = db.collection("wallets").doc(STORE_OWNER_ADMIN_UID);
      const ratesRef = db.collection("settings").doc("walletDepositRates");
      const ownerLedgerRef = db.collection("walletTransactions").doc("deposit_" + requestId + "_owner");
      const paymentLedgerRef = db.collection("walletTransactions").doc("deposit_" + requestId + "_payment");
      const customerLedgerRef = db.collection("walletTransactions").doc("deposit_" + requestId + "_customer");
      const [userSnap, customerWalletSnap, ownerWalletSnap, ratesSnap, statsSnap, ownerLedgerSnap, paymentLedgerSnap, customerLedgerSnap] =
        await Promise.all([
          tx.get(userRef), tx.get(customerWalletRef), tx.get(ownerWalletRef), tx.get(ratesRef), tx.get(statsRef),
          tx.get(ownerLedgerRef), tx.get(paymentLedgerRef), tx.get(customerLedgerRef)
        ]);
      if (!userSnap.exists || userSnap.data()?.accountDeleted === true) {
        throw new HttpsError("not-found", "حساب صاحب طلب الإيداع غير موجود أو مؤرشف.");
      }
      if (ownerLedgerSnap.exists || paymentLedgerSnap.exists || customerLedgerSnap.exists) {
        throw new HttpsError("already-exists", "توجد حركات مرتبطة بهذا الإيداع رغم بقاء الطلب قيد المراجعة؛ أوقف العملية واطلب مراجعة السجل.");
      }
      if (!ownerWalletSnap.exists) throw new HttpsError("failed-precondition", "محفظة المالك المركزية غير ممولة بعد.");
      const amount = Number(deposit.amount);
      const currency = String(deposit.currency || "");
      if (!Number.isFinite(amount) || amount <= 0 || !allowedCurrencies.includes(currency as any)) {
        throw new HttpsError("failed-precondition", "بيانات طلب الإيداع غير صالحة.");
      }
      const hasRateSnapshot = !!deposit.walletDepositRate && typeof deposit.walletDepositRate === "object";
      const storedRates = hasRateSnapshot ? deposit.walletDepositRate : (ratesSnap.data() || {});
      const rates = {
        usdFrom: Number(storedRates.usdFrom ?? (hasRateSnapshot ? NaN : 164)),
        usdToTry: Number(storedRates.usdToTry ?? (hasRateSnapshot ? NaN : 8190)),
        sypFrom: Number(storedRates.sypFrom ?? (hasRateSnapshot ? NaN : 30000)),
        sypToTry: Number(storedRates.sypToTry ?? (hasRateSnapshot ? NaN : 9080))
      };
      creditedAmount = amount;
      if (currency === "USD") {
        if (!(rates.usdFrom > 0) || !(rates.usdToTry > 0)) throw new HttpsError("failed-precondition", "سعر تحويل الدولار غير مضبوط في لقطة طلب الإيداع.");
        creditedAmount = amount * rates.usdToTry / rates.usdFrom;
      } else if (currency === "SYP") {
        if (!(rates.sypFrom > 0) || !(rates.sypToTry > 0)) throw new HttpsError("failed-precondition", "سعر تحويل الليرة السورية غير مضبوط في لقطة طلب الإيداع.");
        creditedAmount = amount * rates.sypToTry / rates.sypFrom;
      }
      creditedAmount = Math.round((creditedAmount + Number.EPSILON) * 100) / 100;
      if (!Number.isFinite(creditedAmount) || creditedAmount <= 0) throw new HttpsError("failed-precondition", "قيمة الرصيد الناتج غير صالحة.");

      const ownerWallet = ownerWalletSnap.data() || {};
      const ownerBalances = readWalletAmountMap(ownerWallet.balances, "أرصدة محفظة المالك");
      const ownerDebts = readWalletAmountMap(ownerWallet.debts, "ديون محفظة المالك");
      const ownerReserved = readWalletAmountMap(ownerWallet.reservedBalances, "أرصدة المالك المحجوزة");
      if (ownerWallet.accountDeleted === true || ![undefined, "prepaid"].includes(ownerWallet.walletType) || Object.values(ownerDebts).some(value => value > 0)) {
        throw new HttpsError("failed-precondition", "محفظة المالك المركزية يجب أن تكون مسبقة الدفع وخالية من الديون.");
      }
      if (allowedCurrencies.some(item => ownerReserved[item] > ownerBalances[item])) {
        throw new HttpsError("failed-precondition", "المبالغ المحجوزة في محفظة المالك تتجاوز الرصيد المسجل.");
      }
      const ownerBalanceBefore = ownerBalances.TRY;
      if (ownerBalanceBefore - ownerReserved.TRY < creditedAmount) {
        throw new HttpsError("failed-precondition", "رصيد المالك المتاح بالليرة التركية غير كافٍ لاعتماد هذا الإيداع.");
      }
      const customerWallet = customerWalletSnap.data() || {};
      if (customerWallet.accountDeleted === true || ![undefined, "prepaid", "postpaid"].includes(customerWallet.walletType)) {
        throw new HttpsError("failed-precondition", "نوع محفظة العميل أو حالتها غير صالحة لاعتماد الإيداع.");
      }
      const customerBalances = readWalletAmountMap(customerWallet.balances, "أرصدة محفظة العميل");
      const customerDebts = readWalletAmountMap(customerWallet.debts, "ديون محفظة العميل");
      const customerBalanceBefore = customerBalances.TRY;
      const debtBefore = customerDebts.TRY;
      paid = (customerWallet.walletType || "prepaid") === "postpaid" ? Math.min(debtBefore, creditedAmount) : 0;
      remainder = creditedAmount - paid;
      ownerBalances.TRY = ownerBalanceBefore - creditedAmount;
      customerDebts.TRY = debtBefore - paid;
      customerBalances.TRY = customerBalanceBefore + remainder;
      transferId = "deposit:" + requestId;

      tx.set(ownerWalletRef, { balances: ownerBalances, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      tx.set(customerWalletRef, {
        walletType: customerWallet.walletType || "prepaid",
        creditLimit: Number(customerWallet.creditLimit || 0),
        creditLimitCurrency: customerWallet.creditLimitCurrency || "TRY",
        balances: customerBalances,
        debts: customerDebts,
        updatedAt: FieldValue.serverTimestamp()
      }, { merge: true });
      tx.create(ownerLedgerRef, {
        userId: STORE_OWNER_ADMIN_UID, type: "owner_deposit_transfer", amount: -creditedAmount, currency: "TRY",
        description: "تمويل إيداع العميل من محفظة المالك المركزية",
        sourceAmount: amount, sourceCurrency: currency, creditedAmount,
        amountAppliedToDebt: paid, amountAddedToBalance: remainder,
        walletDepositRate: currency === "USD" ? { from: rates.usdFrom, toTry: rates.usdToTry }
          : currency === "SYP" ? { from: rates.sypFrom, toTry: rates.sypToTry } : { from: 1, toTry: 1 },
        balanceBefore: ownerBalanceBefore, balanceAfter: ownerBalances.TRY,
        debtBefore: 0, debtAfter: 0, transferId, relatedRequestId: requestId,
        createdAt: FieldValue.serverTimestamp(), createdBy: ownerUid
      });
      if (paid > 0) {
        tx.create(paymentLedgerRef, {
          userId: uid, type: "payment", amount: -paid, currency: "TRY",
          description: "سداد دين من إيداع المحفظة بعد تحويل العملة", amountAppliedToDebt: paid,
          balanceBefore: customerBalanceBefore, balanceAfter: customerBalanceBefore,
          debtBefore, debtAfter: customerDebts.TRY, transferId, relatedRequestId: requestId,
          createdAt: FieldValue.serverTimestamp(), createdBy: ownerUid
        });
      }
      if (remainder > 0) {
        tx.create(customerLedgerRef, {
          userId: uid, type: "deposit", amount: remainder, currency: "TRY",
          sourceAmount: amount, sourceCurrency: currency, creditedAmount,
          walletDepositRate: currency === "USD" ? { from: rates.usdFrom, toTry: rates.usdToTry }
            : currency === "SYP" ? { from: rates.sypFrom, toTry: rates.sypToTry } : { from: 1, toTry: 1 },
          description: "شحن محفظة بعد تحويل عملة الإيداع",
          balanceBefore: customerBalanceBefore, balanceAfter: customerBalances.TRY,
          debtBefore: customerDebts.TRY, debtAfter: customerDebts.TRY,
          transferId, relatedRequestId: requestId,
          createdAt: FieldValue.serverTimestamp(), createdBy: ownerUid
        });
      }
      const dateKey = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Europe/Istanbul", year: "numeric", month: "2-digit", day: "2-digit"
      }).format(new Date());
      const previousStats = statsSnap.exists ? statsSnap.data() || {} : {};
      const sameDay = previousStats.dateKey === dateKey;
      const previousShipmentAmounts = sameDay ? previousStats.shipmentAmounts || {} : {};
      tx.set(statsRef, {
        dateKey,
        deposits: (sameDay ? Number(previousStats.deposits || 0) : 0) + 1,
        depositAmountTry: (sameDay ? Number(previousStats.depositAmountTry || 0) : 0) + creditedAmount,
        shipments: sameDay ? Number(previousStats.shipments || 0) : 0,
        shipmentAmounts: {
          TRY: Number(previousShipmentAmounts.TRY || 0),
          USD: Number(previousShipmentAmounts.USD || 0),
          SYP: Number(previousShipmentAmounts.SYP || 0)
        }
      }, { merge: true });
    } else {
      const amount = Number(deposit.amount);
      const currency = String(deposit.currency || "");
      if (!Number.isFinite(amount) || amount <= 0 || !allowedCurrencies.includes(currency as any)) {
        throw new HttpsError("failed-precondition", "بيانات طلب الإيداع غير صالحة.");
      }
    }

    if (lockSnap.exists && lockSnap.data()?.requestId === requestId) tx.delete(lockRef);
    tx.set(notificationRef, {
      title: decision === "approved" ? "تمت الموافقة على الإيداع" : "تم رفض طلب الإيداع",
      message: decision === "approved" ? "تم اعتماد طلب الإيداع وتحديث رصيد محفظتك." : "تم رفض طلب الإيداع.",
      kind: "deposit_" + decision, read: false, createdAt: FieldValue.serverTimestamp()
    });
    tx.update(depositRef, {
      status: decision,
      reviewedAt: FieldValue.serverTimestamp(),
      reviewedBy: ownerUid,
      ...(decision === "approved" ? {
        creditedAmountTry: creditedAmount,
        amountAppliedToDebt: paid,
        amountAddedToBalance: remainder,
        transferId
      } : {})
    });
    return { ok: true, decision, creditedAmount: decision === "approved" ? creditedAmount : 0,
      amountAppliedToDebt: paid, amountAddedToBalance: remainder, transferId };
  });
  return result;
});

export const adminChangeOrderStatus = onCall({ region: "europe-west3" }, async (request) => {
  await requireAdmin(request.auth?.uid);
  const orderId = String(request.data?.orderId || "");
  const status = request.data?.status;
  if (!orderId || !["pending", "processing", "completed", "rejected"].includes(status)) {
    throw new HttpsError("invalid-argument", "بيانات الطلب غير صحيحة.");
  }
  const orderRef = db.collection("orders").doc(orderId);
  await db.runTransaction(async (tx) => {
    const orderSnap = await tx.get(orderRef);
    if (!orderSnap.exists) throw new HttpsError("not-found", "الطلب غير موجود.");
    const order = orderSnap.data()!;
    if (order.status === "completed" && status !== "completed") {
      throw new HttpsError("failed-precondition", "لا يمكن تغيير حالة طلب مكتمل.");
    }
    if (order.status === "rejected" && status === "completed") {
      throw new HttpsError("failed-precondition", "لا يمكن إكمال طلب مرفوض؛ أنشئ طلباً جديداً بعد المراجعة.");
    }
    if (status === "completed" && order.status !== "completed") {
      const uid = String(order.userId || "");
      const currency = String(order.currency || "");
      const amount = Number(order.amount);
      if (!uid || !allowedCurrencies.includes(currency as any) || !Number.isFinite(amount) || amount <= 0) {
        throw new HttpsError("failed-precondition", "قيمة الطلب أو عملته غير صالحة.");
      }
      const walletRef = db.collection("wallets").doc(uid);
      const walletSnap = await tx.get(walletRef);
      const wallet = walletSnap.data() || {};
      const balances = { TRY: 0, USD: 0, SYP: 0, ...(wallet.balances || {}) };
      const debts = { TRY: 0, USD: 0, SYP: 0, ...(wallet.debts || {}) };
      if ((wallet.walletType || "prepaid") === "prepaid") {
        if (Number(balances[currency as keyof typeof balances] || 0) < amount) {
          throw new HttpsError("failed-precondition", "رصيد المستخدم غير كافٍ لإكمال الطلب.");
        }
        balances[currency as keyof typeof balances] = Number(balances[currency as keyof typeof balances] || 0) - amount;
      } else {
        const limitCurrency = String(wallet.creditLimitCurrency || "TRY");
        const limit = Number(wallet.creditLimit || 0);
        if (limitCurrency !== currency) throw new HttpsError("failed-precondition", "عملة الطلب لا تطابق عملة الحد الائتماني للمحفظة.");
        const nextDebt = Number(debts[currency as keyof typeof debts] || 0) + amount;
        if (nextDebt > limit) throw new HttpsError("failed-precondition", "الطلب يتجاوز الحد الائتماني المتاح.");
        debts[currency as keyof typeof debts] = nextDebt;
      }
      tx.set(walletRef, { balances, debts, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      const ledgerRef = db.collection("walletTransactions").doc();
      tx.set(ledgerRef, {
        userId: uid, type: "purchase", amount: -amount, currency,
        description: "خصم مقابل طلب خدمة", relatedOrderId: orderId,
        createdAt: FieldValue.serverTimestamp(), createdBy: request.auth!.uid
      });
    }
    tx.update(orderRef, { status, reviewedAt: FieldValue.serverTimestamp(), reviewedBy: request.auth!.uid });
  });
  return { ok: true };
});
