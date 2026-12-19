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
    await setDoc(doc(db, "settings", "categoryImages"), { images: {} });
    await setDoc(doc(db, "settings", "storeCategories"), { custom: [] });
    await setDoc(doc(db, "settings", "apiPricing"), { supplierApiEndpoints: { catalog: "https://private.example/api" } });
    await setDoc(doc(db, "adminSettings", "apiPricing"), { supplierApiEndpoints: { catalog: "https://private.example/api" } });
    await setDoc(doc(db, "services", "service-1"), {
      name: "Test top-up",
      enabled: true,
      packageQuantity: 3,
      price: 10,
      currency: "TRY",
      provider: "manual",
      fulfillment: "manual",
      estimatedTime: "15-30 دقيقة",
      refundPolicy: "قبل التنفيذ يمكن مراجعة الإدارة؛ بعد التسليم تخضع الحالة لطبيعة الخدمة والقانون."
    });
  });
});

// Matches the object passed to addDoc() by createOrder() in src/App.tsx.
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

async function createReservedOrder(orderId, order) {
  const db = customerDb(order.userId);
  const walletRef = doc(db, "wallets", order.userId);
  const orderRef = doc(db, "orders", orderId);
  const counterRef = doc(db, "counters", "orders");
  await runTransaction(db, async (tx) => {
    const walletSnap = await tx.get(walletRef);
    const counterSnap = await tx.get(counterRef);
    if (!walletSnap.exists()) throw new Error("wallet missing");
    const wallet = walletSnap.data();
    const displayId = (counterSnap.exists() ? counterSnap.data().value : 499) + 1;
    const reserved = { TRY: 0, USD: 0, SYP: 0, ...(wallet.reservedBalances || {}) };
    reserved[order.currency] = Number(reserved[order.currency] || 0) + order.amount;
    tx.update(walletRef, { reservedBalances: reserved, lastReservationOrderId: orderId });
    tx.set(counterRef, { value: displayId, updatedAt: serverTimestamp() });
    tx.set(doc(db, "counterMetadata", "orders"), { lastDocumentId: orderId, updatedAt: serverTimestamp() });
    tx.set(orderRef, { ...order, displayId, reservedAmount: order.amount, reservationStatus: "held" });
  });
}
function customerDb(uid = "customer-1") {
  return testEnv.authenticatedContext(uid).firestore();
}

test("wallet transaction history is private to its owner and administrators", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, "walletTransactions", "private-ledger-entry"), {
      userId: "customer-1", type: "admin_credit", amount: 25, currency: "TRY",
      description: "Private wallet entry", createdAt: new Date(), createdBy: "admin-1"
    });
    await setDoc(doc(db, "users", "admin-1"), {
      uid: "admin-1", email: "admin@example.com", role: "admin"
    });
  });
  const ownerDb = testEnv.authenticatedContext("customer-1").firestore();
  const otherDb = testEnv.authenticatedContext("customer-2").firestore();
  await assertSucceeds(getDoc(doc(ownerDb, "walletTransactions", "private-ledger-entry")));
  await assertSucceeds(getDocs(query(collection(ownerDb, "walletTransactions"), where("userId", "==", "customer-1"))));
  await assertFails(getDoc(doc(otherDb, "walletTransactions", "private-ledger-entry")));
  await assertFails(getDocs(query(collection(otherDb, "walletTransactions"), where("userId", "==", "customer-1"))));
  await assertSucceeds(getDoc(doc(testEnv.authenticatedContext("admin-1").firestore(), "walletTransactions", "private-ledger-entry")));
});

