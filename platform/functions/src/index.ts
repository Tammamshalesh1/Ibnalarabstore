import { initializeApp } from "firebase-admin/app";
import { FieldPath, getFirestore, FieldValue } from "firebase-admin/firestore";
import { getAuth } from "firebase-admin/auth";
import { calculateAvailableWalletAmounts } from "./wallet-accounting.js";
import { onCall, HttpsError } from "firebase-functions/v2/https";

initializeApp();
const db = getFirestore();
const allowedCurrencies = ["TRY", "USD", "SYP"] as const;
const STORE_OWNER_UID = "MSch8kbQtcbJd8bZwZUyMqIahcs2";

async function requireAdmin(uid?: string) {
  if (!uid) throw new HttpsError("unauthenticated", "يجب تسجيل الدخول.");
  const snap = await db.collection("users").doc(uid).get();
  if (!snap.exists || !['admin', 'Admin'].includes(String(snap.data()?.role || ''))) {
    throw new HttpsError("permission-denied", "هذه العملية متاحة للإدارة فقط.");
  }
}

async function requireStoreOwner(uid?: string) {
  await requireAdmin(uid);
  if (uid !== STORE_OWNER_UID) {
    throw new HttpsError("permission-denied", "هذه العملية متاحة لمالك المتجر فقط.");
  }
}

export const adminGetWalletTotals = onCall({ region: "europe-west3", timeoutSeconds: 540, memory: "512MiB" }, async (request) => {
  await requireStoreOwner(request.auth?.uid);
  const totals = { TRY: 0, USD: 0, SYP: 0 };
  let walletCount = 0;
  let cursor: FirebaseFirestore.QueryDocumentSnapshot | undefined;
  while (true) {
    let walletQuery = db.collection("wallets").orderBy(FieldPath.documentId()).limit(1000);
    if (cursor) walletQuery = walletQuery.startAfter(cursor);
    const page = await walletQuery.get();
    for (const walletDoc of page.docs) {
      const wallet = walletDoc.data();
      if (wallet.accountDeleted === true) continue;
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
  await requireStoreOwner(adminUid);
  const rawUids = request.data?.uids;
  if (!Array.isArray(rawUids) || rawUids.length < 1 || rawUids.length > 50 ||
      rawUids.some((value: unknown) => typeof value !== "string" || !value.trim() || value.length > 128)) {
    throw new HttpsError("invalid-argument", "حدد من حساب واحد إلى 50 حساباً صالحاً في كل دفعة.");
  }
  const uids = Array.from(new Set((rawUids as string[]).map(value => value.trim())));
  if (uids.includes(STORE_OWNER_UID)) {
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
      !Number.isFinite(creditLimit) || creditLimit < 0 || creditLimit > 100000000 ||
      !allowedCurrencies.includes(creditLimitCurrency as any)) {
    throw new HttpsError("invalid-argument", "إعدادات المحفظة غير صحيحة.");
  }
  const userSnap = await db.collection("users").doc(uid).get();
  if (!userSnap.exists) throw new HttpsError("not-found", "المستخدم غير موجود.");
  const walletRef = db.collection("wallets").doc(uid);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(walletRef);
    const old = snap.data() || {};
    const existingDebts = old.debts || {};
    if (walletType === "prepaid" && Object.values(existingDebts).some((value) => Number(value) > 0)) {
      throw new HttpsError("failed-precondition", "لا يمكن تحويل المحفظة إلى مسبقة الدفع قبل تسوية جميع الديون.");
    }
    tx.set(walletRef, {
      walletType, creditLimit, creditLimitCurrency,
      balances: old.balances || { TRY: 0, USD: 0, SYP: 0 },
      debts: old.debts || { TRY: 0, USD: 0, SYP: 0 },
      updatedAt: FieldValue.serverTimestamp()
    }, { merge: true });
  });
  return { ok: true };
});

