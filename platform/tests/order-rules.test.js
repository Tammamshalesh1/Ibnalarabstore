import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { initializeTestEnvironment, assertSucceeds, assertFails } from "@firebase/rules-unit-testing";
import { collection, deleteDoc, doc, getDoc, getDocs, orderBy, query, runTransaction, serverTimestamp, setDoc, updateDoc, where } from "firebase/firestore";

const projectId = "demo-ibnalarabstore-rules";
let testEnv;

before(async () => {
  testEnv = await initializeTestEnvironment({
    projectId,
    firestore: { rules: await readFile(new URL("../firestore.rules", import.meta.url), "utf8") }
  });
});

after(async () => {
  await testEnv.cleanup();
});

beforeEach(async () => {
  await testEnv.clearFirestore();
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, "users", "customer-1"), {
      uid: "customer-1",
      accountNumber: 100,
      email: "customer@example.com",
      displayName: "Test Customer",
      role: "customer"
    });
    await setDoc(doc(db, "counters", "accounts"), { value: 100 });
    await setDoc(doc(db, "counters", "orders"), { value: 499 });
    await setDoc(doc(db, "counters", "deposits"), { value: 999 });
    await setDoc(doc(db, "wallets", "customer-1"), {
      walletType: "prepaid", balances: { TRY: 10000, USD: 0, SYP: 0 },
      reservedBalances: { TRY: 0, USD: 0, SYP: 0 }, debts: { TRY: 0, USD: 0, SYP: 0 }
    });
    await setDoc(doc(db, "settings", "exchangeRates"), { usdToTry: 42, usdToSyp: 13000 });
    await setDoc(doc(db, "settings", "apiPricing"), { supplierApiEndpoints: { catalog: "https://private.example/api" } });
    await setDoc(doc(db, "adminSettings", "apiPricing"), { supplierApiEndpoints: { catalog: "https://private.example/api" } });
    await setDoc(doc(db, "adminSettings", "catalogControl"), { paused: true });
  });
});

// Minimal order snapshot used to seed read and admin-settlement tests.
function validOrder(overrides = {}) {
  const unitPrice = 10 / 3;
  return {
    displayId: 500,
    userId: "customer-1",
    customerEmail: "customer@example.com",
    customerName: "Test Customer",
    serviceId: "service-1",
    serviceName: "Test top-up",
    target: "905555555555",
    quantity: 2,
    packageQuantity: 3,
    unitPrice,
    serviceFee: 0,
    amount: Math.max(500, unitPrice * 2),
    currency: "TRY",
    estimatedTime: "15-30 دقيقة",
    refundPolicy: "قبل التنفيذ يمكن مراجعة الإدارة؛ بعد التسليم تخضع الحالة لطبيعة الخدمة والقانون.",
    status: "pending",
    reservedAmount: Math.max(500, unitPrice * 2),
    reservationStatus: "held",
    fulfillment: "manual",
    createdAt: serverTimestamp(),
    ...overrides
  };
}

function customerDb(uid = "customer-1") {
  return testEnv.authenticatedContext(uid).firestore();
}

test("wallet transaction history is private to its owner and administrators", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, "walletTransactions", "private-ledger-entry"), {
      userId: "customer-1", type: "admin_credit", amount: 25, currency: "TRY",
      description: "Private wallet entry", createdAt: new Date(), createdBy: "MSch8kbQtcbJd8bZwZUyMqIahcs2"
    });
    await setDoc(doc(db, "users", "MSch8kbQtcbJd8bZwZUyMqIahcs2"), {
      uid: "MSch8kbQtcbJd8bZwZUyMqIahcs2", email: "admin@example.com", role: "admin"
    });
  });
  const ownerDb = testEnv.authenticatedContext("customer-1").firestore();
  const otherDb = testEnv.authenticatedContext("customer-2").firestore();
  await assertSucceeds(getDoc(doc(ownerDb, "walletTransactions", "private-ledger-entry")));
  await assertSucceeds(getDocs(query(collection(ownerDb, "walletTransactions"), where("userId", "==", "customer-1"))));
  await assertFails(getDoc(doc(otherDb, "walletTransactions", "private-ledger-entry")));
  await assertFails(getDocs(query(collection(otherDb, "walletTransactions"), where("userId", "==", "customer-1"))));
  await assertSucceeds(getDoc(doc(testEnv.authenticatedContext("MSch8kbQtcbJd8bZwZUyMqIahcs2").firestore(), "walletTransactions", "private-ledger-entry")));
});

test("admins can create payment ledger entries with validated balance and debt snapshots", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), "users", "MSch8kbQtcbJd8bZwZUyMqIahcs2"), {
      uid: "MSch8kbQtcbJd8bZwZUyMqIahcs2", email: "admin@example.com", role: "admin"
    });
  });
  await assertSucceeds(setDoc(doc(testEnv.authenticatedContext("MSch8kbQtcbJd8bZwZUyMqIahcs2").firestore(), "walletTransactions", "payment-entry"), {
    userId: "customer-1", type: "payment", amount: -100, amountExact: "-100.00000000000001", currency: "TRY",
    description: "Payment — debt settlement", displayId: 19431,
    balanceBefore: 250, balanceAfter: 250, debtBefore: 500, debtAfter: 400,
    amountAppliedToDebt: 100, relatedRequestId: "deposit-1",
    createdAt: new Date(), createdBy: "MSch8kbQtcbJd8bZwZUyMqIahcs2"
  }));
});