test("admins can create payment ledger entries with validated balance and debt snapshots", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), "users", "admin-1"), {
      uid: "admin-1", email: "admin@example.com", role: "admin"
    });
  });
  await assertSucceeds(setDoc(doc(testEnv.authenticatedContext("admin-1").firestore(), "walletTransactions", "payment-entry"), {
    userId: "customer-1", type: "payment", amount: -100, amountExact: "-100.00000000000001", currency: "TRY",
    description: "Payment — debt settlement", displayId: 19431,
    balanceBefore: 250, balanceAfter: 250, debtBefore: 500, debtAfter: 400,
    amountAppliedToDebt: 100, relatedRequestId: "deposit-1",
    createdAt: new Date(), createdBy: "admin-1"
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

test("service documents are admin-only because they contain supplier metadata; all client writes remain denied", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), "users", "admin-1"), { uid: "admin-1", role: "admin" });
    await setDoc(doc(context.firestore(), "services", "service-1"), { name: "Test service" });
  });
  const visitorDb = testEnv.unauthenticatedContext().firestore();
  const customer = customerDb();
  const adminDb = customerDb("admin-1");
  await assertFails(getDoc(doc(visitorDb, "services", "service-1")));
  await assertFails(getDocs(collection(visitorDb, "services")));
  await assertFails(getDoc(doc(customer, "services", "service-1")));
  await assertFails(getDocs(collection(customer, "services")));
  await assertSucceeds(getDoc(doc(adminDb, "services", "service-1")));
  await assertSucceeds(getDocs(collection(adminDb, "services")));
  await assertFails(setDoc(doc(customer, "services", "new-service"), { name: "Blocked" }));
  await assertFails(updateDoc(doc(adminDb, "services", "service-1"), { name: "Blocked update" }));
  await assertFails(deleteDoc(doc(adminDb, "services", "service-1")));
});

test("admin service writes require server-controlled catalog unpause and a strict service schema", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), "users", "admin-1"), { uid: "admin-1", role: "admin" });
  });
  const adminDb = customerDb("admin-1");
  const customer = customerDb();
  const service = {
    name: "Approved service", category: "Games", packageQuantity: 1,
    price: 12, currency: "TRY", enabled: true,
    supplierPrice: "10", supplierCurrency: "TRY",
    supplierProductType: null, supplierParams: [], supplierQtyValues: null,
    supplierAvailable: true, supplierUnavailable: false, supplierOrderable: true
  };
  await assertFails(setDoc(doc(adminDb, "services", "locked-service"), service));
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), "adminSettings", "catalogControl"), { paused: true });
  });
  await assertFails(setDoc(doc(adminDb, "services", "paused-service"), service));
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await updateDoc(doc(context.firestore(), "adminSettings", "catalogControl"), { paused: false });
  });
  await assertSucceeds(setDoc(doc(adminDb, "services", "approved-service"), service));
  await assertSucceeds(setDoc(doc(adminDb, "services", "legacy-disabled-service"), {
    name: "Legacy unpriced listing", category: "Apps", packageQuantity: 1000,
    price: 0, currency: "TRY", enabled: false, catalogVisible: true,
    minimumOrderAmount: 1, pricingNote: "بانتظار اعتماد السعر",
    sourceCatalog: "live-apps", fulfillment: "manual"
  }));
  await assertSucceeds(setDoc(doc(adminDb, "services", "custom-amount-service"), {
    name: "Custom amount service", category: "Utilities", packageQuantity: 1,
    price: 0, currency: "TRY", enabled: true, allowCustomAmount: true,
    minimumOrderAmount: 1, serviceFee: 0, fulfillment: "manual"
  }));
  await assertFails(setDoc(doc(adminDb, "services", "zero-price-active-service"), {
    ...service, price: 0
  }));
  await assertFails(setDoc(doc(adminDb, "services", "extra-field-service"), {
    ...service, supplierApiToken: "must-never-be-stored"
  }));
  await assertFails(setDoc(doc(customer, "services", "customer-service"), service));
  await assertFails(setDoc(doc(adminDb, "adminSettings", "catalogControl"), { paused: false }));
});

