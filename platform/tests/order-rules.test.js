import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { initializeTestEnvironment, assertSucceeds, assertFails } from "@firebase/rules-unit-testing";
import { doc, setDoc, serverTimestamp } from "firebase/firestore";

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
      email: "customer@example.com",
      role: "customer"
    });
    await setDoc(doc(db, "services", "service-1"), {
      name: "Test top-up",
      enabled: true,
      packageQuantity: 1,
      price: 10,
      currency: "TRY"
    });
  });
});

function validOrder(overrides = {}) {
  return {
    userId: "customer-1",
    customerEmail: "customer@example.com",
    customerName: "Test Customer",
    serviceId: "service-1",
    serviceName: "Test top-up",
    target: "905555555555",
    quantity: 2,
    packageQuantity: 1,
    unitPrice: 10,
    amount: 20,
    currency: "TRY",
    status: "pending",
    createdAt: serverTimestamp(),
    ...overrides
  };
}

test("customer can create a valid order for an enabled service", async () => {
  const db = testEnv.authenticatedContext("customer-1").firestore();
  await assertSucceeds(setDoc(doc(db, "orders", "valid-order"), validOrder()));
});

test("customer cannot create an order with a forged price or amount", async () => {
  const db = testEnv.authenticatedContext("customer-1").firestore();
  await assertFails(setDoc(doc(db, "orders", "forged-price"), validOrder({ unitPrice: 1, amount: 2 })));
});

test("customer cannot create an order for another user", async () => {
  const db = testEnv.authenticatedContext("customer-1").firestore();
  await assertFails(setDoc(doc(db, "orders", "other-user"), validOrder({ userId: "customer-2" })));
});

test("customer cannot order a disabled service", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), "services", "service-1"), {
      name: "Test top-up", enabled: false, packageQuantity: 1, price: 10, currency: "TRY"
    });
  });
  const db = testEnv.authenticatedContext("customer-1").firestore();
  await assertFails(setDoc(doc(db, "orders", "disabled-service"), validOrder()));
});

test("customer cannot create an order without a profile document", async () => {
  const db = testEnv.authenticatedContext("customer-without-profile").firestore();
  await assertFails(setDoc(doc(db, "orders", "missing-profile"), validOrder({
    userId: "customer-without-profile"
  })));
});
