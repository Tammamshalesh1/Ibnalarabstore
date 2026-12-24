const assert = require("node:assert/strict");
const test = require("node:test");
const admin = require("firebase-admin");
const { reviewWalletDeposit } = require("../wallet-deposit.cjs");

const PROJECT_ID = process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT || "";
if (!process.env.FIRESTORE_EMULATOR_HOST || !PROJECT_ID.startsWith("demo-")) {
  throw new Error("This test must run only against a demo Firestore Emulator project.");
}

const app = admin.initializeApp({ projectId: PROJECT_ID }, "wallet-render-emulator-tests");
const db = admin.firestore(app);
const prefix = "render-wallet-test-" + Date.now();
let originalDailyStats = null;
let originalWalletRates = null;

test.before(async () => {
  const [statsSnap, ratesSnap] = await Promise.all([
    db.collection("publicStats").doc("daily").get(),
    db.collection("settings").doc("walletDepositRates").get()
  ]);
  originalDailyStats = statsSnap.exists ? statsSnap.data() : null;
  originalWalletRates = ratesSnap.exists ? ratesSnap.data() : null;
});

async function seedDeposit({ id, uid, amount, currency, wallet = {}, rates, status = "pending" }) {
  await db.collection("depositRequests").doc(id).set({ userId: uid, amount, currency, status });
  await db.collection("depositLocks").doc(uid).set({ requestId: id, createdAt: new Date() });
  if (wallet) await db.collection("wallets").doc(uid).set(wallet);
  if (rates) await db.collection("settings").doc("walletDepositRates").set(rates);
}

async function readWallet(uid) {
  const snap = await db.collection("wallets").doc(uid).get();
  return snap.data() || {};
}

test("Render deposit settlement converts USD, SYP and TRY using the configured rates", async () => {
  const cases = [
    { suffix: "usd", amount: 164, currency: "USD", expected: 8190 },
    { suffix: "syp", amount: 30000, currency: "SYP", expected: 9080 },
    { suffix: "try", amount: 100, currency: "TRY", expected: 100 }
  ];
  try {
    await db.collection("settings").doc("walletDepositRates").set({
      usdFrom: 164, usdToTry: 8190, sypFrom: 30000, sypToTry: 9080, targetCurrency: "TRY"
    });
    await db.collection("publicStats").doc("daily").set({ dateKey: "2000-01-01", deposits: 0, shipments: 0 });
    let expectedDailyDepositTry = 0;
    for (const item of cases) {
      const uid = prefix + "-" + item.suffix + "-user";
      const requestId = prefix + "-" + item.suffix + "-request";
      await seedDeposit({ id: requestId, uid, amount: item.amount, currency: item.currency });
      const result = await reviewWalletDeposit({ db, admin, requestId, decision: "approved", adminUid: prefix + "-admin" });
      assert.equal(result.creditedAmount, item.expected);
      expectedDailyDepositTry += item.expected;
      const dailyStats = (await db.collection("publicStats").doc("daily").get()).data();
      assert.equal(Number(dailyStats.depositAmountTry), expectedDailyDepositTry);
      assert.equal((await readWallet(uid)).balances.TRY, item.expected);
      assert.equal((await db.collection("depositRequests").doc(requestId).get()).get("status"), "approved");
      assert.equal((await db.collection("depositLocks").doc(uid).get()).exists, false);
      const ledger = await db.collection("walletTransactions").where("relatedRequestId", "==", requestId).get();
      assert.equal(ledger.size, 1);
      assert.equal(ledger.docs[0].get("sourceCurrency"), item.currency);
    }
  } finally {
    for (const suffix of ["usd", "syp", "try"]) {
      const uid = prefix + "-" + suffix + "-user";
      const requestId = prefix + "-" + suffix + "-request";
      await db.collection("depositRequests").doc(requestId).delete();
      await db.collection("depositLocks").doc(uid).delete();
      await db.collection("wallets").doc(uid).delete();
      const ledger = await db.collection("walletTransactions").where("relatedRequestId", "==", requestId).get();
      const batch = db.batch();
      ledger.docs.forEach(doc => batch.delete(doc.ref));
      await batch.commit();
      const notes = await db.collection("users").doc(uid).collection("notifications").get();
      const noteBatch = db.batch();
      notes.docs.forEach(doc => noteBatch.delete(doc.ref));
      if (!notes.empty) await noteBatch.commit();
    }
  }
});

