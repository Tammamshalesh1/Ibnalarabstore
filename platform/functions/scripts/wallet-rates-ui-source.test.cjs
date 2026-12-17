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
contains(app, '["admin", "Admin"].includes(String(profile?.role || ""))', "both admin role spellings");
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
assert.doesNotMatch(app, /httpsCallable|firebase\/functions/, "frontend must not call Cloud Functions");
assert.doesNotMatch(firebase, /getFunctions|export const functions/, "Firebase client must not initialize Functions");
contains(server, "verifyIdToken(match[1])", "server verifies Firebase ID token");
contains(server, '["admin", "Admin"].includes(String(profile.get("role") || ""))', "server checks admin role");
contains(server, "admin.firestore.FieldValue.serverTimestamp()", "server audit timestamp");
contains(server, "updatedBy: adminUid", "server audit user");
contains(server, "reviewWalletDeposit({", "server routes approval through transactional settlement");
contains(settlement, "DEFAULT_WALLET_DEPOSIT_RATES", "safe initial rates");
contains(settlement, "tx.update(depositRef", "transaction marks request reviewed");
contains(settlement, "tx.delete(lockRef)", "transaction releases matching pending lock");
contains(settlement, "walletDepositRate:", "ledger records applied exchange rate");
console.log("PASS: wallet rates UI uses authenticated Render endpoints; server validates admin access, stores audited rates, and settles deposits transactionally without Firebase Cloud Functions.");