test("customers can read only clean numeric counters, never legacy lastDocumentId metadata", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), "counters", "legacy-private"), {
      value: 123, lastDocumentId: "private-document-id"
    });
  });
  const customer = customerDb();
  await assertSucceeds(getDoc(doc(customer, "counters", "accounts")));
  await assertFails(getDoc(doc(customer, "counters", "legacy-private")));
  await assertFails(getDocs(collection(customer, "counters")));
});

test("public visitors can get only the allowlisted public settings documents", async () => {
  const db = testEnv.unauthenticatedContext().firestore();
  await assertSucceeds(getDoc(doc(db, "settings", "exchangeRates")));
  await assertFails(getDoc(doc(db, "settings", "categoryImages")));
  await assertFails(getDoc(doc(db, "settings", "storeCategories")));
  await assertFails(getDoc(doc(db, "settings", "apiPricing")));
  await assertFails(getDocs(collection(db, "settings")));
});

test("customers cannot read supplier settings or counter metadata", async () => {
  const db = customerDb();
  await assertFails(getDoc(doc(db, "settings", "apiPricing")));
  await assertFails(getDoc(doc(db, "adminSettings", "apiPricing")));
  await assertFails(getDoc(doc(db, "adminSettings", "catalogControl")));
  await assertFails(setDoc(doc(db, "settings", "storeCategories"), { custom: ["old"] }));
  await assertFails(setDoc(doc(db, "settings", "categoryImages"), { images: {} }));
  await assertFails(setDoc(doc(db, "adminSettings", "catalogControl"), { paused: false }));
  await assertFails(getDoc(doc(db, "counterMetadata", "accounts")));
});

test("maintenance blocks customer store data while preserving login identity and administrator access", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, "settings", "maintenance"), { enabled: true, endsAtMs: Date.now() + 3600000, endsAt: new Date(Date.now() + 3600000) });
    await setDoc(doc(db, "users", "MSch8kbQtcbJd8bZwZUyMqIahcs2"), { uid: "MSch8kbQtcbJd8bZwZUyMqIahcs2", role: "admin", email: "admin@example.com" });
    await setDoc(doc(db, "orders", "maintenance-order"), validOrder());
    await setDoc(doc(db, "publicStats", "daily"), { dateKey: "2026-12-21", deposits: 1, shipments: 2 });
  });
  const customer = customerDb();
  await assertSucceeds(getDoc(doc(customer, "users", "customer-1")));
  await assertFails(getDoc(doc(customer, "wallets", "customer-1")));
  await assertFails(getDoc(doc(customer, "orders", "maintenance-order")));
  await assertFails(getDoc(doc(customer, "counters", "accounts")));
  await assertFails(getDoc(doc(customer, "settings", "exchangeRates")));
  await assertFails(getDoc(doc(customer, "publicStats", "daily")));
  await assertFails(setDoc(doc(customer, "settings", "maintenance"), { enabled: false }));
  const admin = testEnv.authenticatedContext("MSch8kbQtcbJd8bZwZUyMqIahcs2").firestore();
  await assertSucceeds(getDoc(doc(admin, "wallets", "customer-1")));
  await assertSucceeds(getDoc(doc(admin, "orders", "maintenance-order")));
});

test("only the owner can read operational counter metadata but not retired API pricing settings", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), "users", "MSch8kbQtcbJd8bZwZUyMqIahcs2"), { uid: "MSch8kbQtcbJd8bZwZUyMqIahcs2", role: "admin" });
    await setDoc(doc(context.firestore(), "counterMetadata", "accounts"), { lastDocumentId: "customer-1" });
  });
  const db = customerDb("MSch8kbQtcbJd8bZwZUyMqIahcs2");
  await assertFails(getDoc(doc(db, "settings", "apiPricing")));
  await assertFails(getDoc(doc(db, "adminSettings", "apiPricing")));
  await assertFails(getDoc(doc(db, "adminSettings", "catalogControl")));
  await assertSucceeds(getDoc(doc(db, "counterMetadata", "accounts")));
});

test("a different account with role admin is not granted owner-only Firestore access", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, "users", "other-admin"), { uid: "other-admin", role: "admin" });
    await setDoc(doc(db, "orders", "owner-private-order"), validOrder());
    await setDoc(doc(db, "counterMetadata", "accounts"), { lastDocumentId: "customer-1" });
  });
  const otherAdmin = customerDb("other-admin");
  await assertFails(getDoc(doc(otherAdmin, "orders", "owner-private-order")));
  await assertFails(getDoc(doc(otherAdmin, "counterMetadata", "accounts")));
});

test("clients cannot create orders directly; purchases must use the authenticated Render API", async () => {
  const customer = customerDb();
  await assertFails(setDoc(doc(customer, "orders", "client-created-order"), {
    userId: "customer-1", serviceId: "approved-json-product", amount: 500,
    currency: "TRY", status: "pending", fulfillment: "api"
  }));
});

test("customer can read their own order but another customer cannot", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), "orders", "private-order"), validOrder());
  });
  await assertSucceeds(getDoc(doc(customerDb(), "orders", "private-order")));
  await assertFails(getDoc(doc(customerDb("customer-2"), "orders", "private-order")));
});

