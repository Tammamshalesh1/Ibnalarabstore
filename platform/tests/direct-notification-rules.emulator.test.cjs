const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { initializeTestEnvironment, assertSucceeds, assertFails } = require("@firebase/rules-unit-testing");
const { doc, setDoc, deleteDoc, collection, getDocs, query, limit, writeBatch } = require("firebase/firestore");

let env;
const OWNER_ADMIN_UID = "MSch8kbQtcbJd8bZwZUyMqIahcs2";
test("only the store owner can load customers and create direct messages with verified sender metadata", async () => {
  const emulatorAddress = process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";
  const [emulatorHost, emulatorPort] = emulatorAddress.split(":");
  env = await initializeTestEnvironment({
    projectId: "demo-ibnalarabstore-direct-messages",
    firestore: { host: emulatorHost, port: Number(emulatorPort), rules: fs.readFileSync("firestore.rules", "utf8") }
  });
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    await setDoc(doc(db, "users", OWNER_ADMIN_UID), { uid: OWNER_ADMIN_UID, role: "Admin", accountNumber: 1 });
    await setDoc(doc(db, "users", "other-admin"), { uid: "other-admin", role: "admin", accountNumber: 2 });
    await setDoc(doc(db, "users", "customer-one"), { uid: "customer-one", role: "customer", accountNumber: 1001, displayName: "Customer One" });
    await setDoc(doc(db, "users", "customer-two"), { uid: "customer-two", role: "customer", accountNumber: 1002, displayName: "Customer Two" });
  });
  const testRunId = Date.now().toString();
  const adminDb = env.authenticatedContext(OWNER_ADMIN_UID).firestore();
  const otherAdminDb = env.authenticatedContext("other-admin").firestore();
  const customerDb = env.authenticatedContext("customer-one").firestore();
  const secondCustomerDb = env.authenticatedContext("customer-two").firestore();
  const users = await assertSucceeds(getDocs(query(collection(adminDb, "users"), limit(500))));
  assert.equal(users.size, 4);
  await assertFails(getDocs(query(collection(otherAdminDb, "users"), limit(500))));
  await assertFails(setDoc(doc(otherAdminDb, "announcements", "unauthorized-admin-" + testRunId), {
    title: "رسالة مباشرة", message: "غير مصرح", createdAt: new Date(), createdBy: "other-admin"
  }));
  await assertSucceeds(setDoc(doc(adminDb, "users", "customer-one", "notifications", "direct-1-" + testRunId), {
    title: "رسالة مباشرة", message: "اختبار رسالة خاصة", kind: "direct", read: false, createdAt: new Date(), createdBy: OWNER_ADMIN_UID
  }));
  await assertSucceeds(setDoc(doc(adminDb, "users", "customer-one", "notifications", "system-order-" + testRunId), {
    title: "تحديث الطلب", message: "تم تحديث حالة الطلب", kind: "order_completed", read: false, createdAt: new Date(), createdBy: OWNER_ADMIN_UID
  }));
  await assertFails(setDoc(doc(adminDb, "users", "customer-one", "notifications", "spoofed-" + testRunId), {
    title: "رسالة مباشرة", message: "اختبار", kind: "direct", read: false, createdAt: new Date(), createdBy: "another-admin"
  }));
  await assertFails(setDoc(doc(customerDb, "users", "customer-two", "notifications", "unauthorized-" + testRunId), {
    title: "رسالة مباشرة", message: "اختبار", kind: "direct", read: false, createdAt: new Date(), createdBy: "customer-one"
  }));
  await assertSucceeds(setDoc(doc(adminDb, "announcements", "announcement-1-" + testRunId), {
    title: "رسالة مباشرة", message: "رسالة للجميع", createdAt: new Date(), createdBy: OWNER_ADMIN_UID
  }));
  await assertFails(setDoc(doc(customerDb, "announcements", "announcement-2-" + testRunId), {
    title: "رسالة مباشرة", message: "غير مصرح", createdAt: new Date(), createdBy: "customer-one"
  }));

  const depositRates = { usdFrom: 164, usdToTry: 8190, sypFrom: 30000, sypToTry: 9080 };
  await env.withSecurityRulesDisabled(async context => {
    await setDoc(doc(context.firestore(), "settings", "walletDepositRates"), depositRates);
  });
  const depositId = "deposit-valid-" + testRunId;
  const validDeposit = writeBatch(customerDb);
  validDeposit.set(doc(customerDb, "depositRequests", depositId), {
    displayId: 1000, userId: "customer-one", amount: 10, currency: "USD", method: "نقداً", reference: "",
    receiptImageDataUrl: "data:image/webp;base64,UklGRg==", walletDepositRate: depositRates, status: "pending", createdAt: new Date()
  });
  validDeposit.set(doc(customerDb, "depositLocks", "customer-one"), { requestId: depositId, userId: "customer-one", createdAt: new Date() });
  validDeposit.set(doc(customerDb, "counters", "deposits"), { value: 1000 });
  validDeposit.set(doc(customerDb, "counterMetadata", "deposits"), { lastDocumentId: depositId });
  await assertSucceeds(validDeposit.commit());

  const invalidReceiptId = "deposit-no-receipt-" + testRunId;
  const invalidReceipt = writeBatch(secondCustomerDb);
  invalidReceipt.set(doc(secondCustomerDb, "depositRequests", invalidReceiptId), {
    displayId: 1001, userId: "customer-two", amount: 10, currency: "USD", method: "نقداً", reference: "",
    walletDepositRate: depositRates, status: "pending", createdAt: new Date()
  });
  invalidReceipt.set(doc(secondCustomerDb, "depositLocks", "customer-two"), { requestId: invalidReceiptId, userId: "customer-two", createdAt: new Date() });
  invalidReceipt.update(doc(secondCustomerDb, "counters", "deposits"), { value: 1001 });
  invalidReceipt.update(doc(secondCustomerDb, "counterMetadata", "deposits"), { lastDocumentId: invalidReceiptId });
  await assertFails(invalidReceipt.commit());

  const invalidRateId = "deposit-bad-rate-" + testRunId;
  const invalidRate = writeBatch(secondCustomerDb);
  invalidRate.set(doc(secondCustomerDb, "depositRequests", invalidRateId), {
    displayId: 1001, userId: "customer-two", amount: 10, currency: "USD", method: "نقداً", reference: "",
    receiptImageDataUrl: "data:image/webp;base64,UklGRg==",
    walletDepositRate: { ...depositRates, usdToTry: 1 }, status: "pending", createdAt: new Date()
  });
  invalidRate.set(doc(secondCustomerDb, "depositLocks", "customer-two"), { requestId: invalidRateId, userId: "customer-two", createdAt: new Date() });
  invalidRate.update(doc(secondCustomerDb, "counters", "deposits"), { value: 1001 });
  invalidRate.update(doc(secondCustomerDb, "counterMetadata", "deposits"), { lastDocumentId: invalidRateId });
  await assertFails(invalidRate.commit());

  await env.withSecurityRulesDisabled(async context => {
    await deleteDoc(doc(context.firestore(), "settings", "walletDepositRates"));
  });
  const defaultRateId = "deposit-default-rates-" + testRunId;
  const defaultRateDeposit = writeBatch(secondCustomerDb);
  defaultRateDeposit.set(doc(secondCustomerDb, "depositRequests", defaultRateId), {
    displayId: 1001, userId: "customer-two", amount: 10, currency: "USD", method: "نقداً", reference: "",
    receiptImageDataUrl: "data:image/webp;base64,UklGRg==",
    walletDepositRate: { usdFrom: 164, usdToTry: 8190, sypFrom: 30000, sypToTry: 9080 }, status: "pending", createdAt: new Date()
  });
  defaultRateDeposit.set(doc(secondCustomerDb, "depositLocks", "customer-two"), { requestId: defaultRateId, userId: "customer-two", createdAt: new Date() });
  defaultRateDeposit.update(doc(secondCustomerDb, "counters", "deposits"), { value: 1001 });
  defaultRateDeposit.update(doc(secondCustomerDb, "counterMetadata", "deposits"), { lastDocumentId: defaultRateId });
  await assertSucceeds(defaultRateDeposit.commit());
});
test.after(async () => { if (env) await env.cleanup(); });