test("supplier staging stays readable only to admins and rejects every client write", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, "users", "admin-1"), { uid: "admin-1", role: "admin" });
    await setDoc(doc(db, "supplierCatalogStaging", "supplier-item-1"), { provider: "alayhamcell", name: "Saved supplier item" });
  });
  const customer = customerDb();
  const adminDb = customerDb("admin-1");
  const itemRef = doc(adminDb, "supplierCatalogStaging", "supplier-item-1");
  await assertFails(getDoc(doc(customer, "supplierCatalogStaging", "supplier-item-1")));
  await assertSucceeds(getDoc(itemRef));
  await assertFails(setDoc(doc(adminDb, "supplierCatalogStaging", "new-item"), { name: "Blocked" }));
  await assertFails(updateDoc(itemRef, { name: "Blocked update" }));
  await assertFails(deleteDoc(itemRef));
});

test("public visitors can get only the allowlisted public settings documents", async () => {
  const db = testEnv.unauthenticatedContext().firestore();
  await assertSucceeds(getDoc(doc(db, "settings", "exchangeRates")));
  await assertSucceeds(getDoc(doc(db, "settings", "categoryImages")));
  await assertSucceeds(getDoc(doc(db, "settings", "storeCategories")));
  await assertFails(getDoc(doc(db, "settings", "apiPricing")));
  await assertFails(getDocs(collection(db, "settings")));
});

test("customers cannot read supplier settings or counter metadata", async () => {
  const db = customerDb();
  await assertFails(getDoc(doc(db, "settings", "apiPricing")));
  await assertFails(getDoc(doc(db, "adminSettings", "apiPricing")));
  await assertFails(getDoc(doc(db, "counterMetadata", "accounts")));
});

test("admins can read supplier settings and counter metadata", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), "users", "admin-1"), { uid: "admin-1", role: "admin" });
    await setDoc(doc(context.firestore(), "counterMetadata", "accounts"), { lastDocumentId: "customer-1" });
  });
  const db = customerDb("admin-1");
  await assertSucceeds(getDoc(doc(db, "settings", "apiPricing")));
  await assertSucceeds(getDoc(doc(db, "adminSettings", "apiPricing")));
  await assertSucceeds(getDoc(doc(db, "counterMetadata", "accounts")));
});

test("customer can create the exact app order payload for an enabled packaged service", async () => {
  await createReservedOrder("valid-order", validOrder());
});

test("customer without a personal markup pays the catalog price of 110 TRY", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await updateDoc(doc(context.firestore(), "services", "service-1"), {
      packageQuantity: 1, price: 110, minimumOrderAmount: 1, serviceFee: 0
    });
  });
  await createReservedOrder("catalog-price-110-order", validOrder({
    quantity: 1, packageQuantity: 1, unitPrice: 110, amount: 110, reservedAmount: 110
  }));
});

test("customer 8% markup replaces the catalog margin in Firestore order validation", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await updateDoc(doc(db, "users", "customer-1"), { customMarkupPercent: 8 });
    await updateDoc(doc(db, "services", "service-1"), {
      packageQuantity: 1, price: 100, minimumOrderAmount: 1, serviceFee: 0
    });
  });
  await createReservedOrder("eight-percent-manual-order", validOrder({
    quantity: 1,
    packageQuantity: 1,
    unitPrice: 108,
    serviceFee: 0,
    amount: 108,
    reservedAmount: 108
  }));
});

test("service-specific markup overrides the general user markup in Firestore rules", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await updateDoc(doc(db, "users", "customer-1"), {
      customMarkupPercent: 20,
      customServiceMarkupPercents: { "service-1": 8 }
    });
    await updateDoc(doc(db, "services", "service-1"), {
      packageQuantity: 1, price: 100, minimumOrderAmount: 1, serviceFee: 0
    });
  });
  await createReservedOrder("app-eight-percent-order", validOrder({
    quantity: 1,
    packageQuantity: 1,
    unitPrice: 108,
    serviceFee: 0,
    amount: 108,
    reservedAmount: 108
  }));
});