test("owner admin can read customer orders", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, "users", "MSch8kbQtcbJd8bZwZUyMqIahcs2"), { uid: "MSch8kbQtcbJd8bZwZUyMqIahcs2", role: "admin" });
    await setDoc(doc(db, "orders", "admin-visible-order"), validOrder());
  });
  await assertSucceeds(getDoc(doc(customerDb("MSch8kbQtcbJd8bZwZUyMqIahcs2"), "orders", "admin-visible-order")));
});

test("customer orders query returns only the signed-in customer's orders", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, "orders", "own-order"), validOrder());
    await setDoc(doc(db, "orders", "other-order"), validOrder({ userId: "customer-2" }));
  });
  const db = customerDb();
  const result = await assertSucceeds(getDocs(query(collection(db, "orders"), where("userId", "==", "customer-1"))));
  assert.equal(result.size, 1);
  assert.equal(result.docs[0].id, "own-order");
});

test("owner admin orders query supports the dashboard's newest-first ordering", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, "users", "MSch8kbQtcbJd8bZwZUyMqIahcs2"), { uid: "MSch8kbQtcbJd8bZwZUyMqIahcs2", role: "admin" });
    await setDoc(doc(db, "orders", "admin-list-order"), validOrder());
  });
  const db = customerDb("MSch8kbQtcbJd8bZwZUyMqIahcs2");
  const result = await assertSucceeds(getDocs(query(collection(db, "orders"), orderBy("createdAt", "desc"))));
  assert.equal(result.size, 1);
});

test("account creation receives the next sequential number in the same transaction", async () => {
  const db = customerDb("new-customer");
  await assertSucceeds(runTransaction(db, async tx => {
    const counterRef = doc(db, "counters", "accounts");
    const counterSnap = await tx.get(counterRef);
    const accountNumber = counterSnap.data().value + 1;
    tx.set(counterRef, { value: accountNumber, updatedAt: serverTimestamp() });
    tx.set(doc(db, "counterMetadata", "accounts"), { lastDocumentId: "new-customer", updatedAt: serverTimestamp() });
    tx.set(doc(db, "users", "new-customer"), {
      uid: "new-customer", accountNumber, email: "new@example.com", displayName: "", role: "customer", createdAt: serverTimestamp()
    });
  }));
  await assertFails(setDoc(doc(db, "users", "other-customer"), {
    uid: "other-customer", accountNumber: 102, email: "other@example.com", role: "customer", createdAt: serverTimestamp()
  }));
});


test("deposit request receives the next sequential number and matching lock atomically", async () => {
  const db = customerDb();
  const requestRef = doc(collection(db, "depositRequests"));
  const lockRef = doc(db, "depositLocks", "customer-1");
  const counterRef = doc(db, "counters", "deposits");
  await assertSucceeds(runTransaction(db, async tx => {
    const lockSnap = await tx.get(lockRef);
    const counterSnap = await tx.get(counterRef);
    assert.equal(lockSnap.exists(), false);
    const displayId = (counterSnap.exists() ? counterSnap.data().value : 999) + 1;
    tx.set(counterRef, { value: displayId, updatedAt: serverTimestamp() });
    tx.set(doc(db, "counterMetadata", "deposits"), { lastDocumentId: requestRef.id, updatedAt: serverTimestamp() });
    tx.set(lockRef, { requestId: requestRef.id, userId: "customer-1", createdAt: serverTimestamp() });
    tx.set(requestRef, { displayId, userId: "customer-1", amount: 100, currency: "TRY", method: "تحويل يدوي", reference: "", receiptImageDataUrl: "data:image/webp;base64,AA==", walletDepositRate: { usdFrom: 164, usdToTry: 8190, sypFrom: 30000, sypToTry: 9080 }, status: "pending", createdAt: serverTimestamp() });
  }));
  const saved = await getDoc(requestRef);
  assert.equal(saved.data().displayId, 1000);
});

test("customer cannot change a sequential counter without its matching record", async () => {
  await assertFails(setDoc(doc(customerDb(), "counters", "orders"), {
    value: 500, updatedAt: serverTimestamp()
  }));
});


test("admin can directly read a customer's profile for wallet and pricing administration", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), "users", "MSch8kbQtcbJd8bZwZUyMqIahcs2"), {
      uid: "MSch8kbQtcbJd8bZwZUyMqIahcs2", role: "admin", email: "admin@example.com"
    });
  });
  await assertSucceeds(getDoc(doc(customerDb("MSch8kbQtcbJd8bZwZUyMqIahcs2"), "users", "customer-1")));
});

test("customer cannot directly read another customer's profile", async () => {
  await assertFails(getDoc(doc(customerDb("customer-2"), "users", "customer-1")));
});


test("admin cannot mark an order completed while releasing rather than capturing its reservation", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, "users", "MSch8kbQtcbJd8bZwZUyMqIahcs2"), { uid: "MSch8kbQtcbJd8bZwZUyMqIahcs2", role: "admin" });
    await setDoc(doc(db, "orders", "settlement-mismatch"), validOrder({
      userId: "customer-1", status: "pending", reservationStatus: "held"
    }));
  });
  await assertFails(updateDoc(doc(customerDb("MSch8kbQtcbJd8bZwZUyMqIahcs2"), "orders", "settlement-mismatch"), {
    status: "completed", reservationStatus: "released", reviewedBy: "MSch8kbQtcbJd8bZwZUyMqIahcs2", reviewedAt: serverTimestamp()
  }));
});

