import { initializeApp } from "firebase-admin/app";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import { onCall, HttpsError } from "firebase-functions/v2/https";

initializeApp();
const db = getFirestore();
const allowedCurrencies = ["TRY", "USD", "SYP"] as const;

async function requireAdmin(uid?: string) {
  if (!uid) throw new HttpsError("unauthenticated", "يجب تسجيل الدخول.");
  const snap = await db.collection("users").doc(uid).get();
  if (!snap.exists || snap.data()?.role !== "admin") {
    throw new HttpsError("permission-denied", "هذه العملية متاحة للإدارة فقط.");
  }
}

export const adminSetWalletSettings = onCall({ region: "europe-west3" }, async (request) => {
  await requireAdmin(request.auth?.uid);
  const uid = String(request.data?.uid || "");
  const walletType = request.data?.walletType;
  const creditLimit = Number(request.data?.creditLimit ?? 0);
  if (!uid || !["prepaid", "postpaid"].includes(walletType) ||
      !Number.isFinite(creditLimit) || creditLimit < 0 || creditLimit > 100000000) {
    throw new HttpsError("invalid-argument", "إعدادات المحفظة غير صحيحة.");
  }
  const userSnap = await db.collection("users").doc(uid).get();
  if (!userSnap.exists) throw new HttpsError("not-found", "المستخدم غير موجود.");
  await db.collection("wallets").doc(uid).set({
    walletType, creditLimit,
    balances: { TRY: 0, USD: 0, SYP: 0 },
    updatedAt: FieldValue.serverTimestamp()
  }, { merge: true });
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
      balances[currency as keyof typeof balances] = Number(balances[currency as keyof typeof balances] || 0) + amount;
      tx.set(walletRef, {
        walletType: wallet.walletType || "prepaid",
        creditLimit: Number(wallet.creditLimit || 0),
        balances, updatedAt: FieldValue.serverTimestamp()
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