test("customer can create order using a numeric custom package price", async () => {
  const customUnitPrice = 9.99 / 3;
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), "users", "customer-1"), {
      uid: "customer-1", accountNumber: 100, email: "customer@example.com", role: "customer",
      customPrices: { "service-1": 9.99 }
    });
  });
  await createReservedOrder("custom-price-order", validOrder({
    unitPrice: customUnitPrice,
    serviceFee: 0,
    amount: Math.max(500, customUnitPrice * 2)
  }));
});

test("customer can use public price when customPrices is absent", async () => {
  await createReservedOrder("public-price-order", validOrder());
});

test("customer cannot reserve more than the prepaid balance", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await updateDoc(doc(context.firestore(), "wallets", "customer-1"), { balances: { TRY: 100, USD: 0, SYP: 0 } });
  });
  await assertFails(createReservedOrder("overdraft-order", validOrder()));
});

test("customer cannot increase wallet reservations without creating a matching order", async () => {
  await assertFails(updateDoc(doc(customerDb(), "wallets", "customer-1"), {
    reservedBalances: { TRY: 500, USD: 0, SYP: 0 },
    lastReservationOrderId: "missing-order"
  }));
});

test("two concurrent-style orders cannot reuse the same available balance", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await updateDoc(doc(context.firestore(), "wallets", "customer-1"), { balances: { TRY: 600, USD: 0, SYP: 0 } });
  });
  await createReservedOrder("first-order", validOrder());
  await assertFails(createReservedOrder("second-order", validOrder()));
});

test("manual order pricing remains correct when TRY service is paid from a USD wallet", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await updateDoc(doc(context.firestore(), "services", "service-1"), {
      packageQuantity: 1, price: 108, minimumOrderAmount: 1, serviceFee: 0
    });
    await updateDoc(doc(context.firestore(), "wallets", "customer-1"), {
      balances: { TRY: 10000, USD: 10000, SYP: 0 }
    });
  });
  const serviceAmount = 108;
  const paymentAmount = Math.ceil((serviceAmount / 42 - 1e-9) * 100) / 100;
  await createReservedOrder("try-service-usd-payment", validOrder({
    quantity: 1,
    packageQuantity: 1,
    unitPrice: paymentAmount,
    serviceFee: 0,
    amount: paymentAmount,
    reservedAmount: paymentAmount,
    currency: "USD",
    serviceAmount,
    serviceCurrency: "TRY",
    exchangeRate: paymentAmount / serviceAmount
  }));
});

test("customer cannot forge the exchange rate for a cross-currency order", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await updateDoc(doc(context.firestore(), "services", "service-1"), {
      packageQuantity: 1, price: 108, minimumOrderAmount: 1, serviceFee: 0
    });
    await updateDoc(doc(context.firestore(), "wallets", "customer-1"), {
      balances: { TRY: 10000, USD: 10000, SYP: 0 }
    });
  });
  await assertFails(createReservedOrder("forged-usd-exchange-rate", validOrder({
    quantity: 1,
    packageQuantity: 1,
    unitPrice: 2.16,
    serviceFee: 0,
    amount: 2.16,
    reservedAmount: 2.16,
    currency: "USD",
    serviceAmount: 108,
    serviceCurrency: "TRY",
    exchangeRate: 0.02
  })));
});

test("customer cannot forge the unit price or amount in a fully reserved order transaction", async () => {
  await assertFails(createReservedOrder("forged-price", validOrder({
    unitPrice: 1, amount: 2, reservedAmount: 2
  })));
});

test("customer cannot submit an amount inconsistent with price times quantity", async () => {
  await assertFails(createReservedOrder("forged-amount", validOrder({
    amount: 1, reservedAmount: 1
  })));
});

test("customer cannot change service currency or package quantity", async () => {
  await assertFails(setDoc(doc(customerDb(), "orders", "forged-currency"), validOrder({ currency: "USD" })));
  await assertFails(setDoc(doc(customerDb(), "orders", "forged-package"), validOrder({ packageQuantity: 1 })));
});