test("admin can manually settle an API order only when the supplier result is unknown", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, "users", "MSch8kbQtcbJd8bZwZUyMqIahcs2"), { uid: "MSch8kbQtcbJd8bZwZUyMqIahcs2", role: "admin" });
    await setDoc(doc(db, "orders", "unknown-api-order"), validOrder({
      userId: "customer-1", fulfillment: "api", status: "processing",
      supplierStatus: "unknown", reservationStatus: "held", reservedAmount: 500
    }));
  });
  await assertSucceeds(updateDoc(doc(customerDb("MSch8kbQtcbJd8bZwZUyMqIahcs2"), "orders", "unknown-api-order"), {
    status: "completed", reservationStatus: "captured",
    reviewedBy: "MSch8kbQtcbJd8bZwZUyMqIahcs2", reviewedAt: serverTimestamp(),
    supplierManualDecision: "completed", supplierManualReviewedBy: "MSch8kbQtcbJd8bZwZUyMqIahcs2"
  }));
});

test("admin unknown-result completion transaction settles wallet, ledger, order, and lock atomically", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, "users", "MSch8kbQtcbJd8bZwZUyMqIahcs2"), { uid: "MSch8kbQtcbJd8bZwZUyMqIahcs2", role: "admin" });
    await setDoc(doc(db, "orders", "unknown-api-atomic"), validOrder({
      userId: "customer-1", fulfillment: "api", status: "processing",
      supplierStatus: "unknown", reservationStatus: "held", reservedAmount: 500
    }));
    await setDoc(doc(db, "wallets", "customer-1"), {
      walletType: "prepaid", balances: { TRY: 10000, USD: 0, SYP: 0 },
      reservedBalances: { TRY: 500, USD: 0, SYP: 0 },
      debts: { TRY: 0, USD: 0, SYP: 0 }
    });
    await setDoc(doc(db, "supplierOrderLocks", "unknown-api-lock"), {
      userId: "customer-1", serviceId: "service-1", activeOrderId: "unknown-api-atomic"
    });
    await setDoc(doc(db, "publicStats", "daily"), {
      dateKey: "2026-12-24", deposits: 0, depositAmountTry: 0, shipments: 0,
      shipmentAmounts: { TRY: 0, USD: 0, SYP: 0 }
    });
  });

  const db = customerDb("MSch8kbQtcbJd8bZwZUyMqIahcs2");
  await assertSucceeds(runTransaction(db, async tx => {
    const orderRef = doc(db, "orders", "unknown-api-atomic");
    const walletRef = doc(db, "wallets", "customer-1");
    const lockRef = doc(db, "supplierOrderLocks", "unknown-api-lock");
    const statsRef = doc(db, "publicStats", "daily");
    const [orderSnap, walletSnap, lockSnap, statsSnap] = await Promise.all([
      tx.get(orderRef), tx.get(walletRef), tx.get(lockRef), tx.get(statsRef)
    ]);
    const order = orderSnap.data();
    const wallet = walletSnap.data();
    const balances = { ...wallet.balances, TRY: wallet.balances.TRY - order.amount };
    const reservedBalances = { ...wallet.reservedBalances, TRY: wallet.reservedBalances.TRY - order.reservedAmount };
    tx.update(walletRef, { balances, reservedBalances, updatedAt: serverTimestamp() });
    tx.update(orderRef, {
      status: "completed", reservationStatus: "captured",
      reviewedBy: "MSch8kbQtcbJd8bZwZUyMqIahcs2", reviewedAt: serverTimestamp(),
      supplierManualDecision: "completed", supplierManualReviewedBy: "MSch8kbQtcbJd8bZwZUyMqIahcs2"
    });
    if (lockSnap.exists()) tx.delete(lockRef);
    tx.set(doc(db, "walletTransactions", "unknown-api-ledger"), {
      userId: "customer-1", type: "purchase", amount: -order.amount,
      currency: order.currency, description: "Verified supplier completion",
      relatedOrderId: "unknown-api-atomic", createdAt: serverTimestamp(), createdBy: "MSch8kbQtcbJd8bZwZUyMqIahcs2"
    });
    tx.set(statsRef, {
      dateKey: "2026-12-24",
      deposits: statsSnap.data().deposits,
      depositAmountTry: statsSnap.data().depositAmountTry,
      shipments: statsSnap.data().shipments + 1,
      shipmentAmounts: {
        ...statsSnap.data().shipmentAmounts,
        TRY: statsSnap.data().shipmentAmounts.TRY + order.amount
      }
    });
  }));

  const [order, wallet, lock, ledger] = await Promise.all([
    getDoc(doc(db, "orders", "unknown-api-atomic")),
    getDoc(doc(db, "wallets", "customer-1")),
    getDoc(doc(db, "supplierOrderLocks", "unknown-api-lock")),
    getDoc(doc(db, "walletTransactions", "unknown-api-ledger"))
  ]);
  assert.equal(order.data().status, "completed");
  assert.equal(order.data().supplierManualDecision, "completed");
  assert.equal(wallet.data().balances.TRY, 9500);
  assert.equal(wallet.data().reservedBalances.TRY, 0);
  assert.equal(lock.exists(), false);
  assert.equal(ledger.data().amount, -500);
});

