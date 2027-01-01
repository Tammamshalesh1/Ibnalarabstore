const assert = require("node:assert/strict");
const fs = require("node:fs");
const app = fs.readFileSync("src/App.tsx", "utf8");
const firebase = fs.readFileSync("src/firebase.ts", "utf8");
const server = fs.readFileSync("../bot.js", "utf8");
const functions = fs.readFileSync("functions/src/index.ts", "utf8");
const rateHelpers = fs.readFileSync("../wallet-deposit.cjs", "utf8");

function contains(source, value, label) {
  assert.ok(source.includes(value), "Missing central wallet wiring: " + label);
}

contains(app, 'id:"walletRates"', "admin menu item");
contains(app, 'adminTab === "walletRates"', "wallet rates screen route");
contains(app, "STORE_OWNER_ADMIN_UID", "owner-only admin identity");
for (const field of ["walletRateUsdFrom", "walletRateUsdTo", "walletRateSypFrom", "walletRateSypTo"]) {
  contains(app, field, field + " controlled input");
}
contains(app, "USD = {walletRateUsdTo", "live USD conversion preview");
contains(app, "SYP = {walletRateSypTo", "live SYP conversion preview");
contains(app, "/api/admin/wallet-deposit-rates", "Render-only exchange rate administration");
contains(app, 'httpsCallable(functions, "adminReviewDeposit")', "Firebase deposit approval callable");
contains(app, 'httpsCallable(functions, "adminAddWalletBalance")', "Firebase direct customer transfer callable");
contains(app, 'httpsCallable(functions, "ownerFundWallet")', "Firebase owner funding callable");
assert.doesNotMatch(app, /\/api\/admin\/deposits\/review/, "deposit approval must not call Render");
contains(app, "user.getIdToken()", "Firebase ID token for Render rate administration");
contains(app, 'method: "PUT"', "Render rate save method");
contains(app, "setBusy(true)", "loading state");
contains(app, "setError(", "validation and error handling");
contains(app, "setNotice(", "operation confirmation");
contains(firebase, "getFunctions", "Firebase Functions client initialization");
contains(server, "verifyIdToken(match[1])", "Render rate endpoint verifies Firebase ID token");
contains(server, "decoded.uid !== STORE_OWNER_ADMIN_UID", "Render rate endpoint checks owner UID");
contains(server, "admin.firestore.FieldValue.serverTimestamp()", "Render rate audit timestamp");
contains(server, "updatedBy: adminUid", "Render rate audit user");
contains(server, "/api/admin/wallet-deposit-rates", "Render rate route remains available");
assert.doesNotMatch(server, /\/api\/admin\/deposits\/review/, "Render must not expose deposit settlement");
assert.doesNotMatch(server, /reviewWalletDeposit/, "Render must not import or call the legacy settlement");
contains(functions, "export const ownerFundWallet", "owner central funding function");
contains(functions, "export const adminAddWalletBalance", "owner-backed admin credit function");
contains(functions, "export const adminReviewDeposit", "owner-backed deposit approval function");
contains(functions, "ownerBalances[currency] - ownerReserved[currency]", "reserved balance protected from overspend");
contains(functions, "transferId", "linked idempotent ledger entries");
contains(functions, "deposit.walletDepositRate", "deposit uses the rate snapshot stored with the customer request");
contains(rateHelpers, "DEFAULT_WALLET_DEPOSIT_RATES", "Render preview rate defaults");
contains(rateHelpers, "normalizeWalletDepositRates", "Render preview rate normalization");
assert.doesNotMatch(rateHelpers, /reviewWalletDeposit|runTransaction/, "Render rate helper contains no wallet settlement logic");

console.log("PASS: Render retains only explicit wallet-rate administration; all funding, customer transfers and deposit settlement use owner-protected Firebase Callable Functions.");