test("customer cannot create an order for another user", async () => {
  await assertFails(setDoc(doc(customerDb(), "orders", "other-user"), validOrder({ userId: "customer-2" })));
});

test("customer cannot order a disabled service", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), "services", "service-1"), {
      name: "Test top-up", enabled: false, packageQuantity: 3, price: 10, currency: "TRY"
    });
  });
  await assertFails(setDoc(doc(customerDb(), "orders", "disabled-service"), validOrder()));
});

test("customer cannot create an order without a matching profile document", async () => {
  await assertFails(setDoc(doc(customerDb("customer-without-profile"), "orders", "missing-profile"), validOrder({
    userId: "customer-without-profile"
  })));
});

test("customer cannot request automatic supplier fulfillment from the client", async () => {
  await assertFails(createReservedOrder("forged-api-fulfillment", validOrder({ fulfillment: "api" })));
});

test("customer cannot add fields outside the order contract", async () => {
  await assertFails(setDoc(doc(customerDb(), "orders", "extra-field"), validOrder({ role: "admin" })));
});

test("customer can read their own order but another customer cannot", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), "orders", "private-order"), validOrder());
  });
  await assertSucceeds(getDoc(doc(customerDb(), "orders", "private-order")));
  await assertFails(getDoc(doc(customerDb("customer-2"), "orders", "private-order")));
});

test("admin can read customer orders", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, "users", "admin-1"), { uid: "admin-1", role: "admin" });
    await setDoc(doc(db, "orders", "admin-visible-order"), validOrder());
  });
  await assertSucceeds(getDoc(doc(customerDb("admin-1"), "orders", "admin-visible-order")));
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

test("admin orders query supports the dashboard's newest-first ordering", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, "users", "admin-1"), { uid: "admin-1", role: "admin" });
    await setDoc(doc(db, "orders", "admin-list-order"), validOrder());
  });
  const db = customerDb("admin-1");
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


test("customer can submit a variable-amount utility bill with its fixed service fee", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), "services", "utility-bill"), {
      name: "Electricity bill", enabled: true, packageQuantity: 1, price: 1,
      currency: "TRY", allowCustomAmount: true, minimumOrderAmount: 1, serviceFee: 75,
      estimatedTime: "15-30 دقيقة", refundPolicy: "قبل التنفيذ يمكن مراجعة الإدارة؛ بعد التسليم تخضع الحالة لطبيعة الخدمة والقانون."
    });
  });
  await createReservedOrder("utility-bill-order", {
    ...validOrder(),
    serviceId: "utility-bill",
    serviceName: "Electricity bill",
    quantity: 1,
    packageQuantity: 1,
    baseAmount: 175,
    unitPrice: 175,
    serviceFee: 75,
    amount: 250, reservedAmount: 250
  });
});

test("customer markup is applied to a variable amount before fee and reservation", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await updateDoc(doc(db, "users", "customer-1"), { customMarkupPercent: 8 });
    await setDoc(doc(db, "services", "marked-up-utility-bill"), {
      name: "Electricity bill", enabled: true, packageQuantity: 1, price: 1,
      currency: "TRY", allowCustomAmount: true, minimumOrderAmount: 1, serviceFee: 2,
      estimatedTime: "15-30 دقيقة",
      refundPolicy: "قبل التنفيذ يمكن مراجعة الإدارة؛ بعد التسليم تخضع الحالة لطبيعة الخدمة والقانون.",
      fulfillment: "manual"
    });
  });
  await createReservedOrder("marked-up-utility-order", {
    ...validOrder(),
    serviceId: "marked-up-utility-bill",
    serviceName: "Electricity bill",
    quantity: 1,
    packageQuantity: 1,
    baseAmount: 100,
    unitPrice: 108,
    serviceFee: 2,
    amount: 110,
    reservedAmount: 110
  });
});