test("admin can manually reject an API order only when the supplier result is unknown", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, "users", "MSch8kbQtcbJd8bZwZUyMqIahcs2"), { uid: "MSch8kbQtcbJd8bZwZUyMqIahcs2", role: "admin" });
    await setDoc(doc(db, "orders", "unknown-api-reject"), validOrder({
      userId: "customer-1", fulfillment: "api", status: "processing",
      supplierStatus: "unknown", reservationStatus: "held", reservedAmount: 500
    }));
  });
  await assertSucceeds(updateDoc(doc(customerDb("MSch8kbQtcbJd8bZwZUyMqIahcs2"), "orders", "unknown-api-reject"), {
    status: "rejected", reservationStatus: "released",
    reviewedBy: "MSch8kbQtcbJd8bZwZUyMqIahcs2", reviewedAt: serverTimestamp(),
    supplierManualDecision: "rejected", supplierManualReviewedBy: "MSch8kbQtcbJd8bZwZUyMqIahcs2"
  }));
});

test("admin cannot use unknown-result override metadata for a known supplier result", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, "users", "MSch8kbQtcbJd8bZwZUyMqIahcs2"), { uid: "MSch8kbQtcbJd8bZwZUyMqIahcs2", role: "admin" });
    await setDoc(doc(db, "orders", "accepted-api-order"), validOrder({
      userId: "customer-1", fulfillment: "api", status: "processing",
      supplierStatus: "accept", reservationStatus: "held", reservedAmount: 500
    }));
  });
  await assertFails(updateDoc(doc(customerDb("MSch8kbQtcbJd8bZwZUyMqIahcs2"), "orders", "accepted-api-order"), {
    status: "rejected", reservationStatus: "released",
    reviewedBy: "MSch8kbQtcbJd8bZwZUyMqIahcs2", reviewedAt: serverTimestamp(),
    supplierManualDecision: "rejected", supplierManualReviewedBy: "MSch8kbQtcbJd8bZwZUyMqIahcs2"
  }));
});

test("admin wallet writes enforce bounded currency maps and reject unexpected fields", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), "users", "MSch8kbQtcbJd8bZwZUyMqIahcs2"), { uid: "MSch8kbQtcbJd8bZwZUyMqIahcs2", role: "admin" });
  });
  const adminDb = customerDb("MSch8kbQtcbJd8bZwZUyMqIahcs2");
  const customer = customerDb();
  const validWallet = {
    walletType: "prepaid", creditLimit: 0, creditLimitCurrency: "TRY",
    balances: { TRY: 500, USD: 0, SYP: 0 },
    reservedBalances: { TRY: 0, USD: 0, SYP: 0 },
    debts: { TRY: 0, USD: 0, SYP: 0 }, updatedAt: serverTimestamp()
  };
  await assertSucceeds(setDoc(doc(adminDb, "wallets", "new-wallet"), validWallet));
  await assertFails(setDoc(doc(adminDb, "wallets", "negative-wallet"), {
    ...validWallet, balances: { TRY: -1, USD: 0, SYP: 0 }
  }));
  await assertFails(setDoc(doc(adminDb, "wallets", "extra-field-wallet"), {
    ...validWallet, apiToken: "not-allowed"
  }));
  await assertFails(setDoc(doc(customer, "wallets", "customer-created-wallet"), validWallet));
  await assertFails(updateDoc(doc(adminDb, "wallets", "customer-1"), {
    balances: { TRY: -500, USD: 0, SYP: 0 }, updatedAt: serverTimestamp()
  }));
});

test("non-admins cannot create wallet ledger entries and admins must use the ledger schema", async () => {
  const customer = customerDb();
  await assertFails(setDoc(doc(customer, "walletTransactions", "forged-ledger"), {
    userId: "customer-1", type: "deposit", amount: 500, currency: "TRY",
    description: "forged", createdAt: serverTimestamp(), createdBy: "customer-1"
  }));
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), "users", "MSch8kbQtcbJd8bZwZUyMqIahcs2"), { uid: "MSch8kbQtcbJd8bZwZUyMqIahcs2", role: "admin" });
  });
  const adminDb = customerDb("MSch8kbQtcbJd8bZwZUyMqIahcs2");
  await assertFails(setDoc(doc(adminDb, "walletTransactions", "bad-ledger"), {
    userId: "customer-1", type: "deposit", amount: 500, currency: "TRY",
    description: "invalid extra field", createdAt: serverTimestamp(), createdBy: "MSch8kbQtcbJd8bZwZUyMqIahcs2",
    secret: "not-allowed"
  }));
  await assertSucceeds(setDoc(doc(adminDb, "walletTransactions", "valid-ledger"), {
    userId: "customer-1", type: "deposit", amount: 500, currency: "TRY",
    description: "manual deposit", createdAt: serverTimestamp(), createdBy: "MSch8kbQtcbJd8bZwZUyMqIahcs2"
  }));
});