test("Postpaid deposits pay debt before adding the remainder to TRY balance", async () => {
  const uid = prefix + "-postpaid-user";
  const requestId = prefix + "-postpaid-request";
  try {
    await seedDeposit({
      id: requestId, uid, amount: 164, currency: "USD",
      wallet: { walletType: "postpaid", balances: { TRY: 50 }, debts: { TRY: 1000 } },
      rates: { usdFrom: 164, usdToTry: 8190, sypFrom: 30000, sypToTry: 9080 }
    });
    const result = await reviewWalletDeposit({ db, admin, requestId, decision: "approved", adminUid: prefix + "-admin" });
    const wallet = await readWallet(uid);
    assert.equal(result.creditedAmount, 8190);
    assert.equal(Number((await db.collection("publicStats").doc("daily").get()).get("depositAmountTry")), 17370 + 8190);
    assert.equal(result.amountAppliedToDebt, 1000);
    assert.equal(result.amountAddedToBalance, 7190);
    assert.equal(wallet.debts.TRY, 0);
    assert.equal(wallet.balances.TRY, 7240);
    const ledger = await db.collection("walletTransactions").where("relatedRequestId", "==", requestId).get();
    assert.equal(ledger.size, 2);
    assert.deepEqual(new Set(ledger.docs.map(doc => doc.get("type"))), new Set(["payment", "deposit"]));
  } finally {
    await db.collection("depositRequests").doc(requestId).delete();
    await db.collection("depositLocks").doc(uid).delete();
    await db.collection("wallets").doc(uid).delete();
    const ledger = await db.collection("walletTransactions").where("relatedRequestId", "==", requestId).get();
    const batch = db.batch();
    ledger.docs.forEach(doc => batch.delete(doc.ref));
    await batch.commit();
    const notes = await db.collection("users").doc(uid).collection("notifications").get();
    const noteBatch = db.batch();
    notes.docs.forEach(doc => noteBatch.delete(doc.ref));
    if (!notes.empty) await noteBatch.commit();
  }
});

test("Rejecting a deposit does not credit a wallet and releases its pending lock", async () => {
  const uid = prefix + "-rejected-user";
  const requestId = prefix + "-rejected-request";
  try {
    await seedDeposit({ id: requestId, uid, amount: 50, currency: "USD", wallet: { balances: { TRY: 25 } } });
    await reviewWalletDeposit({ db, admin, requestId, decision: "rejected", adminUid: prefix + "-admin" });
    assert.equal((await readWallet(uid)).balances.TRY, 25);
    assert.equal((await db.collection("depositRequests").doc(requestId).get()).get("status"), "rejected");
    assert.equal((await db.collection("depositLocks").doc(uid).get()).exists, false);
    assert.equal((await db.collection("walletTransactions").where("relatedRequestId", "==", requestId).get()).size, 0);
  } finally {
    await db.collection("depositRequests").doc(requestId).delete();
    await db.collection("depositLocks").doc(uid).delete();
    await db.collection("wallets").doc(uid).delete();
    const notes = await db.collection("users").doc(uid).collection("notifications").get();
    const batch = db.batch();
    notes.docs.forEach(doc => batch.delete(doc.ref));
    if (!notes.empty) await batch.commit();
  }
});

test("Duplicate review cannot credit the same deposit twice", async () => {
  const uid = prefix + "-duplicate-user";
  const requestId = prefix + "-duplicate-request";
  try {
    await seedDeposit({ id: requestId, uid, amount: 164, currency: "USD" });
    await reviewWalletDeposit({ db, admin, requestId, decision: "approved", adminUid: prefix + "-admin" });
    await assert.rejects(
      reviewWalletDeposit({ db, admin, requestId, decision: "approved", adminUid: prefix + "-admin" }),
      error => error.statusCode === 409
    );
    assert.equal((await readWallet(uid)).balances.TRY, 8190);
    assert.equal((await db.collection("walletTransactions").where("relatedRequestId", "==", requestId).get()).size, 1);
  } finally {
    await db.collection("depositRequests").doc(requestId).delete();
    await db.collection("depositLocks").doc(uid).delete();
    await db.collection("wallets").doc(uid).delete();
    const ledger = await db.collection("walletTransactions").where("relatedRequestId", "==", requestId).get();
    const batch = db.batch();
    ledger.docs.forEach(doc => batch.delete(doc.ref));
    await batch.commit();
    const notes = await db.collection("users").doc(uid).collection("notifications").get();
    const noteBatch = db.batch();
    notes.docs.forEach(doc => noteBatch.delete(doc.ref));
    if (!notes.empty) await noteBatch.commit();
  }
});

test("Missing rates use the approved defaults without writing settings", async () => {
  const uid = prefix + "-default-rates-user";
  const requestId = prefix + "-default-rates-request";
  try {
    await db.collection("settings").doc("walletDepositRates").delete();
    await seedDeposit({ id: requestId, uid, amount: 164, currency: "USD", rates: null });
    const result = await reviewWalletDeposit({ db, admin, requestId, decision: "approved", adminUid: prefix + "-admin" });
    assert.equal(result.creditedAmount, 8190);
    assert.equal((await db.collection("settings").doc("walletDepositRates").get()).exists, false);
  } finally {
    await db.collection("depositRequests").doc(requestId).delete();
    await db.collection("depositLocks").doc(uid).delete();
    await db.collection("wallets").doc(uid).delete();
    const ledger = await db.collection("walletTransactions").where("relatedRequestId", "==", requestId).get();
    const batch = db.batch();
    ledger.docs.forEach(doc => batch.delete(doc.ref));
    await batch.commit();
    const notes = await db.collection("users").doc(uid).collection("notifications").get();
    const noteBatch = db.batch();
    notes.docs.forEach(doc => noteBatch.delete(doc.ref));
    if (!notes.empty) await noteBatch.commit();
  }
});

test.after(async () => {
  const statsRef = db.collection("publicStats").doc("daily");
  const ratesRef = db.collection("settings").doc("walletDepositRates");
  if (originalDailyStats) await statsRef.set(originalDailyStats);
  else await statsRef.delete();
  if (originalWalletRates) await ratesRef.set(originalWalletRates);
  else await ratesRef.delete();
  await admin.app("wallet-render-emulator-tests").delete();
});