test("customer with 8% markup cannot underpay a variable-amount order", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await updateDoc(doc(db, "users", "customer-1"), { customMarkupPercent: 8 });
    await setDoc(doc(db, "services", "underpaid-marked-up-utility"), {
      name: "Electricity bill", enabled: true, packageQuantity: 1, price: 1,
      currency: "TRY", allowCustomAmount: true, minimumOrderAmount: 1, serviceFee: 2,
      estimatedTime: "15-30 دقيقة",
      refundPolicy: "قبل التنفيذ يمكن مراجعة الإدارة؛ بعد التسليم تخضع الحالة لطبيعة الخدمة والقانون.",
      fulfillment: "manual"
    });
  });
  await assertFails(createReservedOrder("underpaid-marked-up-utility-order", {
    ...validOrder(),
    serviceId: "underpaid-marked-up-utility",
    serviceName: "Electricity bill",
    quantity: 1,
    packageQuantity: 1,
    baseAmount: 100,
    unitPrice: 100,
    serviceFee: 2,
    amount: 102,
    reservedAmount: 102
  }));
});

test("customer cannot forge the fixed service fee on a variable-amount bill", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), "services", "utility-bill"), {
      name: "Electricity bill", enabled: true, packageQuantity: 1, price: 1,
      currency: "TRY", allowCustomAmount: true, minimumOrderAmount: 10, serviceFee: 75,
      estimatedTime: "15-30 دقيقة", refundPolicy: "قبل التنفيذ يمكن مراجعة الإدارة؛ بعد التسليم تخضع الحالة لطبيعة الخدمة والقانون."
    });
  });
  await assertFails(createReservedOrder("utility-bill-forged-fee", {
    ...validOrder(), serviceId: "utility-bill", serviceName: "Electricity bill",
    quantity: 1, packageQuantity: 1, baseAmount: 175, unitPrice: 175,
    serviceFee: 0, amount: 175, reservedAmount: 175
  }));
});

test("customer order must respect the 500 TRY minimum", async () => {
  await createReservedOrder("minimum-order", validOrder({ amount: 500, reservedAmount: 500 }));
  await assertFails(createReservedOrder("below-minimum", validOrder({
    amount: 499.99, reservedAmount: 499.99
  })));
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
    await setDoc(doc(context.firestore(), "users", "admin-1"), {
      uid: "admin-1", role: "admin", email: "admin@example.com"
    });
  });
  await assertSucceeds(getDoc(doc(customerDb("admin-1"), "users", "customer-1")));
});

test("customer cannot directly read another customer's profile", async () => {
  await assertFails(getDoc(doc(customerDb("customer-2"), "users", "customer-1")));
});


test("customer cannot forge the execution estimate or refund policy copied from the service", async () => {
  await assertFails(createReservedOrder("forged-service-terms", validOrder({
    estimatedTime: "فوري",
    refundPolicy: "استرداد مضمون دائماً"
  })));
});


test("admin cannot mark an order completed while releasing rather than capturing its reservation", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, "users", "admin-1"), { uid: "admin-1", role: "admin" });
    await setDoc(doc(db, "orders", "settlement-mismatch"), validOrder({
      userId: "customer-1", status: "pending", reservationStatus: "held"
    }));
  });
  await assertFails(updateDoc(doc(customerDb("admin-1"), "orders", "settlement-mismatch"), {
    status: "completed", reservationStatus: "released", reviewedBy: "admin-1", reviewedAt: serverTimestamp()
  }));
});

test("admin can manually settle an API order only when the supplier result is unknown", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, "users", "admin-1"), { uid: "admin-1", role: "admin" });
    await setDoc(doc(db, "orders", "unknown-api-order"), validOrder({
      userId: "customer-1", fulfillment: "api", status: "processing",
      supplierStatus: "unknown", reservationStatus: "held", reservedAmount: 500
    }));
  });
  await assertSucceeds(updateDoc(doc(customerDb("admin-1"), "orders", "unknown-api-order"), {
    status: "completed", reservationStatus: "captured",
    reviewedBy: "admin-1", reviewedAt: serverTimestamp(),
    supplierManualDecision: "completed", supplierManualReviewedBy: "admin-1"
  }));
});