test("admin can release a supplier order lock only atomically with a terminal order update", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, "users", "MSch8kbQtcbJd8bZwZUyMqIahcs2"), { uid: "MSch8kbQtcbJd8bZwZUyMqIahcs2", role: "admin" });
    await setDoc(doc(db, "orders", "supplier-order-1"), {
      ...validOrder(), userId: "customer-1", status: "processing",
      reservationStatus: "held", reservedAmount: 500
    });
    await setDoc(doc(db, "supplierOrderLocks", "supplier-lock-1"), {
      userId: "customer-1", serviceId: "service-1", activeOrderId: "supplier-order-1"
    });
  });
  const db = customerDb("MSch8kbQtcbJd8bZwZUyMqIahcs2");
  const orderRef = doc(db, "orders", "supplier-order-1");
  const lockRef = doc(db, "supplierOrderLocks", "supplier-lock-1");
  await assertFails(deleteDoc(lockRef));
  await assertSucceeds(runTransaction(db, async tx => {
    tx.update(orderRef, {
      status: "completed", reservationStatus: "captured",
      reviewedBy: "MSch8kbQtcbJd8bZwZUyMqIahcs2", reviewedAt: serverTimestamp()
    });
    tx.delete(lockRef);
  }));
  await assertFails(setDoc(doc(db, "supplierOrderLocks", "forged-lock"), {
    userId: "customer-1", serviceId: "service-1", activeOrderId: "supplier-order-1"
  }));
});

test("customer cannot change wallet balance directly", async () => {
  await assertFails(updateDoc(doc(customerDb(), "wallets", "customer-1"), {
    balances: { TRY: 999999, USD: 0, SYP: 0 }
  }));
});


async function seedApiOrderForLifecycle(orderId, amount = 120) {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    const walletRef = doc(db, "wallets", "customer-1");
    const orderRef = doc(db, "orders", orderId);
    const lockRef = doc(db, "supplierOrderLocks", "supplier-lock-customer-service");
    await runTransaction(db, async (tx) => {
      const [walletSnap, existingSnap] = await Promise.all([tx.get(walletRef), tx.get(orderRef)]);
      if (existingSnap.exists()) return;
      const wallet = walletSnap.data();
      const reservedBalances = { TRY: 0, USD: 0, SYP: 0, ...(wallet.reservedBalances || {}) };
      if (Number(wallet.balances?.TRY || 0) - Number(reservedBalances.TRY || 0) < amount) throw new Error("insufficient balance");
      reservedBalances.TRY += amount;
      tx.update(walletRef, { reservedBalances, lastReservationOrderId: orderId });
      tx.set(orderRef, {
        ...validOrder({
          status: "processing", fulfillment: "api", amount, reservedAmount: amount,
          reservationStatus: "held", supplierStatus: "dispatching", supplierOrderUuid: orderId,
          supplierProductId: "supplier-product-1", supplierProductType: "package"
        }),
        idempotencyKey: orderId
      });
      tx.set(lockRef, { userId: "customer-1", serviceId: "service-1", activeOrderId: orderId });
    });
  });
}

test("emulator purchase lifecycle: reserve -> wait -> accept -> capture once and release lock", async () => {
  const orderId = "api-lifecycle-complete";
  await seedApiOrderForLifecycle(orderId, 120);

  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    const orderRef = doc(db, "orders", orderId);
    const walletRef = doc(db, "wallets", "customer-1");
    const lockRef = doc(db, "supplierOrderLocks", "supplier-lock-customer-service");
    await runTransaction(db, async (tx) => {
      const [orderSnap, walletSnap] = await Promise.all([tx.get(orderRef), tx.get(walletRef)]);
      assert.equal(orderSnap.data().reservationStatus, "held");
      assert.equal(walletSnap.data().reservedBalances.TRY, 120);
      tx.update(orderRef, { status: "processing", supplierStatus: "wait" });
    });
  });
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await updateDoc(doc(db, "orders", orderId), { supplierStatus: "accept", status: "processing" });
  });

  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    const orderRef = doc(db, "orders", orderId);
    const walletRef = doc(db, "wallets", "customer-1");
    const lockRef = doc(db, "supplierOrderLocks", "supplier-lock-customer-service");
    const ledgerRef = doc(db, "walletTransactions", "ledger-" + orderId);
    await runTransaction(db, async (tx) => {
      const [orderSnap, walletSnap] = await Promise.all([tx.get(orderRef), tx.get(walletRef)]);
      const order = orderSnap.data();
      const wallet = walletSnap.data();
      assert.equal(order.supplierStatus, "accept");
      assert.equal(order.reservationStatus, "held");
      const reservedBalances = { TRY: 0, USD: 0, SYP: 0, ...(wallet.reservedBalances || {}) };
      const balances = { TRY: 0, USD: 0, SYP: 0, ...(wallet.balances || {}) };
      reservedBalances.TRY -= order.reservedAmount;
      balances.TRY -= order.amount;
      tx.update(walletRef, { balances, reservedBalances });
      tx.update(orderRef, { status: "completed", reservationStatus: "captured" });
      tx.delete(lockRef);
      tx.set(ledgerRef, { userId: "customer-1", type: "purchase", amount: -order.amount, currency: "TRY" });
    });
  });

  await testEnv.withSecurityRulesDisabled(async (context) => {
    const fs = context.firestore();
    const lockRef = doc(fs, "supplierOrderLocks", "supplier-lock-customer-service");
    const [orderSnap, walletSnap, lockSnap, ledgerSnap] = await Promise.all([
      getDoc(doc(fs, "orders", orderId)),
      getDoc(doc(fs, "wallets", "customer-1")),
      getDoc(lockRef),
      getDoc(doc(fs, "walletTransactions", "ledger-" + orderId))
    ]);
    assert.equal(orderSnap.data().status, "completed");
    assert.equal(orderSnap.data().reservationStatus, "captured");
    assert.equal(walletSnap.data().balances.TRY, 9880);
    assert.equal(walletSnap.data().reservedBalances.TRY, 0);
    assert.equal(lockSnap.exists(), false);
    assert.equal(ledgerSnap.data().amount, -120);
  });
});