export const adminAddWalletBalance = onCall({ region: "europe-west3" }, async (request) => {
  await requireAdmin(request.auth?.uid);
  const uid = String(request.data?.uid || "");
  const amount = Number(request.data?.amount);
  const currency = String(request.data?.currency || "TRY");
  if (!uid || !Number.isFinite(amount) || amount <= 0 || amount > 100000000 ||
      !allowedCurrencies.includes(currency as any)) {
    throw new HttpsError("invalid-argument", "بيانات إضافة الرصيد غير صحيحة.");
  }
  const userSnap = await db.collection("users").doc(uid).get();
  if (!userSnap.exists) throw new HttpsError("not-found", "المستخدم غير موجود.");
  const walletRef = db.collection("wallets").doc(uid);
  await db.runTransaction(async (tx) => {
    const walletSnap = await tx.get(walletRef);
    const wallet = walletSnap.data() || {};
    const balances = { TRY: 0, USD: 0, SYP: 0, ...(wallet.balances || {}) };
    const debts = { TRY: 0, USD: 0, SYP: 0, ...(wallet.debts || {}) };
    let appliedToDebt = 0;
    if ((wallet.walletType || "prepaid") === "postpaid") {
      const due = Number(debts[currency as keyof typeof debts] || 0);
      appliedToDebt = Math.min(due, amount);
      debts[currency as keyof typeof debts] = due - appliedToDebt;
    }
    const available = amount - appliedToDebt;
    balances[currency as keyof typeof balances] = Number(balances[currency as keyof typeof balances] || 0) + available;
    tx.set(walletRef, {
      walletType: wallet.walletType || "prepaid",
      creditLimit: Number(wallet.creditLimit || 0),
      creditLimitCurrency: wallet.creditLimitCurrency || "TRY",
      balances, debts, updatedAt: FieldValue.serverTimestamp()
    }, { merge: true });
    const ledgerRef = db.collection("walletTransactions").doc();
    tx.set(ledgerRef, {
      userId: uid, type: "admin_credit", amount, currency,
      amountAppliedToDebt: appliedToDebt,
      description: appliedToDebt > 0 ? `إضافة من الإدارة؛ سداد دين ${appliedToDebt} ${currency} وإضافة المتبقي للرصيد` : "إضافة رصيد من الإدارة",
      createdAt: FieldValue.serverTimestamp(), createdBy: request.auth!.uid
    });
  });
  return { ok: true };
});