test("admin unknown-result completion transaction settles wallet, ledger, order, and lock atomically", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, "users", "admin-1"), { uid: "admin-1", role: "admin" });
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
      dateKey: "2026-12-10", deposits: 0, shipments: 0
    });
  });

  const db = customerDb("admin-1");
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
      reviewedBy: "admin-1", reviewedAt: serverTimestamp(),
      supplierManualDecision: "completed", supplierManualReviewedBy: "admin-1"
    });
    if (lockSnap.exists()) tx.delete(lockRef);
    tx.set(doc(db, "walletTransactions", "unknown-api-ledger"), {
      userId: "customer-1", type: "purchase", amount: -order.amount,
      currency: order.currency, description: "Verified supplier completion",
      relatedOrderId: "unknown-api-atomic", createdAt: serverTimestamp(), createdBy: "admin-1"
    });
    tx.set(statsRef, {
      dateKey: "2026-12-10", deposits: statsSnap.data().deposits,
      shipments: statsSnap.data().shipments + 1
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
    await setDoc(doc(db, "users", "admin-1"), { uid: "admin-1", role: "admin" });
    await setDoc(doc(db, "orders", "unknown-api-reject"), validOrder({
      userId: "customer-1", fulfillment: "api", status: "processing",
      supplierStatus: "unknown", reservationStatus: "held", reservedAmount: 500
    }));
  });
  await assertSucceeds(updateDoc(doc(customerDb("admin-1"), "orders", "unknown-api-reject"), {
    status: "rejected", reservationStatus: "released",
    reviewedBy: "admin-1", reviewedAt: serverTimestamp(),
    supplierManualDecision: "rejected", supplierManualReviewedBy: "admin-1"
  }));
});

test("admin cannot use unknown-result override metadata for a known supplier result", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, "users", "admin-1"), { uid: "admin-1", role: "admin" });
    await setDoc(doc(db, "orders", "accepted-api-order"), validOrder({
      userId: "customer-1", fulfillment: "api", status: "processing",
      supplierStatus: "accept", reservationStatus: "held", reservedAmount: 500
    }));
  });
  await assertFails(updateDoc(doc(customerDb("admin-1"), "orders", "accepted-api-order"), {
    status: "rejected", reservationStatus: "released",
    reviewedBy: "admin-1", reviewedAt: serverTimestamp(),
    supplierManualDecision: "rejected", supplierManualReviewedBy: "admin-1"
  }));
});

test("admin wallet writes enforce bounded currency maps and reject unexpected fields", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), "users", "admin-1"), { uid: "admin-1", role: "admin" });
  });
  const adminDb = customerDb("admin-1");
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
    await setDoc(doc(context.firestore(), "users", "admin-1"), { uid: "admin-1", role: "admin" });
  });
  const adminDb = customerDb("admin-1");
  await assertFails(setDoc(doc(adminDb, "walletTransactions", "bad-ledger"), {
    userId: "customer-1", type: "deposit", amount: 500, currency: "TRY",
    description: "invalid extra field", createdAt: serverTimestamp(), createdBy: "admin-1",
    secret: "not-allowed"
  }));
  await assertSucceeds(setDoc(doc(adminDb, "walletTransactions", "valid-ledger"), {
    userId: "customer-1", type: "deposit", amount: 500, currency: "TRY",
    description: "manual deposit", createdAt: serverTimestamp(), createdBy: "admin-1"
  }));
});