test("emulator purchase lifecycle: confirmed supplier rejection releases funds without charging", async () => {
  const orderId = "api-lifecycle-rejected";
  await seedApiOrderForLifecycle(orderId, 120);
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    const orderRef = doc(db, "orders", orderId);
    const walletRef = doc(db, "wallets", "customer-1");
    const lockRef = doc(db, "supplierOrderLocks", "supplier-lock-customer-service");
    await runTransaction(db, async (tx) => {
      const [orderSnap, walletSnap, lockSnap] = await Promise.all([tx.get(orderRef), tx.get(walletRef), tx.get(lockRef)]);
      const order = orderSnap.data();
      const wallet = walletSnap.data();
      assert.equal(order.reservationStatus, "held");
      const reservedBalances = { TRY: 0, USD: 0, SYP: 0, ...(wallet.reservedBalances || {}) };
      reservedBalances.TRY -= order.reservedAmount;
      tx.update(walletRef, { reservedBalances });
      tx.update(orderRef, { status: "rejected", supplierStatus: "reject", reservationStatus: "released" });
      if (lockSnap.exists() && lockSnap.data().activeOrderId === orderId) tx.delete(lockRef);
    });
    const [orderSnap, walletSnap, lockSnap] = await Promise.all([
      getDoc(doc(db, "orders", orderId)),
      getDoc(doc(db, "wallets", "customer-1")),
      getDoc(doc(db, "supplierOrderLocks", "supplier-lock-customer-service"))
    ]);
    assert.equal(orderSnap.data().status, "rejected");
    assert.equal(orderSnap.data().reservationStatus, "released");
    assert.equal(walletSnap.data().balances.TRY, 10000);
    assert.equal(walletSnap.data().reservedBalances.TRY, 0);
    assert.equal(lockSnap.exists(), false);
  });
});

test("emulator timeout and duplicate idempotency keep one reservation and one active lock", async () => {
  const orderId = "api-lifecycle-timeout";
  await seedApiOrderForLifecycle(orderId, 120);
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    const orderRef = doc(db, "orders", orderId);
    const walletRef = doc(db, "wallets", "customer-1");
    const lockRef = doc(db, "supplierOrderLocks", "supplier-lock-customer-service");
    await runTransaction(db, async (tx) => {
      const [existingSnap, walletSnap, lockSnap] = await Promise.all([tx.get(orderRef), tx.get(walletRef), tx.get(lockRef)]);
      if (existingSnap.exists()) return; // The production idempotency branch returns without reserving or dispatching again.
      const wallet = walletSnap.data();
      const reservedBalances = { TRY: 0, USD: 0, SYP: 0, ...(wallet.reservedBalances || {}) };
      reservedBalances.TRY += 120;
      tx.update(walletRef, { reservedBalances });
      tx.set(orderRef, { ...validOrder({ fulfillment: "api", status: "processing", supplierStatus: "dispatching", reservationStatus: "held", reservedAmount: 120 }), idempotencyKey: orderId });
      tx.set(lockRef, { userId: "customer-1", serviceId: "service-1", activeOrderId: orderId });
    });
    await updateDoc(orderRef, { supplierStatus: "unknown", supplierLastCheckError: "timeout" });
    // Repeating the same request ID finds the existing order and leaves wallet/lock untouched.
    await runTransaction(db, async (tx) => {
      const existingSnap = await tx.get(orderRef);
      if (existingSnap.exists()) return;
      throw new Error("unexpected missing idempotency record");
    });
    const [orderSnap, walletSnap, lockSnap] = await Promise.all([
      getDoc(orderRef), getDoc(walletRef), getDoc(lockRef)
    ]);
    assert.equal(orderSnap.data().supplierStatus, "unknown");
    assert.equal(walletSnap.data().reservedBalances.TRY, 120);
    assert.equal(walletSnap.data().balances.TRY, 10000);
    assert.equal(lockSnap.exists(), true);
    assert.equal(lockSnap.data().activeOrderId, orderId);
  });
});


test("admin cannot change an already completed or rejected order", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, "users", "MSch8kbQtcbJd8bZwZUyMqIahcs2"), { uid: "MSch8kbQtcbJd8bZwZUyMqIahcs2", role: "admin" });
    await setDoc(doc(db, "orders", "already-completed"), validOrder({
      userId: "customer-1", status: "completed", reservationStatus: "captured"
    }));
    await setDoc(doc(db, "orders", "already-rejected"), validOrder({
      userId: "customer-1", status: "rejected", reservationStatus: "released"
    }));
  });

  const adminDb = customerDb("MSch8kbQtcbJd8bZwZUyMqIahcs2");
  await assertFails(updateDoc(doc(adminDb, "orders", "already-completed"), {
    status: "rejected", reservationStatus: "released",
    reviewedBy: "MSch8kbQtcbJd8bZwZUyMqIahcs2", reviewedAt: serverTimestamp()
  }));
  await assertFails(updateDoc(doc(adminDb, "orders", "already-rejected"), {
    status: "completed", reservationStatus: "captured",
    reviewedBy: "MSch8kbQtcbJd8bZwZUyMqIahcs2", reviewedAt: serverTimestamp()
  }));
});

