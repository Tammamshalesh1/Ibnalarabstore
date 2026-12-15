import { initializeApp } from "firebase-admin/app";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import { getMessaging } from "firebase-admin/messaging";
import { onDocumentCreated } from "firebase-functions/v2/firestore";
import { onCall, HttpsError } from "firebase-functions/v2/https";

initializeApp();
const db = getFirestore();
const allowedCurrencies = ["TRY", "USD", "SYP"] as const;

// Deliver existing in-app customer notifications as Web Push. The trigger is
// deliberately attached to the existing notification path: no polling,
// extra client listeners, or catalog reads are introduced.
export const deliverCustomerWebPush = onDocumentCreated({
  document: "users/{uid}/notifications/{notificationId}",
  region: "europe-west3",
  maxInstances: 5
}, async (event) => {
  const notification = event.data?.data();
  const uid = String(event.params.uid || "");
  if (!notification || !uid) return;

  const title = String(notification.title || "İbnalarabstore").slice(0, 100);
  // Keep the data-only payload comfortably below FCM's 4 KB limit, including
  // multi-byte Arabic characters. The service worker displays it in background.
  const body = String(notification.message || "لديك إشعار جديد").slice(0, 650);
  const rawUrl = String(notification.url || "/");
  const url = rawUrl.startsWith("/") && !rawUrl.startsWith("//") ? rawUrl : "/";
  const tokensSnapshot = await db.collection("users").doc(uid)
    .collection("pushTokens").limit(500).get();
  if (tokensSnapshot.empty) return;

  const tokenDocs = tokensSnapshot.docs.filter((doc) => {
    const token = doc.get("token");
    return typeof token === "string" && token.length >= 80 && token.length <= 4096;
  });
  if (!tokenDocs.length) return;

  const messaging = getMessaging();
  for (let offset = 0; offset < tokenDocs.length; offset += 500) {
    const batchDocs = tokenDocs.slice(offset, offset + 500);
    const response = await messaging.sendEachForMulticast({
      tokens: batchDocs.map((doc) => String(doc.get("token"))),
      data: {
        title,
        body,
        url,
        kind: String(notification.kind || "general").slice(0, 60),
        notificationId: String(event.params.notificationId)
      },
      webpush: { headers: { Urgency: "high" } }
    });

    const invalidTokenRefs = response.responses.flatMap((result, index) => {
      const code = result.error?.code || "";
      return code === "messaging/registration-token-not-registered" ||
        code === "messaging/invalid-registration-token"
        ? [batchDocs[index].ref] : [];
    });
    if (invalidTokenRefs.length) {
      const cleanup = db.batch();
      invalidTokenRefs.forEach((ref) => cleanup.delete(ref));
      await cleanup.commit();
    }
    if (response.failureCount) {
      console.warn("Web Push partial delivery failure", {
        uid,
        notificationId: event.params.notificationId,
        successCount: response.successCount,
        failureCount: response.failureCount
      });
    }
  }
});


async function requireAdmin(uid?: string) {
  if (!uid) throw new HttpsError("unauthenticated", "يجب تسجيل الدخول.");
  const snap = await db.collection("users").doc(uid).get();
  if (!snap.exists || !['admin', 'Admin'].includes(String(snap.data()?.role || ''))) {
    throw new HttpsError("permission-denied", "هذه العملية متاحة للإدارة فقط.");
  }
}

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

export const adminSetUserServicePrice = onCall({ region: "europe-west3" }, async (request) => {
  await requireAdmin(request.auth?.uid);
  const uid = String(request.data?.uid || "");
  const serviceId = String(request.data?.serviceId || "");
  const price = request.data?.price === null ? null : Number(request.data?.price);
  if (!uid || !serviceId || (price !== null && (!Number.isFinite(price) || price <= 0 || price > 100000000))) {
    throw new HttpsError("invalid-argument", "بيانات السعر الخاص غير صحيحة.");
  }
  const userRef = db.collection("users").doc(uid);
  const serviceRef = db.collection("services").doc(serviceId);
  const [userSnap, serviceSnap] = await Promise.all([userRef.get(), serviceRef.get()]);
  if (!userSnap.exists) throw new HttpsError("not-found", "المستخدم غير موجود.");
  if (!serviceSnap.exists) throw new HttpsError("not-found", "الخدمة غير موجودة.");
  const customPrices = { ...(userSnap.data()?.customPrices || {}) } as Record<string, number>;
  if (price === null) delete customPrices[serviceId];
  else customPrices[serviceId] = price;
  await userRef.update({ customPrices, updatedAt: FieldValue.serverTimestamp() });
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
    if (deposit.status !== "pending") throw new HttpsError("failed-precondition", "تمت مراجعة هذا الطلب مسبقاً.");
    const uid = String(deposit.userId || "");
    const amount = Number(deposit.amount);
    const currency = String(deposit.currency);
    if (!uid || !Number.isFinite(amount) || amount <= 0 || !allowedCurrencies.includes(currency as any)) {
      throw new HttpsError("failed-precondition", "بيانات طلب الإيداع غير صالحة.");
    }
    if (decision === "approved") {
      const walletRef = db.collection("wallets").doc(uid);
      const walletSnap = await tx.get(walletRef);
      const wallet = walletSnap.data() || {};
      const balances = { TRY: 0, USD: 0, SYP: 0, ...(wallet.balances || {}) };
      const debts = { TRY: 0, USD: 0, SYP: 0, ...(wallet.debts || {}) };
      if ((wallet.walletType || "prepaid") === "postpaid") {
        const due = Number(debts[currency as keyof typeof debts] || 0);
        const paid = Math.min(due, amount);
        debts[currency as keyof typeof debts] = due - paid;
        balances[currency as keyof typeof balances] = Number(balances[currency as keyof typeof balances] || 0) + (amount - paid);
      } else {
        balances[currency as keyof typeof balances] = Number(balances[currency as keyof typeof balances] || 0) + amount;
      }
      tx.set(walletRef, {
        walletType: wallet.walletType || "prepaid",
        creditLimit: Number(wallet.creditLimit || 0),
        creditLimitCurrency: wallet.creditLimitCurrency || "TRY",
        balances, debts, updatedAt: FieldValue.serverTimestamp()
      }, { merge: true });
      const ledgerRef = db.collection("walletTransactions").doc();
      tx.set(ledgerRef, {
        userId: uid, type: "deposit", amount, currency,
        description: "اعتماد طلب إيداع", relatedRequestId: requestId,
        createdAt: FieldValue.serverTimestamp(), createdBy: request.auth!.uid
      });
    }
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
