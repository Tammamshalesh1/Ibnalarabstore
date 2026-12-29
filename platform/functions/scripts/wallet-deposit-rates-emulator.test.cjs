process.env.FIREBASE_AUTH_EMULATOR_HOST = "127.0.0.1:9113";
process.env.FIRESTORE_EMULATOR_HOST = "127.0.0.1:8113";
const assert = require("node:assert/strict");
const { initializeApp, deleteApp } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore } = require("firebase-admin/firestore");

const PROJECT_ID = "demo-wallet-rates";
const REGION = "europe-west3";
const app = initializeApp({ projectId: PROJECT_ID }, "wallet-deposit-rate-tests");
const auth = getAuth(app);
const db = getFirestore(app);
const prefix = "wallet-rate-test-" + Date.now();
const STORE_OWNER_ADMIN_UID = "MSch8kbQtcbJd8bZwZUyMqIahcs2";
const uids = [];
const requestIds = [];

async function createUser(role = "customer", fixedUid) {
  const uid = fixedUid || prefix + "-" + uids.length;
  const email = uid + "@example.test";
  await auth.createUser({ uid, email, password: "TestPassword123!" });
  uids.push(uid);
  await db.collection("users").doc(uid).set({ uid, email, role, displayName: uid });
  return { uid, email };
}
async function signIn(email) {
  const response = await fetch("http://127.0.0.1:9113/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-api-key", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "TestPassword123!", returnSecureToken: true })
  });
  const data = await response.json();
  assert.equal(response.ok, true, "Auth emulator sign-in failed: " + JSON.stringify(data));
  return data.idToken;
}
async function callFunction(name, token, data) {
  const response = await fetch("http://127.0.0.1:5013/" + PROJECT_ID + "/" + REGION + "/" + name, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + token },
    body: JSON.stringify({ data })
  });
  return { status: response.status, body: await response.json() };
}
async function addDeposit(uid, amount, currency, status = "pending") {
  const requestId = prefix + "-deposit-" + requestIds.length;
  requestIds.push(requestId);
  await db.collection("depositRequests").doc(requestId).set({ userId: uid, amount, currency, status });
  await db.collection("depositLocks").doc(uid).set({ requestId, createdAt: new Date() });
  return requestId;
}
async function run() {
  const admin = await createUser("admin", STORE_OWNER_ADMIN_UID);
  const otherAdmin = await createUser("admin");
  const usdUser = await createUser();
  const sypUser = await createUser();
  const tryUser = await createUser();
  const postpaidUser = await createUser();
  const rejectedUser = await createUser();
  const customer = await createUser();
  const adminToken = await signIn(admin.email);
  const otherAdminToken = await signIn(otherAdmin.email);
  const customerToken = await signIn(customer.email);

  await db.collection("settings").doc("walletDepositRates").set({
    usdFrom: 164, usdToTry: 8190, sypFrom: 30000, sypToTry: 9080, targetCurrency: "TRY"
  });
  const rulesUrl = "http://127.0.0.1:8113/v1/projects/" + PROJECT_ID + "/databases/(default)/documents/settings/walletDepositRates";
  const publicRead = await fetch(rulesUrl);
  assert.equal(publicRead.status, 200, "storefront must be able to read wallet deposit rates");
  const customerWrite = await fetch(rulesUrl, {
    method: "PATCH",
    headers: { "content-type": "application/json", authorization: "Bearer " + customerToken },
    body: JSON.stringify({ fields: { usdFrom: { integerValue: "164" } } })
  });
  assert.equal(customerWrite.status, 403, "customer must not edit wallet deposit rates");
  const otherAdminWrite = await fetch(rulesUrl, {
    method: "PATCH",
    headers: { "content-type": "application/json", authorization: "Bearer " + otherAdminToken },
    body: JSON.stringify({ fields: { usdFrom: { integerValue: "166" } } })
  });
  assert.equal(otherAdminWrite.status, 403, "a non-owner account with admin role must not edit wallet deposit rates");
  const adminWrite = await fetch(rulesUrl, {
    method: "PATCH",
    headers: { "content-type": "application/json", authorization: "Bearer " + adminToken },
    body: JSON.stringify({ fields: {
      usdFrom: { integerValue: "165" }, usdToTry: { integerValue: "8250" },
      sypFrom: { integerValue: "30000" }, sypToTry: { integerValue: "9080" },
      targetCurrency: { stringValue: "TRY" },
      updatedAt: { timestampValue: new Date().toISOString() },
      updatedBy: { stringValue: admin.uid }
    } })
  });
  assert.equal(adminWrite.status, 200, "admin must be able to save wallet deposit rates");
  const savedRates = await (await fetch(rulesUrl)).json();
  assert.equal(savedRates.fields.usdFrom.integerValue, "165", "saved USD source amount must persist");
  assert.equal(savedRates.fields.usdToTry.integerValue, "8250", "saved TRY amount must persist");
  assert.equal(savedRates.fields.updatedBy.stringValue, admin.uid, "save audit user must persist");
  console.log("PASS: Firestore rules allow public read, deny customer and non-owner admin writes, and owner save persists rates plus audit fields.");
  await db.collection("settings").doc("walletDepositRates").set({ usdFrom: 164, usdToTry: 8190, sypFrom: 30000, sypToTry: 9080, targetCurrency: "TRY" });
  await db.collection("wallets").doc(postpaidUser.uid).set({
    walletType: "postpaid", balances: { TRY: 50, USD: 0, SYP: 0 }, debts: { TRY: 1000, USD: 0, SYP: 0 }
  });

  let requestId = await addDeposit(usdUser.uid, 164, "USD");
  let result = await callFunction("adminReviewDeposit", adminToken, { requestId, decision: "approved" });
  assert.equal(result.status, 200, "USD approval failed: " + JSON.stringify(result.body));
  let wallet = (await db.collection("wallets").doc(usdUser.uid).get()).data();
  assert.equal(wallet.balances.TRY, 8190, "164 USD must credit 8190 TRY");
  assert.equal((await db.collection("depositRequests").doc(requestId).get()).data().status, "approved");
  assert.equal((await db.collection("depositLocks").doc(usdUser.uid).get()).exists, false, "USD lock should be removed");
  let ledger = await db.collection("walletTransactions").where("relatedRequestId", "==", requestId).get();
  assert.equal(ledger.size, 1, "USD ledger must contain exactly one transaction");
  assert.equal(ledger.docs[0].data().amount, 8190);
  assert.equal(ledger.docs[0].data().sourceCurrency, "USD");
  assert.equal((await db.collection("users").doc(usdUser.uid).collection("notifications").get()).size, 1);

  requestId = await addDeposit(sypUser.uid, 30000, "SYP");
  result = await callFunction("adminReviewDeposit", adminToken, { requestId, decision: "approved" });
  assert.equal(result.status, 200, "SYP approval failed: " + JSON.stringify(result.body));
  wallet = (await db.collection("wallets").doc(sypUser.uid).get()).data();
  assert.equal(wallet.balances.TRY, 9080, "30000 SYP must credit 9080 TRY");

  requestId = await addDeposit(tryUser.uid, 100, "TRY");
  result = await callFunction("adminReviewDeposit", adminToken, { requestId, decision: "approved" });
  assert.equal(result.status, 200, "TRY approval failed: " + JSON.stringify(result.body));
  wallet = (await db.collection("wallets").doc(tryUser.uid).get()).data();
  assert.equal(wallet.balances.TRY, 100, "TRY deposit must remain 1:1");

  requestId = await addDeposit(postpaidUser.uid, 164, "USD");
  result = await callFunction("adminReviewDeposit", adminToken, { requestId, decision: "approved" });
  assert.equal(result.status, 200, "Postpaid approval failed: " + JSON.stringify(result.body));
  wallet = (await db.collection("wallets").doc(postpaidUser.uid).get()).data();
  assert.equal(wallet.debts.TRY, 0, "Postpaid TRY debt should be paid first");
  assert.equal(wallet.balances.TRY, 7240, "Remaining 7190 TRY should be added to existing 50 TRY");
  const postpaidLedger = await db.collection("walletTransactions").where("relatedRequestId", "==", requestId).get();
  assert.equal(postpaidLedger.size, 2, "Postpaid conversion must record debt payment and remaining deposit separately");
  assert.equal(postpaidLedger.docs.find(d => d.data().type === "payment").data().amount, -1000);
  assert.equal(postpaidLedger.docs.find(d => d.data().type === "deposit").data().amount, 7190);

  requestId = await addDeposit(rejectedUser.uid, 164, "USD");
  result = await callFunction("adminReviewDeposit", adminToken, { requestId, decision: "rejected" });
  assert.equal(result.status, 200, "Deposit rejection failed: " + JSON.stringify(result.body));
  assert.equal((await db.collection("wallets").doc(rejectedUser.uid).get()).exists, false, "Rejected deposit must not create wallet balance");
  assert.equal((await db.collection("depositLocks").doc(rejectedUser.uid).get()).exists, false, "Rejected deposit lock should be removed");

  result = await callFunction("adminReviewDeposit", customerToken, { requestId, decision: "approved" });
  assert.notEqual(result.status, 200, "Non-admin must not review deposits");
  result = await callFunction("adminReviewDeposit", otherAdminToken, { requestId, decision: "approved" });
  assert.notEqual(result.status, 200, "A non-owner account with admin role must not review deposits");
  result = await callFunction("adminReviewDeposit", adminToken, { requestId, decision: "approved" });
  assert.notEqual(result.status, 200, "Already-reviewed deposit must not be approved twice");

  const usdNotificationCount = (await db.collection("users").doc(usdUser.uid).collection("notifications").get()).size;
  assert.equal(usdNotificationCount, 1, "Approval should create one notification only");
  console.log("PASS: USD 164 -> 8190 TRY; SYP 30000 -> 9080 TRY; TRY 100 -> 100 TRY.");
  console.log("PASS: postpaid debt settlement, deposit status, lock cleanup, ledger, notification, rejection, owner-only authorization, duplicate protection.");

}
run().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  for (const uid of uids) {
    try {
      const notifications = await db.collection("users").doc(uid).collection("notifications").get();
      for (const doc of notifications.docs) await doc.ref.delete();
      await db.collection("users").doc(uid).delete();
      await db.collection("wallets").doc(uid).delete();
      await db.collection("depositLocks").doc(uid).delete();
      await auth.deleteUser(uid);
    } catch (_) {}
  }
  for (const requestId of requestIds) {
    try {
      const ledger = await db.collection("walletTransactions").where("relatedRequestId", "==", requestId).get();
      for (const doc of ledger.docs) await doc.ref.delete();
      await db.collection("depositRequests").doc(requestId).delete();
    } catch (_) {}
  }
  try { await db.collection("settings").doc("walletDepositRates").delete(); } catch (_) {}
  try { await db.collection("publicStats").doc("daily").delete(); } catch (_) {}
  try { await deleteApp(app); } catch (_) {}
});