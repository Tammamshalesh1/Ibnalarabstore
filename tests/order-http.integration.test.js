"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { generateKeyPairSync, randomUUID } = require("node:crypto");
const admin = require("firebase-admin");
const { stableServiceId } = require("../approved-catalog");

const serviceIds = {
  main: stableServiceId("emulator-only-product"),
  eightPercent: stableServiceId("eight-percent-product"),
  precision: stableServiceId("precision-product"),
  underfunded: stableServiceId("underfunded-product"),
  numericPlayer: stableServiceId("numeric-player-id-product")
};

const projectId = process.env.GCLOUD_PROJECT || "";
const firestoreHost = process.env.FIRESTORE_EMULATOR_HOST || "";
const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST || "";
assert.ok(projectId.startsWith("demo-"), "Integration tests must use a demo Firebase project.");
assert.ok(firestoreHost, "Firestore Emulator must be active.");
assert.ok(authHost, "Firebase Auth Emulator must be active.");

const port = 18763;
const baseUrl = "http://127.0.0.1:" + port;
let serverProcess;
let testDb;
let testApp;
let serverOutput = "";

async function createAuthToken() {
  const response = await fetch(
    "http://" + authHost + "/identitytoolkit.googleapis.com/v1/accounts:signUp?key=emulator-test-key",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ returnSecureToken: true })
    }
  );
  const payload = await response.json();
  assert.equal(response.ok, true, "Auth Emulator anonymous sign-up failed: " + JSON.stringify(payload));
  assert.ok(payload.localId && payload.idToken, "Auth Emulator did not return a user and ID token.");
  return { uid: payload.localId, idToken: payload.idToken };
}

async function seedCustomer(user, balance) {
  await testDb.collection("users").doc(user.uid).set({
    uid: user.uid,
    email: user.uid + "@emulator.invalid",
    displayName: "Emulator customer",
    role: "customer",
    disabled: false
  });
  await testDb.collection("wallets").doc(user.uid).set({
    walletType: "prepaid",
    balances: { TRY: balance, USD: 0, SYP: 0 },
    reservedBalances: { TRY: 0, USD: 0, SYP: 0 },
    debts: { TRY: 0, USD: 0, SYP: 0 }
  });
}

async function setGeneralMarkupThroughAdminSettings(user, percent) {
  // Mirrors App.tsx saveUserGeneralMarkup: the admin's "Save general markup"
  // action persists this exact profile field.
  await testDb.collection("users").doc(user.uid).update({
    customMarkupPercent: percent,
    updatedAt: admin.firestore.FieldValue.serverTimestamp()
  });
}

async function setServiceMarkupThroughAdminSettings(user, serviceIdsToSet, percent) {
  // Mirrors App.tsx saveUserAppMarkup: merge the selected service IDs into the
  // user's existing application-specific percentages.
  const userRef = testDb.collection("users").doc(user.uid);
  const userSnap = await userRef.get();
  const customServiceMarkupPercents = { ...(userSnap.data()?.customServiceMarkupPercents || {}) };
  for (const serviceId of serviceIdsToSet) customServiceMarkupPercents[serviceId] = percent;
  await userRef.update({
    customServiceMarkupPercents,
    updatedAt: admin.firestore.FieldValue.serverTimestamp()
  });
}
async function postOrder(user, body) {
  return fetch(baseUrl + "/api/store/orders", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + user.idToken
    },
    body: JSON.stringify(body)
  });
}

async function waitForServer(child) {
  const deadline = Date.now() + 15000;
  let lastError;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error("Order API server exited before becoming ready.\n" + serverOutput);
    }
    try {
      const response = await fetch(baseUrl + "/health");
      if (response.ok) {
        const health = await response.json();
        assert.equal(health.firebase, true, "Server did not initialize Firebase Admin.");
        return;
      }
    } catch (error) {
      lastError = error;
    }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error("Order API server did not become ready: " + String(lastError || "") + "\n" + serverOutput);
}

