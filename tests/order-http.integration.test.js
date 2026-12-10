"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { generateKeyPairSync, randomUUID } = require("node:crypto");
const admin = require("firebase-admin");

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

function makeService(overrides = {}) {
  return {
    name: "Integration test service",
    provider: "alayhamcell",
    enabled: true,
    supplierAvailable: true,
    supplierUnavailable: false,
    supplierOrderable: true,
    supplierProductId: "emulator-only-product",
    supplierProductType: "package",
    supplierParams: [],
    supplierQtyValues: [1, 2],
    packageQuantity: 1,
    price: 600,
    supplierPrice: "400",
    currency: "TRY",
    minimumOrderAmount: 500,
    serviceFee: 0,
    ...overrides
  };
}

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
      GITHUB_CATALOG_TOKEN: "",
      APPROVED_CATALOG_MODE_ENABLED: "false"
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
    await testDb.collection("services").doc("http-test-service").set(makeService());

    const unauthenticated = await fetch(baseUrl + "/api/store/orders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({})
    });
    assert.equal(unauthenticated.status, 401, "Unauthenticated purchase must be rejected.");

    await testDb.collection("users").doc(customer.uid).update({ approvalStatus: "pending" });
    const pendingAttempt = await postOrder(customer, {
      requestId: randomUUID(), serviceId: "http-test-service", quantity: 1, target: "PENDING-PLAYER"
    });
    assert.equal(pendingAttempt.status, 403, "A pending account must not place an order.");
    await testDb.collection("users").doc(customer.uid).update({ approvalStatus: "approved" });
    await new Promise(resolve => setTimeout(resolve, 1000));

    const requestId = randomUUID();
    const first = await postOrder(customer, {
      requestId,
      serviceId: "http-test-service",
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
    assert.equal(orderSnap.get("amount"), 600);
    assert.equal(orderSnap.get("supplierStatus"), "unknown");
    assert.equal(walletSnap.get("balances.TRY"), 5000, "Reservation must not debit the actual balance.");
    assert.equal(walletSnap.get("reservedBalances.TRY"), 600);
    assert.equal(counterSnap.get("value"), 500);
    assert.equal(metadataSnap.get("lastDocumentId"), requestId);
    assert.equal((await testDb.collection("supplierOrderLocks").get()).size, 0, "New requests must not create a per-service unresolved-order lock.");

    // The endpoint has a per-user 900 ms throttle; wait so this specifically
    // exercises the transaction's duplicate-request branch.
    await new Promise(resolve => setTimeout(resolve, 1000));
    const duplicate = await postOrder(customer, {
      requestId,
      serviceId: "http-test-service",
      quantity: 1,
      target: "EMULATOR-PLAYER-001"
    });
    const duplicateBody = await duplicate.json();
    assert.equal(duplicate.status, 200, "Duplicate request failed: " + JSON.stringify(duplicateBody));
    assert.equal(duplicateBody.duplicate, true);
    assert.equal((await walletRef.get()).get("reservedBalances.TRY"), 600, "Duplicate request must not reserve funds twice.");
    assert.equal((await testDb.collection("orders").get()).size, 1, "Duplicate request must not create a second order.");

    // A distinct request for the same service is accepted while the first order
    // remains unresolved; the old service-level lock must not block it.
    await new Promise(resolve => setTimeout(resolve, 1000));
    const nextRequestId = randomUUID();
    const nextRequest = await postOrder(customer, {
      requestId: nextRequestId,
      serviceId: "http-test-service",
      quantity: 2,
      target: "EMULATOR-PLAYER-002"
    });
    const nextRequestBody = await nextRequest.json();
    assert.equal(nextRequest.status, 200, "A different request must not be blocked by the unresolved previous order: " + JSON.stringify(nextRequestBody));
    assert.equal(nextRequestBody.ok, true);
    assert.equal((await walletRef.get()).get("reservedBalances.TRY"), 1800);
    assert.equal((await testDb.collection("orders").get()).size, 2);

    const poorCustomer = await createAuthToken();
    await seedCustomer(poorCustomer, 10);
    await testDb.collection("services").doc("underfunded-service").set(makeService());
    const poorRequestId = randomUUID();
    const underfunded = await postOrder(poorCustomer, {
      requestId: poorRequestId,
      serviceId: "underfunded-service",
      quantity: 1,
      target: "EMULATOR-PLAYER-002"
    });
    const underfundedBody = await underfunded.json();
    assert.equal(underfunded.status, 400, "Insufficient funds must be a client validation error.");
    assert.match(underfundedBody.error || "", /رصيدك بالعملة المطلوبة غير كافٍ/);
    assert.equal((await testDb.collection("orders").doc(poorRequestId).get()).exists, false);
    assert.equal((await testDb.collection("wallets").doc(poorCustomer.uid).get()).get("reservedBalances.TRY"), 0);

    // New-account approval is performed only by a verified administrator.
    const adminUser = await createAuthToken();
    await testDb.collection("users").doc(adminUser.uid).set({
      uid: adminUser.uid, email: "admin@emulator.invalid", role: "admin"
    });
    const pendingUser = await createAuthToken();
    await testDb.collection("users").doc(pendingUser.uid).set({
      uid: pendingUser.uid, email: "pending@emulator.invalid", role: "customer", approvalStatus: "pending"
    });

    // A missing profile must be recovered as pending, never auto-approved by
    // an Auth creation-time cutoff or allocated an account number.
    const legacyMissingProfile = await createAuthToken();
    const legacyRecovery = await fetch(baseUrl + "/api/auth/legacy-profile-bootstrap", {
      method: "POST",
      headers: { Authorization: "Bearer " + legacyMissingProfile.idToken }
    });
    const legacyRecoveryBody = await legacyRecovery.json();
    assert.equal(legacyRecovery.status, 200, "Legacy profile recovery should create a pending profile. Response: " + JSON.stringify(legacyRecoveryBody));
    assert.equal(legacyRecoveryBody.approvalStatus, "pending");
    const recoveredProfile = await testDb.collection("users").doc(legacyMissingProfile.uid).get();
    assert.equal(recoveredProfile.get("approvalStatus"), "pending");
    assert.equal(recoveredProfile.get("accountNumber"), undefined);
    assert.equal((await testDb.collection("wallets").doc(legacyMissingProfile.uid).get()).exists, false);
    const pendingList = await fetch(baseUrl + "/api/admin/users/pending", {
      headers: { Authorization: "Bearer " + adminUser.idToken }
    });
    const pendingListBody = await pendingList.json();
    assert.equal(pendingList.status, 200, "Administrator must be able to list pending accounts.");
    assert.ok(pendingListBody.users.some(item => item.uid === pendingUser.uid));
    await new Promise(resolve => setTimeout(resolve, 1600));
    const approval = await fetch(baseUrl + "/api/admin/users/approval", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + adminUser.idToken },
      body: JSON.stringify({ uid: pendingUser.uid, decision: "approve" })
    });
    const approvalBody = await approval.json();
    assert.equal(approval.status, 200, "Administrator approval failed: " + JSON.stringify(approvalBody));
    const [approvedProfile, approvedWallet] = await Promise.all([
      testDb.collection("users").doc(pendingUser.uid).get(),
      testDb.collection("wallets").doc(pendingUser.uid).get()
    ]);
    assert.equal(approvedProfile.get("approvalStatus"), "approved");
    assert.equal(approvedProfile.get("accountNumber"), 100);
    assert.equal(approvedWallet.exists, true);
    assert.equal(approvedWallet.get("balances.TRY"), 0);

    // No ALAYHAMCELL_API_TOKEN is present in the child process. The route must
    // preserve the reservation as unknown without making any supplier request.
    assert.equal(process.env.ALAYHAMCELL_API_TOKEN, undefined);
  } finally {
    if (serverProcess && serverProcess.exitCode === null) serverProcess.kill("SIGTERM");
    if (testApp) await testApp.delete();
  }
});
