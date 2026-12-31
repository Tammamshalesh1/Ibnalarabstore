const test = require("node:test");
const assert = require("node:assert/strict");
const { initializeApp, getApps } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore } = require("firebase-admin/firestore");

const projectId = process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT || "";
const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST || "";
const firestoreHost = process.env.FIRESTORE_EMULATOR_HOST || "";
const functionsHost = process.env.FUNCTIONS_EMULATOR_HOST || "127.0.0.1:5001";
const ownerUid = "MSch8kbQtcbJd8bZwZUyMqIahcs2";
const customerUid = "emulator-customer-to-delete";
const extraAdminUid = "emulator-extra-admin-denied";
const archivedUid = "emulator-already-archived";

function requireEmulators() {
  if (!projectId.startsWith("demo-") || !authHost || !firestoreHost) {
    throw new Error("Refusing to run: a demo-* project and Auth/Firestore emulator hosts are required.");
  }
}

async function getIdToken(uid) {
  const emailByUid = {
    [ownerUid]: "owner@emulator.invalid",
    [customerUid]: "customer@emulator.invalid",
    [extraAdminUid]: "extra-admin@emulator.invalid"
  };
  const response = await fetch(`http://${authHost}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-key`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: emailByUid[uid], password: "Emulator-Only-Password-123!", returnSecureToken: true })
  });
  const body = await response.json();
  assert.equal(response.ok, true, JSON.stringify(body));
  return body.idToken;
}

async function callFunction(name, data, idToken) {
  const response = await fetch(`http://${functionsHost}/${projectId}/europe-west3/${name}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${idToken}`
    },
    body: JSON.stringify({ data })
  });
  const body = await response.json();
  return { status: response.status, body: { ...body, data: body.data ?? body.result } };
}