test("admin can release a supplier order lock only atomically with a terminal order update", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, "users", "admin-1"), { uid: "admin-1", role: "admin" });
    await setDoc(doc(db, "orders", "supplier-order-1"), {
      ...validOrder(), userId: "customer-1", status: "processing",
      reservationStatus: "held", reservedAmount: 500
    });
    await setDoc(doc(db, "supplierOrderLocks", "supplier-lock-1"), {
      userId: "customer-1", serviceId: "service-1", activeOrderId: "supplier-order-1"
    });
  });
  const db = customerDb("admin-1");
  const orderRef = doc(db, "orders", "supplier-order-1");
  const lockRef = doc(db, "supplierOrderLocks", "supplier-lock-1");
  await assertFails(deleteDoc(lockRef));
  await assertSucceeds(runTransaction(db, async tx => {
    tx.update(orderRef, {
      status: "completed", reservationStatus: "captured",
      reviewedBy: "admin-1", reviewedAt: serverTimestamp()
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
    await setDoc(doc(db, "users", "admin-1"), { uid: "admin-1", role: "admin" });
    await setDoc(doc(db, "orders", "already-completed"), validOrder({
      userId: "customer-1", status: "completed", reservationStatus: "captured"
    }));
    await setDoc(doc(db, "orders", "already-rejected"), validOrder({
      userId: "customer-1", status: "rejected", reservationStatus: "released"
    }));
  });

  const adminDb = customerDb("admin-1");
  await assertFails(updateDoc(doc(adminDb, "orders", "already-completed"), {
    status: "rejected", reservationStatus: "released",
    reviewedBy: "admin-1", reviewedAt: serverTimestamp()
  }));
  await assertFails(updateDoc(doc(adminDb, "orders", "already-rejected"), {
    status: "completed", reservationStatus: "captured",
    reviewedBy: "admin-1", reviewedAt: serverTimestamp()
  }));
});

test("admin cannot change a pending order; only processing orders may be finalized", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, "users", "admin-1"), { uid: "admin-1", role: "admin" });
    await setDoc(doc(db, "orders", "still-pending"), validOrder({
      userId: "customer-1", status: "pending", reservationStatus: "held"
    }));
  });

  await assertFails(updateDoc(doc(customerDb("admin-1"), "orders", "still-pending"), {
    status: "completed", reservationStatus: "captured",
    reviewedBy: "admin-1", reviewedAt: serverTimestamp()
  }));
});


test("admins can save general and per-service customer markup percentages", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), "users", "admin-1"), {
      uid: "admin-1", email: "admin@example.com", role: "admin"
    });
  });
  const adminDb = testEnv.authenticatedContext("admin-1").firestore();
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
    await setDoc(doc(context.firestore(), "users", "admin-1"), {
      uid: "admin-1", email: "admin@example.com", role: "admin"
    });
  });
  const adminDb = testEnv.authenticatedContext("admin-1").firestore();
  await assertFails(updateDoc(doc(adminDb, "users", "customer-1"), {
    customMarkupPercent: 1001
  }));
});


test("supplier cost and profit audit records are visible only to administrators and are server-write-only", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, "users", "admin-1"), { uid: "admin-1", role: "admin" });
    await setDoc(doc(db, "orderFinancials", "order-private-1"), {
      orderId: "order-private-1",
      supplierCostExact: "548.0015116780001",
      saleAmountExact: "602.80166284580011",
      grossProfitExact: "54.80015116780001",
      currency: "TRY"
    });
  });
  const customer = customerDb();
  const adminDb = customerDb("admin-1");
  await assertFails(getDoc(doc(customer, "orderFinancials", "order-private-1")));
  await assertFails(getDocs(collection(customer, "orderFinancials")));
  await assertSucceeds(getDoc(doc(adminDb, "orderFinancials", "order-private-1")));
  await assertSucceeds(getDocs(collection(adminDb, "orderFinancials")));
  await assertFails(setDoc(doc(adminDb, "orderFinancials", "forged"), { grossProfitExact: "999999" }));
  await assertFails(updateDoc(doc(adminDb, "orderFinancials", "order-private-1"), { grossProfitExact: "0" }));
});