export const adminReviewDeposit = onCall({ region: "europe-west3" }, async (request) => {
  await requireAdmin(request.auth?.uid);
  const requestId = String(request.data?.requestId || "");
  const decision = request.data?.decision;
  if (!requestId || !["approved", "rejected"].includes(decision)) {
    throw new HttpsError("invalid-argument", "بيانات المراجعة غير صحيحة.");
  }
  const depositRef = db.collection("depositRequests").doc(requestId);
  await db.runTransaction(async (tx) => {
    const depositSnap = await tx.get(depositRef);
    if (!depositSnap.exists) throw new HttpsError("not-found", "طلب الإيداع غير موجود.");
    const deposit = depositSnap.data()!;
    const lockRef = db.collection("depositLocks").doc(String(deposit.userId || ""));
    const lockSnap = await tx.get(lockRef);
    const statsRef = db.collection("publicStats").doc("daily");
    const statsSnap = decision === "approved" ? await tx.get(statsRef) : null;
    if (deposit.status !== "pending") throw new HttpsError("failed-precondition", "تمت مراجعة هذا الطلب مسبقاً.");
    const uid = String(deposit.userId || "");
    const amount = Number(deposit.amount);
    const currency = String(deposit.currency);
    if (!uid || !Number.isFinite(amount) || amount <= 0 || !allowedCurrencies.includes(currency as any)) {
      throw new HttpsError("failed-precondition", "بيانات طلب الإيداع غير صالحة.");
    }
    if (decision === "approved") {
      const walletRef = db.collection("wallets").doc(uid);
      const ratesRef = db.collection("settings").doc("walletDepositRates");
      const [walletSnap, ratesSnap] = await Promise.all([tx.get(walletRef), tx.get(ratesRef)]);
      const wallet = walletSnap.data() || {};
      const rates = ratesSnap.data() || {};
      const balances = { TRY: 0, USD: 0, SYP: 0, ...(wallet.balances || {}) };
      const debts = { TRY: 0, USD: 0, SYP: 0, ...(wallet.debts || {}) };
      let creditedAmount = amount;
      if (currency === "USD") {
        if (!(Number(rates.usdFrom) > 0) || !(Number(rates.usdToTry) > 0)) throw new HttpsError("failed-precondition", "سعر تحويل الدولار غير مضبوط.");
        creditedAmount = amount * Number(rates.usdToTry) / Number(rates.usdFrom);
      } else if (currency === "SYP") {
        if (!(Number(rates.sypFrom) > 0) || !(Number(rates.sypToTry) > 0)) throw new HttpsError("failed-precondition", "سعر تحويل الليرة السورية غير مضبوط.");
        creditedAmount = amount * Number(rates.sypToTry) / Number(rates.sypFrom);
      }
      creditedAmount = Math.round((creditedAmount + Number.EPSILON) * 100) / 100;
      if (!Number.isFinite(creditedAmount) || creditedAmount <= 0) throw new HttpsError("failed-precondition", "قيمة الرصيد الناتج غير صالحة.");
      const balanceBefore = Number(balances.TRY || 0);
      const due = Number(debts.TRY || 0);
      const paid = (wallet.walletType || "prepaid") === "postpaid" ? Math.min(due, creditedAmount) : 0;
      const remainder = creditedAmount - paid;
      debts.TRY = due - paid;
      balances.TRY = Number(balances.TRY || 0) + remainder;
      tx.set(walletRef, {
        walletType: wallet.walletType || "prepaid",
        creditLimit: Number(wallet.creditLimit || 0),
        creditLimitCurrency: wallet.creditLimitCurrency || "TRY",
        balances, debts, updatedAt: FieldValue.serverTimestamp()
      }, { merge: true });
      if (paid > 0) {
        const paymentRef = db.collection("walletTransactions").doc();
        tx.set(paymentRef, {
          userId: uid, type: "payment", amount: -paid, currency: "TRY",
          description: "سداد دين من إيداع المحفظة بعد تحويل العملة", amountAppliedToDebt: paid,
          balanceBefore, balanceAfter: balanceBefore, debtBefore: due, debtAfter: due - paid,
          relatedRequestId: requestId, createdAt: FieldValue.serverTimestamp(), createdBy: request.auth!.uid
        });
      }
      if (remainder > 0) {
        const ledgerRef = db.collection("walletTransactions").doc();
        tx.set(ledgerRef, {
          userId: uid, type: "deposit", amount: remainder, currency: "TRY",
          sourceAmount: amount, sourceCurrency: currency, creditedAmount,
          walletDepositRate: currency === "USD" ? { from: rates.usdFrom, toTry: rates.usdToTry } : currency === "SYP" ? { from: rates.sypFrom, toTry: rates.sypToTry } : { from: 1, toTry: 1 },
          description: "شحن محفظة بعد تحويل عملة الإيداع", balanceBefore, balanceAfter: balanceBefore + remainder,
          debtBefore: due - paid, debtAfter: due - paid, relatedRequestId: requestId,
          createdAt: FieldValue.serverTimestamp(), createdBy: request.auth!.uid
        });
      }
    }
    if (lockSnap.exists && lockSnap.data()?.requestId === requestId) tx.delete(lockRef);
    if (decision === "approved") {
      const dateKey = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Istanbul", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
      const previous = statsSnap?.exists ? statsSnap.data() : {};
      const sameDay = previous?.dateKey === dateKey;
      tx.set(statsRef, { dateKey, deposits: (sameDay ? Number(previous?.deposits || 0) : 0) + 1, shipments: sameDay ? Number(previous?.shipments || 0) : 0 }, { merge: true });
    }
    const notificationRef = db.collection("users").doc(String(deposit.userId)).collection("notifications").doc();
    tx.set(notificationRef, { title: decision === "approved" ? "تمت الموافقة على الإيداع" : "تم رفض طلب الإيداع", message: decision === "approved" ? "تم اعتماد طلب الإيداع وتحديث رصيد محفظتك." : "تم رفض طلب الإيداع.", kind: "deposit_" + decision, read: false, createdAt: FieldValue.serverTimestamp() });
    tx.update(depositRef, {
      status: decision,
      reviewedAt: FieldValue.serverTimestamp(),
      reviewedBy: request.auth!.uid
    });
  });
  return { ok: true };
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