test("owner-only wallet totals and account deletion work against Firebase emulators", async () => {
  requireEmulators();
  const app = getApps()[0] || initializeApp({ projectId });
  const auth = getAuth(app);
  const db = getFirestore(app);

  await Promise.all([ownerUid, customerUid, archivedUid, extraAdminUid].map(async uid => {
    try { await auth.deleteUser(uid); } catch (error) { if (error.code !== "auth/user-not-found") throw error; }
  }));
  await auth.createUser({ uid: ownerUid, email: "owner@emulator.invalid", password: "Emulator-Only-Password-123!" });
  await auth.createUser({ uid: customerUid, email: "customer@emulator.invalid", password: "Emulator-Only-Password-123!" });
  await auth.createUser({ uid: archivedUid, email: "archived@emulator.invalid", password: "Emulator-Only-Password-123!" });
  await auth.createUser({ uid: extraAdminUid, email: "extra-admin@emulator.invalid", password: "Emulator-Only-Password-123!" });

  await db.collection("users").doc(ownerUid).set({ uid: ownerUid, role: "admin", email: "owner@emulator.invalid" });
  await db.collection("users").doc(customerUid).set({ uid: customerUid, role: "customer", email: "customer@emulator.invalid" });
  await db.collection("users").doc(archivedUid).set({ uid: archivedUid, role: "customer", email: "archived@emulator.invalid" });
  await db.collection("users").doc(extraAdminUid).set({ uid: extraAdminUid, role: "admin", email: "extra-admin@emulator.invalid" });

  await db.collection("wallets").doc(ownerUid).set({
    balances: { TRY: 10, USD: 2, SYP: 30 },
    reservedBalances: { TRY: 2, USD: 0.5, SYP: 5 }
  });
  await db.collection("wallets").doc(customerUid).set({
    balances: { TRY: 100, USD: 12.5, SYP: 9000 },
    reservedBalances: { TRY: 25, USD: 2.5, SYP: 1000 }
  });
  await db.collection("wallets").doc(archivedUid).set({
    accountDeleted: true,
    balances: { TRY: 500, USD: 50, SYP: 5000 }
  });

  const ownerToken = await getIdToken(ownerUid);
  const customerToken = await getIdToken(customerUid);
  const extraAdminToken = await getIdToken(extraAdminUid);

  const unauthorized = await callFunction("adminGetWalletTotals", {}, customerToken);
  assert.notEqual(unauthorized.status, 200);
  assert.equal(unauthorized.body.error?.status, "PERMISSION_DENIED");

  const extraAdminTotals = await callFunction("adminGetWalletTotals", {}, extraAdminToken);
  assert.notEqual(extraAdminTotals.status, 200);
  assert.equal(extraAdminTotals.body.error?.status, "PERMISSION_DENIED");
  const extraAdminDelete = await callFunction("adminDeleteAccounts", { uids: [customerUid] }, extraAdminToken);
  assert.notEqual(extraAdminDelete.status, 200);
  assert.equal(extraAdminDelete.body.error?.status, "PERMISSION_DENIED");
  assert.equal((await auth.getUser(customerUid)).uid, customerUid);

  const totals = await callFunction("adminGetWalletTotals", {}, ownerToken);
  assert.equal(totals.status, 200, JSON.stringify(totals.body));
  assert.deepEqual(totals.body.data, {
    totals: { TRY: 83, USD: 11.5, SYP: 8025 },
    walletCount: 2
  });

  const ownerDelete = await callFunction("adminDeleteAccounts", { uids: [ownerUid] }, ownerToken);
  assert.notEqual(ownerDelete.status, 200);
  assert.equal(ownerDelete.body.error?.status, "FAILED_PRECONDITION");
  assert.equal((await auth.getUser(ownerUid)).uid, ownerUid);

  await db.collection("depositRequests").doc("pending-customer-deposit").set({
    userId: customerUid, amount: 25, currency: "TRY", status: "pending"
  });
  await db.collection("depositLocks").doc(customerUid).set({
    userId: customerUid, requestId: "pending-customer-deposit"
  });
  await db.collection("users").doc(customerUid).collection("favorites").doc("fav-1").set({ serviceId: "service-1" });
  await db.collection("users").doc(customerUid).collection("notifications").doc("notice-1").set({ title: "test" });
  await db.collection("walletTransactions").doc("customer-ledger-preserved").set({
    userId: customerUid, amount: 100, currency: "TRY", type: "deposit"
  });
  await db.collection("orders").doc("customer-order-preserved").set({
    userId: customerUid, status: "processing", amount: 20, currency: "TRY"
  });

  const deletion = await callFunction("adminDeleteAccounts", { uids: [customerUid] }, ownerToken);
  assert.equal(deletion.status, 200, JSON.stringify(deletion.body));
  assert.deepEqual(deletion.body.data.deleted, [customerUid]);
  assert.deepEqual(deletion.body.data.failed, []);
  await assert.rejects(() => auth.getUser(customerUid), error => error.code === "auth/user-not-found");

  const [profile, wallet, deposit, lock, audit, ledger, order, favorite, notification] = await Promise.all([
    db.collection("users").doc(customerUid).get(),
    db.collection("wallets").doc(customerUid).get(),
    db.collection("depositRequests").doc("pending-customer-deposit").get(),
    db.collection("depositLocks").doc(customerUid).get(),
    db.collection("accountDeletionAudit").doc(customerUid).get(),
    db.collection("walletTransactions").doc("customer-ledger-preserved").get(),
    db.collection("orders").doc("customer-order-preserved").get(),
    db.collection("users").doc(customerUid).collection("favorites").doc("fav-1").get(),
    db.collection("users").doc(customerUid).collection("notifications").doc("notice-1").get()
  ]);

  assert.equal(profile.exists, false);
  assert.equal(favorite.exists, false);
  assert.equal(notification.exists, false);
  assert.equal(wallet.data().accountDeleted, true);
  assert.equal(wallet.data().balances.TRY, 100);
  assert.equal(deposit.data().status, "rejected");
  assert.equal(lock.exists, false);
  assert.equal(audit.exists, true);
  assert.equal(audit.data().deletionStatus, "completed");
  assert.equal(audit.data().authDeleted, true);
  assert.equal(audit.data().financialHistoryRetained, true);
  assert.equal(ledger.exists, true);
  assert.equal(order.exists, true);
  assert.equal((await auth.getUser(ownerUid)).uid, ownerUid);

  // Retry path: Auth may already be absent after an interrupted prior attempt,
  // while Firestore records still need to be archived and cleaned.
  const retryUid = "emulator-auth-already-absent";
  await db.collection("users").doc(retryUid).set({
    uid: retryUid, role: "customer", email: "retry@emulator.invalid"
  });
  await db.collection("wallets").doc(retryUid).set({
    balances: { TRY: 7, USD: 1, SYP: 70 }
  });
  const retry = await callFunction("adminDeleteAccounts", { uids: [retryUid] }, ownerToken);
  assert.equal(retry.status, 200, JSON.stringify(retry.body));
  assert.deepEqual(retry.body.data.deleted, [retryUid]);
  const retryAudit = await db.collection("accountDeletionAudit").doc(retryUid).get();
  assert.equal(retryAudit.data().deletionStatus, "completed");
  assert.equal(retryAudit.data().authDeleted, true);
  assert.equal((await db.collection("wallets").doc(retryUid).get()).data().accountDeleted, true);
});
