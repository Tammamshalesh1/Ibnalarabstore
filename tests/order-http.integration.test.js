"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { generateKeyPairSync, randomUUID, createHash } = require("node:crypto");
const admin = require("firebase-admin");
const { stableServiceId } = require("../approved-catalog");
const { SERVICE_ID: yaahlanServiceId, isYaahlanUserNotFoundMessage } = require("../yaahlan-direct-service.cjs");

assert.equal(isYaahlanUserNotFoundMessage("user ID not found"), true);
assert.equal(isYaahlanUserNotFoundMessage("recipient not found"), true);
assert.equal(isYaahlanUserNotFoundMessage("المستخدم غير موجود"), true);
assert.equal(isYaahlanUserNotFoundMessage("لا يوجد مستخدم"), true);
assert.equal(isYaahlanUserNotFoundMessage("invalid user ID"), false);
assert.equal(isYaahlanUserNotFoundMessage("المعرّف غير صحيح"), false);
const phoneAgentToken = "emulator-yaahlan-phone-agent-token-with-32-plus-characters";
const STORE_OWNER_ADMIN_UID = "MSch8kbQtcbJd8bZwZUyMqIahcs2";

const serviceIds = {
  main: stableServiceId("emulator-only-product"),
  eightPercent: stableServiceId("eight-percent-product"),
  precision: stableServiceId("precision-product"),
  underfunded: stableServiceId("underfunded-product"),
  numericPlayer: stableServiceId("numeric-player-id-product"),
  decimalAmount: stableServiceId("decimal-amount-product")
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

async function createAuthToken(fixedUid) {
  let endpoint = "accounts:signUp";
  let body = { returnSecureToken: true };
  if (fixedUid) {
    const auth = admin.auth(testApp);
    await auth.createUser({ uid: fixedUid, email: fixedUid + "@emulator.invalid", password: "EmulatorPass123!" });
    body = { token: await auth.createCustomToken(fixedUid), returnSecureToken: true };
    endpoint = "accounts:signInWithCustomToken";
  }
  const response = await fetch(
    "http://" + authHost + "/identitytoolkit.googleapis.com/v1/" + endpoint + "?key=emulator-test-key",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }
  );
  const payload = await response.json();
  assert.equal(response.ok, true, "Auth Emulator token exchange failed: " + JSON.stringify(payload));
  const uid = payload.localId || fixedUid;
  assert.ok(uid && payload.idToken, "Auth Emulator did not return a user and ID token.");
  return { uid, idToken: payload.idToken };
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
      YAAHLAN_PHONE_AGENT_TOKEN: phoneAgentToken,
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

    const customerAdminRead = await fetch(baseUrl + "/api/admin/ibnalarab-catalog/yaahlan", {
      headers: { Authorization: "Bearer " + customer.idToken }
    });
    assert.equal(customerAdminRead.status, 403, "Customers must not read private Yaahlan catalog settings.");

    const adminUser = await createAuthToken(STORE_OWNER_ADMIN_UID);
    await testDb.collection("users").doc(adminUser.uid).set({
      uid: adminUser.uid,
      email: adminUser.uid + "@emulator.invalid",
      displayName: "Emulator store owner",
      role: "admin",
      disabled: false
    });
    const otherAdmin = await createAuthToken();
    await testDb.collection("users").doc(otherAdmin.uid).set({
      uid: otherAdmin.uid,
      email: otherAdmin.uid + "@emulator.invalid",
      displayName: "Non-owner emulator administrator",
      role: "admin",
      disabled: false
    });
    const adminHeaders = { Authorization: "Bearer " + adminUser.idToken };
    const otherAdminRead = await fetch(baseUrl + "/api/admin/ibnalarab-catalog/yaahlan", {
      headers: { Authorization: "Bearer " + otherAdmin.idToken }
    });
    assert.equal(otherAdminRead.status, 403, "A non-owner account with admin role must not read Yaahlan settings.");
    const initialSettingsResponse = await fetch(baseUrl + "/api/admin/ibnalarab-catalog/yaahlan", {
      headers: adminHeaders
    });
    const initialSettings = await initialSettingsResponse.json();
    assert.equal(initialSettingsResponse.status, 200, "Store administrator must read Yaahlan settings.");
    assert.equal(initialSettings.ok, true);
    assert.equal(initialSettings.data.enabled, true);
    assert.equal(initialSettings.data.quantityTiers[0].unitPrice, "0.105");
    await new Promise(resolve => setTimeout(resolve, 1600));

    const catalogEventsResponse = await fetch(baseUrl + "/api/store/services/events");
    assert.equal(catalogEventsResponse.status, 200);
    assert.match(catalogEventsResponse.headers.get("content-type") || "", /text\/event-stream/);
    const catalogEventsReader = catalogEventsResponse.body.getReader();
    const connectedEvent = await catalogEventsReader.read();
    assert.match(new TextDecoder().decode(connectedEvent.value), /event: connected/);

    const saveSettingsResponse = await fetch(baseUrl + "/api/admin/ibnalarab-catalog/yaahlan", {
      method: "PUT",
      headers: { ...adminHeaders, "Content-Type": "application/json" },
      body: JSON.stringify(initialSettings.data)
    });
    const savedSettings = await saveSettingsResponse.json();
    assert.equal(saveSettingsResponse.status, 200, "Administrator settings save failed: " + JSON.stringify(savedSettings));
    assert.equal(savedSettings.ok, true);
    assert.equal(savedSettings.saved, true);
    assert.equal(savedSettings.firestoreAccess, false);
    assert.equal(savedSettings.data.quantityTiers[1].unitPrice, "0.100961538461538461");
    const catalogUpdatedEvent = await catalogEventsReader.read();
    assert.match(new TextDecoder().decode(catalogUpdatedEvent.value), /event: catalog-updated/);
    await catalogEventsReader.cancel();

    await new Promise(resolve => setTimeout(resolve, 1600));
    const persistedSettingsResponse = await fetch(baseUrl + "/api/admin/ibnalarab-catalog/yaahlan", {
      headers: adminHeaders
    });
    const persistedSettings = await persistedSettingsResponse.json();
    assert.equal(persistedSettingsResponse.status, 200);
    assert.equal(persistedSettings.data.quantityTiers[1].unitPrice, "0.100961538461538461",
      "Exact decimal tier prices must survive GitHub persistence and a fresh read.");
    const refreshedCatalogResponse = await fetch(baseUrl + "/api/store/services");
    const refreshedCatalog = await refreshedCatalogResponse.json();
    const publicYaahlan = refreshedCatalog.data.find(item => item.id === yaahlanServiceId);
    assert.ok(publicYaahlan, "Yaahlan service should remain present in the public catalog.");
    assert.equal(publicYaahlan.enabled, true);
    assert.equal(publicYaahlan.quantityTiers[1].unitPrice, "0.100961538461538461");

    await new Promise(resolve => setTimeout(resolve, 2600));
    const disableSettingsResponse = await fetch(baseUrl + "/api/admin/ibnalarab-catalog/yaahlan", {
      method: "PUT",
      headers: { ...adminHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ ...persistedSettings.data, enabled: false })
    });
    assert.equal(disableSettingsResponse.status, 200, "Administrator must be able to disable Yaahlan.");
    const disabledCatalogResponse = await fetch(baseUrl + "/api/store/services");
    const disabledCatalog = await disabledCatalogResponse.json();
    const disabledYaahlan = disabledCatalog.data.find(item => item.id === yaahlanServiceId);
    assert.equal(disabledYaahlan.enabled, false, "Disabled state must be published to the storefront.");

    const disabledCustomer = await createAuthToken();
    await seedCustomer(disabledCustomer, 500);
    const disabledRequestId = randomUUID();
    const disabledOrderResponse = await postOrder(disabledCustomer, {
      requestId: disabledRequestId,
      serviceId: yaahlanServiceId,
      quantity: 1000,
      target: "YA-USER-DISABLED"
    });
    assert.equal(disabledOrderResponse.status, 409, "A disabled Yaahlan service must reject new orders.");
    assert.equal((await testDb.collection("orders").doc(disabledRequestId).get()).exists, false,
      "A disabled Yaahlan service must not create or reserve an order.");

    await new Promise(resolve => setTimeout(resolve, 2600));
    const enableSettingsResponse = await fetch(baseUrl + "/api/admin/ibnalarab-catalog/yaahlan", {
      method: "PUT",
      headers: { ...adminHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ ...persistedSettings.data, enabled: true })
    });
    assert.equal(enableSettingsResponse.status, 200, "Administrator must be able to re-enable Yaahlan.");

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

    // Supplier "amount" denominations may be fractional. The public catalog
    // must expose the non-sensitive product type so the storefront can preview
    // the amount, and the server must calculate and reserve the exact same total.
    await new Promise(resolve => setTimeout(resolve, 1000));
    const amountCatalogResponse = await fetch(baseUrl + "/api/store/services");
    const amountCatalog = await amountCatalogResponse.json();
    const publicAmountService = amountCatalog.data.find(item => item.id === serviceIds.decimalAmount);
    assert.ok(publicAmountService, "decimal amount service must be present in the public catalog");
    assert.equal(publicAmountService.supplierProductType, "specificpackage");
    assert.deepEqual(publicAmountService.supplierQtyValues, [1.92, 2.88, 500]);
    const decimalAmountRequestId = randomUUID();
    const decimalAmountResponse = await postOrder(customer, {
      requestId: decimalAmountRequestId,
      serviceId: serviceIds.decimalAmount,
      quantity: 1.92,
      target: "SYRIATEL-TEST-001"
    });
    const decimalAmountBody = await decimalAmountResponse.json();
    assert.equal(decimalAmountResponse.status, 200,
      "A valid decimal amount denomination must be accepted: " + JSON.stringify(decimalAmountBody) + "\\n" + serverOutput);
    const decimalAmountOrder = await testDb.collection("orders").doc(decimalAmountRequestId).get();
    assert.equal(decimalAmountOrder.get("quantity"), 1.92);
    assert.equal(decimalAmountOrder.get("unitPriceExact"), "0.516204");
    assert.equal(decimalAmountOrder.get("serviceAmountExact"), "0.99111168");
    assert.equal(decimalAmountOrder.get("amountExact"), "0.99111168");
    assert.equal(decimalAmountOrder.get("amount"), 0.99111168);
    assert.equal((await walletRef.get()).get("reservedBalances.TRY"), 1520.99111168,
      "Wallet reservation must match the exact decimal-quantity preview.");

    // A 500-unit Syriatel denomination must show the payable total before
    // checkout and reserve that same value on the server.
    await new Promise(resolve => setTimeout(resolve, 1000));
    const fiveHundredRequestId = randomUUID();
    const fiveHundredResponse = await postOrder(customer, {
      requestId: fiveHundredRequestId,
      serviceId: serviceIds.decimalAmount,
      quantity: 500,
      target: "SYRIATEL-TEST-500"
    });
    const fiveHundredBody = await fiveHundredResponse.json();
    assert.equal(fiveHundredResponse.status, 200,
      "The 500-unit supplier denomination must be accepted: " + JSON.stringify(fiveHundredBody));
    const fiveHundredOrder = await testDb.collection("orders").doc(fiveHundredRequestId).get();
    assert.equal(fiveHundredOrder.get("unitPriceExact"), "0.516204");
    assert.equal(fiveHundredOrder.get("serviceAmountExact"), "258.102");
    assert.equal(fiveHundredOrder.get("amountExact"), "258.102");
    assert.equal((await walletRef.get()).get("reservedBalances.TRY"), 1779.09311168,
      "The 500-unit reservation must equal its exact pre-purchase total plus the earlier reservation.");

    await new Promise(resolve => setTimeout(resolve, 1000));
    const unsupportedAmountRequestId = randomUUID();
    const unsupportedAmount = await postOrder(customer, {
      requestId: unsupportedAmountRequestId,
      serviceId: serviceIds.decimalAmount,
      quantity: 1.93,
      target: "SYRIATEL-TEST-INVALID"
    });
    assert.equal(unsupportedAmount.status, 400,
      "Decimal amounts not listed by the supplier must still be rejected.");
    assert.equal((await testDb.collection("orders").doc(unsupportedAmountRequestId).get()).exists, false);

    await new Promise(resolve => setTimeout(resolve, 1000));
    const fractionalPackageRequestId = randomUUID();
    const fractionalPackage = await postOrder(customer, {
      requestId: fractionalPackageRequestId,
      serviceId: serviceIds.main,
      quantity: 1.92,
      target: "EMULATOR-PLAYER-FRACTIONAL"
    });
    assert.equal(fractionalPackage.status, 400,
      "Ordinary package products must remain integer-only.");
    assert.equal((await testDb.collection("orders").doc(fractionalPackageRequestId).get()).exists, false);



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


    // The local Yaahlan service uses its exact quantity-tier unit rate and ignores customer markups.
    const yaahlanCustomer = await createAuthToken();
    await seedCustomer(yaahlanCustomer, 1000);
    await testDb.collection("users").doc(yaahlanCustomer.uid).update({
      customMarkupPercent: 90,
      customPrices: { [yaahlanServiceId]: 1 }
    });
    const yaahlanCatalog = await (await fetch(baseUrl + "/api/store/services")).json();
    const publicYaahlanService = yaahlanCatalog.data.find(item => item.id === yaahlanServiceId);
    assert.ok(publicYaahlanService, "the direct Yaahlan service must appear in its own storefront category");
    assert.equal(publicYaahlanService.name, "ياأهلان");
    assert.equal(publicYaahlanService.storeCategory, "ياأهلان");
    assert.equal(publicYaahlanService.provider, "yaahlan_phone");
    assert.equal(publicYaahlanService.price, 0.105);
    assert.equal(publicYaahlanService.packageQuantity, 1);
    assert.equal(publicYaahlanService.minQuantity, 1000);
    assert.equal(publicYaahlanService.maxQuantity, 10000000);
    assert.equal("internalName" in publicYaahlanService, false);
    assert.equal("supplierProductId" in publicYaahlanService, false);

    const yaahlanRequestId = randomUUID();
    const yaahlanResponse = await postOrder(yaahlanCustomer, {
      requestId: yaahlanRequestId,
      serviceId: yaahlanServiceId,
      quantity: 1001,
      target: "YA-USER-001"
    });
    const yaahlanBody = await yaahlanResponse.json();
    assert.equal(yaahlanResponse.status, 200, "Direct Yaahlan order failed: " + JSON.stringify(yaahlanBody) + "\\n" + serverOutput);
    assert.equal(yaahlanBody.executionChannel, "yaahlan_phone");
    assert.equal(yaahlanBody.phoneExecutionStatus, "queued");
    const yaahlanOrderRef = testDb.collection("orders").doc(yaahlanRequestId);
    const yaahlanQueueRef = testDb.collection("phoneTopupQueue").doc(yaahlanRequestId);
    const yaahlanWalletRef = testDb.collection("wallets").doc(yaahlanCustomer.uid);
    const [yaahlanOrder, yaahlanQueue, yaahlanWallet] = await Promise.all([
      yaahlanOrderRef.get(), yaahlanQueueRef.get(), yaahlanWalletRef.get()
    ]);
    assert.equal(yaahlanOrder.get("status"), "processing");
    assert.equal(yaahlanOrder.get("fulfillment"), "manual");
    assert.equal(yaahlanOrder.get("executionChannel"), "yaahlan_phone");
    assert.equal(yaahlanOrder.get("phoneExecutionStatus"), "queued");
    assert.equal(yaahlanOrder.get("quantity"), 1001);
    assert.equal(yaahlanOrder.get("target"), "YA-USER-001");
    assert.equal(yaahlanOrder.get("unitPriceExact"), "0.105");
    assert.equal(yaahlanOrder.get("serviceAmountExact"), "105.105");
    assert.equal(yaahlanOrder.get("amountExact"), "105.105");
    assert.equal(yaahlanOrder.get("amount"), 105.105);
    assert.equal(yaahlanOrder.get("supplierProductId"), undefined);
    assert.equal(yaahlanQueue.get("status"), "queued");
    assert.equal(yaahlanQueue.get("targetUserId"), "YA-USER-001");
    assert.equal(yaahlanQueue.get("diamonds"), 1001);
    assert.equal(yaahlanWallet.get("balances.TRY"), 1000, "Creating the order must reserve but not debit the actual wallet balance.");
    assert.equal(yaahlanWallet.get("reservedBalances.TRY"), 105.105);

    await new Promise(resolve => setTimeout(resolve, 1000));
    const yaahlanDuplicate = await postOrder(yaahlanCustomer, {
      requestId: yaahlanRequestId,
      serviceId: yaahlanServiceId,
      quantity: 1001,
      target: "YA-USER-001"
    });
    const yaahlanDuplicateBody = await yaahlanDuplicate.json();
    assert.equal(yaahlanDuplicate.status, 200);
    assert.equal(yaahlanDuplicateBody.duplicate, true);
    assert.equal((await yaahlanWalletRef.get()).get("reservedBalances.TRY"), 105.105);

    const unauthorizedAgent = await fetch(baseUrl + "/api/phone-agent/next");
    assert.equal(unauthorizedAgent.status, 401, "Phone agent queue must require its dedicated secret.");
    const agentHeaders = { Authorization: "Bearer " + phoneAgentToken, "Content-Type": "application/json" };
    const agentQueueResponse = await fetch(baseUrl + "/api/phone-agent/next", { headers: agentHeaders });
    const agentQueueBody = await agentQueueResponse.json();
    assert.equal(agentQueueResponse.status, 200);
    assert.ok(agentQueueBody.items.some(item => item.orderId === yaahlanRequestId));

    const claimResponse = await fetch(baseUrl + "/api/phone-agent/orders/" + yaahlanRequestId + "/claim", {
      method: "POST", headers: agentHeaders, body: JSON.stringify({})
    });
    const claimBody = await claimResponse.json();
    assert.equal(claimResponse.status, 200, "Phone agent claim failed: " + JSON.stringify(claimBody));
    assert.ok(claimBody.claimToken);
    const startResponse = await fetch(baseUrl + "/api/phone-agent/orders/" + yaahlanRequestId + "/start", {
      method: "POST", headers: agentHeaders, body: JSON.stringify({ claimToken: claimBody.claimToken })
    });
    assert.equal(startResponse.status, 200);
    const missingProofResponse = await fetch(baseUrl + "/api/phone-agent/orders/" + yaahlanRequestId + "/result", {
      method: "POST", headers: agentHeaders,
      body: JSON.stringify({ claimToken: claimBody.claimToken, outcome: "completed", detail: "emulator confirmed transfer" })
    });
    assert.equal(missingProofResponse.status, 400, "A completed phone order must include a real PNG proof image.");
    const proofPng = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(128, 1)]).toString("base64");
    const proofPayload = { contentType: "image/png", imageBase64: proofPng, targetUserId: "YA-USER-001", diamonds: 1001 };
    const resultResponse = await fetch(baseUrl + "/api/phone-agent/orders/" + yaahlanRequestId + "/result", {
      method: "POST",
      headers: agentHeaders,
      body: JSON.stringify({ claimToken: claimBody.claimToken, outcome: "completed", detail: "emulator confirmed transfer", proof: proofPayload })
    });
    const resultBody = await resultResponse.json();
    assert.equal(resultResponse.status, 200, "Phone agent settlement failed: " + JSON.stringify(resultBody));
    assert.equal(resultBody.status, "completed");
    const completedPushId = createHash("sha256").update("yaahlan-phone-order:" + yaahlanRequestId + ":completed").digest("hex");
    const completedPushRef = testDb.collection("yaahlanPushOutbox").doc(completedPushId);
    const completedPush = await completedPushRef.get();
    assert.equal(completedPush.exists, true, "Successful phone settlement must enqueue its push in the same Firestore transaction.");
    assert.equal(completedPush.get("status"), "pending");
    assert.equal(completedPush.get("uid"), yaahlanCustomer.uid);
    assert.equal(completedPush.get("orderId"), yaahlanRequestId);
    assert.equal(completedPush.get("title"), "ابن العرب ستور");
    assert.equal(completedPush.get("body"), "تم الشحن بنجاح");
    const [completedOrder, completedQueue, completedWallet] = await Promise.all([
      yaahlanOrderRef.get(), yaahlanQueueRef.get(), yaahlanWalletRef.get()
    ]);
    assert.equal(completedOrder.get("status"), "completed");
    assert.equal(completedOrder.get("reservationStatus"), "captured");
    assert.equal(completedOrder.get("phoneExecutionStatus"), "completed");
    assert.equal(completedOrder.get("phoneCustomerReply"), "تم الشحن بنجاح");
    assert.equal(completedOrder.get("phoneProofAvailable"), true);
    const savedPhoneProof = await testDb.collection("phoneTopupProofs").doc(yaahlanRequestId).get();
    assert.equal(savedPhoneProof.exists, true);
    assert.equal(savedPhoneProof.get("targetUserId"), "YA-USER-001");
    assert.equal(savedPhoneProof.get("diamonds"), 1001);
    assert.equal(savedPhoneProof.get("imageBase64"), proofPng);
    await new Promise(resolve => setTimeout(resolve, 1000));
    const customerProofResponse = await fetch(baseUrl + "/api/store/orders/" + yaahlanRequestId + "/phone-proof", {
      headers: { Authorization: "Bearer " + yaahlanCustomer.idToken }
    });
    const customerProofBody = await customerProofResponse.json();
    assert.equal(customerProofResponse.status, 200);
    assert.equal(customerProofBody.ok, true);
    assert.equal(customerProofBody.imageDataUrl, "data:image/png;base64," + proofPng);
    const otherCustomer = await createAuthToken();
    await seedCustomer(otherCustomer, 0);
    const forbiddenProofResponse = await fetch(baseUrl + "/api/store/orders/" + yaahlanRequestId + "/phone-proof", {
      headers: { Authorization: "Bearer " + otherCustomer.idToken }
    });
    assert.equal(forbiddenProofResponse.status, 404, "Only the order owner may retrieve its screenshot.");
    assert.equal(completedQueue.get("status"), "completed");
    assert.equal(completedWallet.get("balances.TRY"), 894.895);
    assert.equal(completedWallet.get("reservedBalances.TRY"), 0);
    const ledgerId = "yaahlan-phone-capture-" + createHash("sha256").update(yaahlanRequestId).digest("hex");
    const yaahlanLedger = await testDb.collection("walletTransactions").doc(ledgerId).get();
    assert.equal(yaahlanLedger.get("amountExact"), "-105.105");
    assert.equal(yaahlanLedger.get("createdBy"), "yaahlan-phone-agent");

    const duplicateResultResponse = await fetch(baseUrl + "/api/phone-agent/orders/" + yaahlanRequestId + "/result", {
      method: "POST",
      headers: agentHeaders,
      body: JSON.stringify({ claimToken: claimBody.claimToken, outcome: "completed", detail: "duplicate completion callback", proof: proofPayload })
    });
    const duplicateResultBody = await duplicateResultResponse.json();
    assert.equal(duplicateResultResponse.status, 200);
    assert.equal(duplicateResultBody.duplicate, true);
    assert.equal((await testDb.collection("yaahlanPushOutbox").where("orderId", "==", yaahlanRequestId).get()).size, 1,
      "A duplicate completion callback must not enqueue a second push event.");
    assert.equal((await yaahlanWalletRef.get()).get("balances.TRY"), 894.895, "A repeated phone result must never debit the wallet twice.");

    const maxCustomer = await createAuthToken();
    await seedCustomer(maxCustomer, 200000000);
    const maxRequestId = randomUUID();
    const maxResponse = await postOrder(maxCustomer, {
      requestId: maxRequestId,
      serviceId: yaahlanServiceId,
      quantity: 10000000,
      target: "MAX-USER-001"
    });
    const maxBody = await maxResponse.json();
    assert.equal(maxResponse.status, 200, "The requested 10,000,000-diamond maximum must be accepted: " + JSON.stringify(maxBody));
    const maxOrder = await testDb.collection("orders").doc(maxRequestId).get();
    assert.equal(maxOrder.get("serviceAmountExact"), "972222.22222222222");
    assert.equal(maxOrder.get("amountExact"), "972222.22222222222");
    assert.equal(maxOrder.get("unitPriceExact"), "0.097222222222222222");
    const maxQueueRef = testDb.collection("phoneTopupQueue").doc(maxRequestId);
    assert.equal((await maxQueueRef.get()).get("diamonds"), 10000000);
    assert.ok((await testDb.collection("wallets").doc(maxCustomer.uid).get()).get("reservedBalances.TRY") >= Number("972222.22222222222"));
    await maxQueueRef.update({
      status: "claimed",
      attempts: 1,
      leaseUntil: admin.firestore.Timestamp.fromMillis(Date.now() - 1000)
    });
    const recoveredQueueResponse = await fetch(baseUrl + "/api/phone-agent/next", { headers: agentHeaders });
    const recoveredQueue = await recoveredQueueResponse.json();
    assert.ok(recoveredQueue.items.some(item => item.orderId === maxRequestId), "Expired, unstarted phone claims must return to the queue.");
    const recoveredClaimResponse = await fetch(baseUrl + "/api/phone-agent/orders/" + maxRequestId + "/claim", {
      method: "POST", headers: agentHeaders, body: JSON.stringify({})
    });
    const recoveredClaim = await recoveredClaimResponse.json();
    assert.equal(recoveredClaimResponse.status, 200);
    assert.equal(recoveredClaim.attempts, 2);

    const invalidCustomer = await createAuthToken();
    await seedCustomer(invalidCustomer, 1000);
    const invalidRequestId = randomUUID();
    const invalidQuantityResponse = await postOrder(invalidCustomer, {
      requestId: invalidRequestId,
      serviceId: yaahlanServiceId,
      quantity: 999,
      target: "YA-USER-INVALID"
    });
    assert.equal(invalidQuantityResponse.status, 400);
    assert.equal((await testDb.collection("orders").doc(invalidRequestId).get()).exists, false);

    const uncertainCustomer = await createAuthToken();
    await seedCustomer(uncertainCustomer, 500);
    const uncertainRequestId = randomUUID();
    const uncertainResponse = await postOrder(uncertainCustomer, {
      requestId: uncertainRequestId,
      serviceId: yaahlanServiceId,
      quantity: 1000,
      target: "YA-USER-UNCERTAIN"
    });
    assert.equal(uncertainResponse.status, 200);
    const uncertainClaimResponse = await fetch(baseUrl + "/api/phone-agent/orders/" + uncertainRequestId + "/claim", {
      method: "POST", headers: agentHeaders, body: JSON.stringify({})
    });
    const uncertainClaim = await uncertainClaimResponse.json();
    assert.equal(uncertainClaimResponse.status, 200);
    const uncertainStartResponse = await fetch(baseUrl + "/api/phone-agent/orders/" + uncertainRequestId + "/start", {
      method: "POST", headers: agentHeaders, body: JSON.stringify({ claimToken: uncertainClaim.claimToken })
    });
    assert.equal(uncertainStartResponse.status, 200);
    const uncertainResultResponse = await fetch(baseUrl + "/api/phone-agent/orders/" + uncertainRequestId + "/result", {
      method: "POST",
      headers: agentHeaders,
      body: JSON.stringify({ claimToken: uncertainClaim.claimToken, outcome: "uncertain", detail: "phone result not confirmed" })
    });
    assert.equal(uncertainResultResponse.status, 200);
    const [uncertainOrder, uncertainQueue, uncertainWallet] = await Promise.all([
      testDb.collection("orders").doc(uncertainRequestId).get(),
      testDb.collection("phoneTopupQueue").doc(uncertainRequestId).get(),
      testDb.collection("wallets").doc(uncertainCustomer.uid).get()
    ]);
    assert.equal(uncertainOrder.get("status"), "processing");
    assert.equal(uncertainOrder.get("reservationStatus"), "held");
    assert.equal(uncertainOrder.get("phoneExecutionStatus"), "uncertain");
    assert.equal(uncertainQueue.get("status"), "uncertain");
    assert.equal((await testDb.collection("yaahlanPushOutbox").where("orderId", "==", uncertainRequestId).get()).size, 0,
      "An uncertain phone result must not send a success or rejection push.");
    assert.equal(uncertainWallet.get("balances.TRY"), 500);
    assert.equal(uncertainWallet.get("reservedBalances.TRY"), 105);

    const rejectedCustomer = await createAuthToken();
    await seedCustomer(rejectedCustomer, 500);
    const rejectedRequestId = randomUUID();
    const rejectedCreate = await postOrder(rejectedCustomer, {
      requestId: rejectedRequestId,
      serviceId: yaahlanServiceId,
      quantity: 1000,
      target: "YA-USER-WRONG-ID"
    });
    assert.equal(rejectedCreate.status, 200);
    const rejectedClaimResponse = await fetch(baseUrl + "/api/phone-agent/orders/" + rejectedRequestId + "/claim", {
      method: "POST", headers: agentHeaders, body: JSON.stringify({})
    });
    const rejectedClaim = await rejectedClaimResponse.json();
    assert.equal(rejectedClaimResponse.status, 200);
    const rejectedStartResponse = await fetch(baseUrl + "/api/phone-agent/orders/" + rejectedRequestId + "/start", {
      method: "POST", headers: agentHeaders, body: JSON.stringify({ claimToken: rejectedClaim.claimToken })
    });
    assert.equal(rejectedStartResponse.status, 200);
    const rejectedResultResponse = await fetch(baseUrl + "/api/phone-agent/orders/" + rejectedRequestId + "/result", {
      method: "POST", headers: agentHeaders,
      body: JSON.stringify({ claimToken: rejectedClaim.claimToken, outcome: "rejected", detail: "user not found: recipient ID does not exist" })
    });
    assert.equal(rejectedResultResponse.status, 200);
    const [rejectedOrder, rejectedQueue, rejectedWallet] = await Promise.all([
      testDb.collection("orders").doc(rejectedRequestId).get(),
      testDb.collection("phoneTopupQueue").doc(rejectedRequestId).get(),
      testDb.collection("wallets").doc(rejectedCustomer.uid).get()
    ]);
    assert.equal(rejectedOrder.get("status"), "rejected");
    assert.equal(rejectedOrder.get("reservationStatus"), "released");
    assert.equal(rejectedOrder.get("phoneCustomerReply"), "تعذر الشحن، تحقق من الآيدي الصحيح.");
    assert.equal(rejectedOrder.get("phoneProofAvailable"), false);
    const rejectedPushId = createHash("sha256").update("yaahlan-phone-order:" + rejectedRequestId + ":rejected").digest("hex");
    const rejectedPush = await testDb.collection("yaahlanPushOutbox").doc(rejectedPushId).get();
    assert.equal(rejectedPush.exists, true, "Explicit invalid-ID rejection must enqueue its customer push atomically.");
    assert.equal(rejectedPush.get("status"), "pending");
    assert.equal(rejectedPush.get("uid"), rejectedCustomer.uid);
    assert.equal(rejectedPush.get("body"), "تعذر الشحن، تحقق من الآيدي الصحيح.");
    assert.equal(rejectedQueue.get("status"), "rejected");
    assert.equal(rejectedWallet.get("balances.TRY"), 500, "Wrong-ID rejection must not debit the customer.");
    assert.equal(rejectedWallet.get("reservedBalances.TRY"), 0, "Wrong-ID rejection must release the reservation.");
    assert.equal((await testDb.collection("phoneTopupProofs").doc(rejectedRequestId).get()).exists, false);

    // No ALAYHAMCELL_API_TOKEN is present in the child process. The route must
    // preserve the reservation as unknown without making any supplier request.
    assert.equal(process.env.ALAYHAMCELL_API_TOKEN, undefined);
  } finally {
    if (serverProcess && serverProcess.exitCode === null) serverProcess.kill("SIGTERM");
    if (testApp) await testApp.delete();
  }
});