test("admin cannot change a pending order; only processing orders may be finalized", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, "users", "MSch8kbQtcbJd8bZwZUyMqIahcs2"), { uid: "MSch8kbQtcbJd8bZwZUyMqIahcs2", role: "admin" });
    await setDoc(doc(db, "orders", "still-pending"), validOrder({
      userId: "customer-1", status: "pending", reservationStatus: "held"
    }));
  });

  await assertFails(updateDoc(doc(customerDb("MSch8kbQtcbJd8bZwZUyMqIahcs2"), "orders", "still-pending"), {
    status: "completed", reservationStatus: "captured",
    reviewedBy: "MSch8kbQtcbJd8bZwZUyMqIahcs2", reviewedAt: serverTimestamp()
  }));
});


test("admins can save general and per-service customer markup percentages", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), "users", "MSch8kbQtcbJd8bZwZUyMqIahcs2"), {
      uid: "MSch8kbQtcbJd8bZwZUyMqIahcs2", email: "admin@example.com", role: "admin"
    });
  });
  const adminDb = testEnv.authenticatedContext("MSch8kbQtcbJd8bZwZUyMqIahcs2").firestore();
  await assertSucceeds(updateDoc(doc(adminDb, "users", "customer-1"), {
    customMarkupPercent: 20,
    customServiceMarkupPercents: { "service-1": 15 },
    updatedAt: serverTimestamp()
  }));
});

test("customers cannot change their own markup settings", async () => {
  const db = customerDb();
  await assertFails(updateDoc(doc(db, "users", "customer-1"), {
    customMarkupPercent: 20
  }));
});

test("admins cannot save an out-of-range general markup percentage", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), "users", "MSch8kbQtcbJd8bZwZUyMqIahcs2"), {
      uid: "MSch8kbQtcbJd8bZwZUyMqIahcs2", email: "admin@example.com", role: "admin"
    });
  });
  const adminDb = testEnv.authenticatedContext("MSch8kbQtcbJd8bZwZUyMqIahcs2").firestore();
  await assertFails(updateDoc(doc(adminDb, "users", "customer-1"), {
    customMarkupPercent: 1001
  }));
});


test("supplier cost and profit audit records are visible only to administrators and are server-write-only", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, "users", "MSch8kbQtcbJd8bZwZUyMqIahcs2"), { uid: "MSch8kbQtcbJd8bZwZUyMqIahcs2", role: "admin" });
    await setDoc(doc(db, "orderFinancials", "order-private-1"), {
      orderId: "order-private-1",
      supplierCostExact: "548.0015116780001",
      saleAmountExact: "602.80166284580011",
      grossProfitExact: "54.80015116780001",
      currency: "TRY"
    });
  });
  const customer = customerDb();
  const adminDb = customerDb("MSch8kbQtcbJd8bZwZUyMqIahcs2");
  await assertFails(getDoc(doc(customer, "orderFinancials", "order-private-1")));
  await assertFails(getDocs(collection(customer, "orderFinancials")));
  await assertSucceeds(getDoc(doc(adminDb, "orderFinancials", "order-private-1")));
  await assertSucceeds(getDocs(collection(adminDb, "orderFinancials")));
  await assertFails(setDoc(doc(adminDb, "orderFinancials", "forged"), { grossProfitExact: "999999" }));
  await assertFails(updateDoc(doc(adminDb, "orderFinancials", "order-private-1"), { grossProfitExact: "0" }));
});

test("public daily stats accept the five-field schema and reject invalid values or non-admin writes", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), "users", "MSch8kbQtcbJd8bZwZUyMqIahcs2"), {
      uid: "MSch8kbQtcbJd8bZwZUyMqIahcs2", role: "admin"
    });
  });

  const adminDb = customerDb("MSch8kbQtcbJd8bZwZUyMqIahcs2");
  const validStats = {
    dateKey: "2026-12-24",
    deposits: 3,
    depositAmountTry: 1250.75,
    shipments: 2,
    shipmentAmounts: { TRY: 99.5, USD: 1.25, SYP: 0 }
  };

  await assertSucceeds(setDoc(doc(adminDb, "publicStats", "daily"), validStats));
  await assertSucceeds(updateDoc(doc(adminDb, "publicStats", "daily"), {
    ...validStats, shipments: 3, shipmentAmounts: { TRY: 100.125, USD: 1.25, SYP: 0 }
  }));

  await assertFails(setDoc(doc(adminDb, "publicStats", "extra-field"), {
    ...validStats, unexpected: true
  }));
  await assertFails(setDoc(doc(adminDb, "publicStats", "negative-total"), {
    ...validStats, depositAmountTry: -0.01
  }));
  await assertFails(setDoc(doc(adminDb, "publicStats", "wrong-counter-type"), {
    ...validStats, deposits: 1.5
  }));
  await assertFails(setDoc(doc(adminDb, "publicStats", "negative-currency"), {
    ...validStats, shipmentAmounts: { TRY: 10, USD: -0.01, SYP: 0 }
  }));
  await assertFails(setDoc(doc(adminDb, "publicStats", "extra-currency"), {
    ...validStats, shipmentAmounts: { TRY: 10, USD: 0, SYP: 0, EUR: 1 }
  }));
  await assertFails(setDoc(doc(adminDb, "publicStats", "missing-currency"), {
    ...validStats, shipmentAmounts: { TRY: 10, USD: 0 }
  }));
  await assertFails(setDoc(doc(customerDb(), "publicStats", "customer-write"), validStats));
});