test("HTTP order endpoint reserves once, is idempotent, and never contacts the supplier", async () => {
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" }
  });
  const serviceAccount = {
    type: "service_account",
    project_id: projectId,
    private_key_id: "emulator-test-key",
    private_key: privateKey,
    client_email: "firebase-adminsdk-emulator@" + projectId + ".iam.gserviceaccount.com",
    client_id: "000000000000000000000"
  };

  serverProcess = spawn(process.execPath, ["bot.js"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      NODE_ENV: "test",
      PORT: String(port),
      FIREBASE_SERVICE_ACCOUNT: JSON.stringify(serviceAccount),
      TELEGRAM_BOT_TOKEN: "",
      TELEGRAM_CHAT_ID: "",
      ALAYHAMCELL_API_TOKEN: "",
      GITHUB_CATALOG_TOKEN: "test-token",
      NODE_OPTIONS: [process.env.NODE_OPTIONS, "--require=" + require.resolve("./mock-catalog-github.cjs")].filter(Boolean).join(" ")
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  serverProcess.stdout.on("data", chunk => { serverOutput = (serverOutput + chunk.toString()).slice(-12000); });
  serverProcess.stderr.on("data", chunk => { serverOutput = (serverOutput + chunk.toString()).slice(-12000); });

  testApp = admin.initializeApp({ projectId }, "order-http-integration-seed");
  testDb = admin.firestore(testApp);

  try {
    await waitForServer(serverProcess);

    const customer = await createAuthToken();
    await seedCustomer(customer, 5000);
    await setGeneralMarkupThroughAdminSettings(customer, 20);

    const catalogResponse = await fetch(baseUrl + "/api/store/services");
    const catalogResult = await catalogResponse.json();
    assert.equal(catalogResponse.status, 200);
    assert.equal(catalogResult.ok, true);
    const publicMainProduct = catalogResult.data.find(item => item.id === serviceIds.main);
    assert.ok(publicMainProduct, "approved JSON product should be served to the storefront");
    assert.equal("supplierProductId" in publicMainProduct, false);
    assert.equal("supplierPrice" in publicMainProduct, false);

    const unauthenticated = await fetch(baseUrl + "/api/store/orders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({})
    });
    assert.equal(unauthenticated.status, 401, "Unauthenticated purchase must be rejected.");

    const requestId = randomUUID();
    const first = await postOrder(customer, {
      requestId,
      serviceId: serviceIds.main,
      quantity: 1,
      target: "EMULATOR-PLAYER-001"
    });
    const firstBody = await first.json();
    assert.equal(first.status, 200, "First purchase request failed: " + JSON.stringify(firstBody));
    assert.equal(firstBody.ok, true);
    assert.equal(firstBody.orderId, requestId);
    assert.equal(firstBody.status, "processing");
    assert.equal(firstBody.supplierStatus, "unknown", "No supplier token should produce an uncertain state, not a fake acceptance.");

    const orderRef = testDb.collection("orders").doc(requestId);
    const walletRef = testDb.collection("wallets").doc(customer.uid);
    const [orderSnap, walletSnap, counterSnap, metadataSnap] = await Promise.all([
      orderRef.get(),
      walletRef.get(),
      testDb.collection("counters").doc("orders").get(),
      testDb.collection("counterMetadata").doc("orders").get()
    ]);

    assert.equal(orderSnap.exists, true);
    assert.equal(orderSnap.get("reservationStatus"), "held");
    assert.equal(orderSnap.get("amount"), 480, "The general 20% user markup must replace the catalog margin and use the 400 TRY supplier cost.");
    assert.equal(orderSnap.get("unitPrice"), 480, "The server-calculated unit price must be supplier cost plus the user percentage.");
    assert.equal(orderSnap.get("supplierStatus"), "unknown");
    assert.equal(walletSnap.get("balances.TRY"), 5000, "Reservation must not debit the actual balance.");
    assert.equal(walletSnap.get("reservedBalances.TRY"), 480);
    assert.equal(counterSnap.get("value"), 500);
    assert.equal(metadataSnap.get("lastDocumentId"), requestId);
    assert.equal((await testDb.collection("supplierOrderLocks").get()).size, 0, "New requests must not create a per-service unresolved-order lock.");

    // The endpoint has a per-user 900 ms throttle; wait so this specifically
    // exercises the transaction's duplicate-request branch.
    await new Promise(resolve => setTimeout(resolve, 1000));
    const duplicate = await postOrder(customer, {
      requestId,
      serviceId: serviceIds.main,
      quantity: 1,
      target: "EMULATOR-PLAYER-001"
    });
    const duplicateBody = await duplicate.json();
    assert.equal(duplicate.status, 200, "Duplicate request failed: " + JSON.stringify(duplicateBody));
    assert.equal(duplicateBody.duplicate, true);
    assert.equal((await walletRef.get()).get("reservedBalances.TRY"), 480, "Duplicate request must not reserve funds twice.");
    assert.equal((await testDb.collection("orders").get()).size, 1, "Duplicate request must not create a second order.");

    // A distinct request for the same service is accepted while the first order
    // remains unresolved; the old service-level lock must not block it.
    await new Promise(resolve => setTimeout(resolve, 1000));
    await setServiceMarkupThroughAdminSettings(customer, [serviceIds.main], 30);
    const nextRequestId = randomUUID();
    const nextRequest = await postOrder(customer, {
      requestId: nextRequestId,
      serviceId: serviceIds.main,
      quantity: 2,
      target: "EMULATOR-PLAYER-002"
    });
    const nextRequestBody = await nextRequest.json();
    assert.equal(nextRequest.status, 200, "A different request must not be blocked by the unresolved previous order: " + JSON.stringify(nextRequestBody));
    assert.equal(nextRequestBody.ok, true);
    const appOverrideOrder = await testDb.collection("orders").doc(nextRequestId).get();
    assert.equal(appOverrideOrder.get("amount"), 1040, "The 30% app-specific markup must replace catalog margin and override the general 20% markup.");
    assert.equal(appOverrideOrder.get("unitPrice"), 520, "The app-specific percentage must be calculated from supplier cost.");
    assert.equal((await walletRef.get()).get("reservedBalances.TRY"), 1520);
    assert.equal((await testDb.collection("orders").get()).size, 2);

    const eightPercentCustomer = await createAuthToken();
    await seedCustomer(eightPercentCustomer, 1000);
    await setGeneralMarkupThroughAdminSettings(eightPercentCustomer, 8);
    const eightPercentRequestId = randomUUID();
    const eightPercentResponse = await postOrder(eightPercentCustomer, {
      requestId: eightPercentRequestId,
      serviceId: serviceIds.eightPercent,
      quantity: 1,
      target: "EMULATOR-PLAYER-008"
    });
    const eightPercentBody = await eightPercentResponse.json();
    assert.equal(eightPercentResponse.status, 200, "8% replacement pricing request failed: " + JSON.stringify(eightPercentBody));
    const eightPercentOrder = await testDb.collection("orders").doc(eightPercentRequestId).get();
    assert.equal(eightPercentOrder.get("amount"), 108, "Supplier cost 100 with a user margin of 8% must reserve exactly 108, not 118.8.");
    assert.equal(eightPercentOrder.get("unitPrice"), 108);
    assert.equal((await testDb.collection("wallets").doc(eightPercentCustomer.uid).get()).get("reservedBalances.TRY"), 108);
    assert.equal(eightPercentOrder.get("amountExact"), "108");
    assert.equal(eightPercentOrder.get("reservedAmountExact"), "108");
    assert.equal(eightPercentOrder.get("serviceAmountExact"), "108");
    const eightPercentFinancials = await testDb.collection("orderFinancials").doc(eightPercentRequestId).get();
    assert.equal(eightPercentFinancials.get("supplierCostExact"), "100");
    assert.equal(eightPercentFinancials.get("grossProfitExact"), "8");

    const precisionCustomer = await createAuthToken();
    await seedCustomer(precisionCustomer, 1000);
    await setGeneralMarkupThroughAdminSettings(precisionCustomer, 10);
    const precisionRequestId = randomUUID();
    const precisionResponse = await postOrder(precisionCustomer, {
      requestId: precisionRequestId,
      serviceId: serviceIds.precision,
      quantity: 100000,
      target: "EMULATOR-PRECISION-001"
    });
    const precisionBody = await precisionResponse.json();
    assert.equal(precisionResponse.status, 200, "High-precision order failed: " + JSON.stringify(precisionBody));
    const precisionOrder = await testDb.collection("orders").doc(precisionRequestId).get();
    assert.equal(precisionOrder.get("supplierCostExact"), undefined);
    assert.equal(precisionOrder.get("grossProfitExact"), undefined);
    const precisionFinancials = await testDb.collection("orderFinancials").doc(precisionRequestId).get();
    assert.equal(precisionFinancials.get("supplierCostExact"), "548.0015116780001");
    assert.equal(precisionFinancials.get("grossProfitExact"), "54.80015116780001");
    assert.equal(precisionOrder.get("amountExact"), "602.80166284580011");
    assert.equal(precisionOrder.get("reservedAmountExact"), "602.80166284580011");
    assert.equal(precisionOrder.get("amount"), 602.8016628458002, "Firestore numeric amount must round upward only once, not multiply an already-rounded unit Number.");
    assert.equal((await testDb.collection("wallets").doc(precisionCustomer.uid).get()).get("reservedBalances.TRY"), 602.8016628458002);

    // A customer without a percentage configured through the user-management
    // markup settings must be rejected; do not inject a test-only percentage.
    const poorCustomer = await createAuthToken();
    await seedCustomer(poorCustomer, 10);
    const noMarkupRequestId = randomUUID();
    const noMarkupResponse = await postOrder(poorCustomer, {
      requestId: noMarkupRequestId,
      serviceId: serviceIds.underfunded,
      quantity: 1,
      target: "EMULATOR-PLAYER-002"
    });
    const noMarkupBody = await noMarkupResponse.json();
    assert.equal(noMarkupResponse.ok, false, "A customer without an admin-configured markup must not place an AlayhamCell order. Response: " + JSON.stringify(noMarkupBody) + "\nServer output: " + serverOutput);
    assert.match(noMarkupBody.error || "", /لم تحدد الإدارة نسبة ربح لهذا الحساب/);
    assert.equal((await testDb.collection("orders").doc(noMarkupRequestId).get()).exists, false);
    assert.equal((await testDb.collection("wallets").doc(poorCustomer.uid).get()).get("reservedBalances.TRY"), 0);
    // AlayhamCell playerId must be numeric; verify the local route accepts a numeric ID.
    await new Promise(resolve => setTimeout(resolve, 1000));
    const numericPlayerRequestId = randomUUID();
    const numericPlayerResponse = await postOrder(customer, {
      requestId: numericPlayerRequestId,
      serviceId: serviceIds.numericPlayer,
      quantity: 1,
      target: "",
      supplierParams: { playerId: "1720501" }
    });
    const numericPlayerBody = await numericPlayerResponse.json();
    assert.equal(numericPlayerResponse.status, 200, "Numeric playerId must be accepted: " + JSON.stringify(numericPlayerBody));
    const numericPlayerOrder = await testDb.collection("orders").doc(numericPlayerRequestId).get();
    assert.equal(numericPlayerOrder.get("supplierParams.playerId"), "1720501");
    assert.equal(numericPlayerOrder.get("target"), "playerId: 1720501");

    await new Promise(resolve => setTimeout(resolve, 1100));
    // Reuse the customer whose percentage is already configured in this test
    // profile, and reduce only its wallet balance to exercise insufficient funds.
    await testDb.collection("wallets").doc(customer.uid).update({
      balances: { TRY: 10, USD: 0, SYP: 0 },
      reservedBalances: { TRY: 0, USD: 0, SYP: 0 }
    });
    const underfundedRequestId = randomUUID();
    const underfunded = await postOrder(customer, {
      requestId: underfundedRequestId,
      serviceId: serviceIds.underfunded,
      quantity: 1,
      target: "EMULATOR-PLAYER-002"
    });
    const underfundedBody = await underfunded.json();
    assert.equal(underfunded.status, 400, "Insufficient funds must be a client validation error. Response: " + JSON.stringify(underfundedBody) + "\nServer output: " + serverOutput);
    assert.match(underfundedBody.error || "", /رصيدك بالعملة المطلوبة غير كافٍ/);
    assert.equal((await testDb.collection("orders").doc(underfundedRequestId).get()).exists, false);
    assert.equal((await testDb.collection("wallets").doc(customer.uid).get()).get("reservedBalances.TRY"), 0);

    // No ALAYHAMCELL_API_TOKEN is present in the child process. The route must
    // preserve the reservation as unknown without making any supplier request.
    assert.equal(process.env.ALAYHAMCELL_API_TOKEN, undefined);
  } finally {
    if (serverProcess && serverProcess.exitCode === null) serverProcess.kill("SIGTERM");
    if (testApp) await testApp.delete();
  }
});
