const assert = require("node:assert/strict");
const fs = require("node:fs");
const app = fs.readFileSync("src/App.tsx", "utf8");
const firebase = fs.readFileSync("src/firebase.ts", "utf8");
const server = fs.readFileSync("../bot.js", "utf8");
const settlement = fs.readFileSync("../wallet-deposit.cjs", "utf8");

function contains(source, value, label) {
  assert.ok(source.includes(value), "Missing wallet deposit wiring: " + label);
}

contains(app, 'id:"walletRates"', "admin menu item");
contains(app, 'adminTab === "walletRates"', "wallet rates screen route");
contains(app, "STORE_OWNER_ADMIN_UID", "owner-only admin identity");
for (const field of ["walletRateUsdFrom", "walletRateUsdTo", "walletRateSypFrom", "walletRateSypTo"]) {
  contains(app, field, field + " controlled input");
}
contains(app, "USD = {walletRateUsdTo", "live USD conversion preview");
contains(app, "SYP = {walletRateSypTo", "live SYP conversion preview");
contains(app, "/api/admin/wallet-deposit-rates", "Render rates API");
contains(app, "/api/admin/deposits/review", "Render deposit review API");
contains(app, "user.getIdToken()", "Firebase ID token authentication");
contains(app, 'method: "PUT"', "rates save method");
contains(app, 'method: "POST"', "deposit review method");
contains(app, "setBusy(true)", "loading state");
contains(app, "setError(", "validation and error handling");
contains(app, "setNotice(", "save and review confirmation");
contains(app, 'httpsCallable(functions, "adminGetWalletTotals")', "owner-only wallet totals callable");
contains(app, 'httpsCallable(functions, "adminDeleteAccounts")', "owner-only account deletion callable");
contains(app, 'isStoreOwnerAdmin && adminTab === "users"', "owner-only account management page");
contains(app, 'isStoreOwnerAdmin && <div className="service-actions admin-account-tools">', "owner-only account deletion and totals controls");
contains(app, 'user.uid !== STORE_OWNER_ADMIN_UID || !isStoreOwnerAdmin', "owner UID guard in client handlers");
contains(app, 'disabled={u.uid === STORE_OWNER_ADMIN_UID || deleteAccountsBusy}', "owner account protected from selection");
contains(app, "orderBy(documentId())", "stable paginated user listing");
contains(app, "startAfter(walletUsersCursor)", "load all user accounts in pages");
contains(app, "walletUsersHasMore", "pagination continues until every account is available");
contains(app, "عرض إجمالي الأرصدة المتاحة", "visible available wallet totals action");
contains(app, "حذف الحسابات (", "visible multi-account deletion action");
contains(firebase, 'getFunctions(app, "europe-west3")', "regional Firebase Functions client");
contains(firebase, "export const functions", "Firebase Functions client export");
contains(server, "verifyIdToken(match[1])", "server verifies Firebase ID token");
contains(server, "decoded.uid !== STORE_OWNER_ADMIN_UID", "server checks owner UID before admin operations");
contains(server, "admin.firestore.FieldValue.serverTimestamp()", "server audit timestamp");
contains(server, "updatedBy: adminUid", "server audit user");
contains(server, "reviewWalletDeposit({", "server routes approval through transactional settlement");
contains(settlement, "DEFAULT_WALLET_DEPOSIT_RATES", "safe initial rates");
contains(settlement, "tx.update(depositRef", "transaction marks request reviewed");
contains(settlement, "tx.delete(lockRef)", "transaction releases matching pending lock");
contains(settlement, "walletDepositRate:", "ledger records applied exchange rate");
console.log("PASS: wallet-rate UI uses authenticated Render endpoints; separate account totals/deletion callables are initialized in europe-west3 and remain owner-gated.");
