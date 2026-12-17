const assert = require("node:assert/strict");
const fs = require("node:fs");
const app = fs.readFileSync("src/App.tsx", "utf8");
const firebase = fs.readFileSync("src/firebase.ts", "utf8");
function has(re, label, source = app) {
  assert.match(source, re, "Missing UI wiring: " + label);
}
has(/id:\s*"walletRates"/, "admin menu item");
has(/adminTab === "walletRates"/, "wallet rates screen route");
has(/\["admin",\s*"Admin"\]\.includes\(String\(profile\?\.role/, "support for both admin role spellings");
has(/walletRateUsdFrom/,"USD source input state");
has(/walletRateUsdTo/,"USD destination input state");
has(/walletRateSypFrom/,"SYP source input state");
has(/walletRateSypTo/,"SYP destination input state");
has(/walletRateUsdFrom \\|\\| "0".*USD = \\{walletRateUsdTo/,"live USD conversion preview");
has(/walletRateSypFrom \\|\\| "0".*SYP = \\{walletRateSypTo/,"live SYP conversion preview");
has(/getDoc\(doc\(db, "settings", "walletDepositRates"\)\)/,"load saved settings");
has(/setWalletRateUsdFrom\(String\(data\.usdFrom\)\)/,"populate saved USD source value");
has(/setWalletRateSypFrom\(String\(data\.sypFrom\)\)/,"populate saved SYP source value");
has(/setDoc\(doc\(db, "settings", "walletDepositRates"\)/,"save settings document");
has(/updatedAt:\s*serverTimestamp\(\)/,"save timestamp");
has(/updatedBy:\s*user\.uid/,"save audit user");
has(/setBusy\(true\)/,"save loading state");
has(/setError\(/,"validation and error handling");
has(/setNotice\(/,"save confirmation");
has(/getFunctions\(app, "europe-west3"\)/,"Functions region export", firebase);
assert.match(firebase, /export const functions = getFunctions/);
console.log("PASS: wallet rates admin menu, screen route, role access, four controlled inputs, settings load, save payload, audit fields, loading/error/success UI, and Functions region wiring.");
