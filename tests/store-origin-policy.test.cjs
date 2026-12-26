const test = require("node:test");
const assert = require("node:assert/strict");
const { isAllowedStoreMaintenanceOrigin } = require("../store-origin-policy.cjs");

test("allows approved Firebase and Vercel storefront origins", () => {
  assert.equal(isAllowedStoreMaintenanceOrigin("https://ibnalarabstore-d92cf.web.app"), true);
  assert.equal(isAllowedStoreMaintenanceOrigin("https://ibnalarabstore.vercel.app"), true);
});

test("allows deployment-specific previews for this Vercel project and team", () => {
  assert.equal(isAllowedStoreMaintenanceOrigin("https://ibnalarabstore-af7dfrour-tammam2.vercel.app"), true);
  assert.equal(isAllowedStoreMaintenanceOrigin("https://ibnalarabstore-git-feature-fix-tammam2.vercel.app"), true);
});

test("rejects unrelated, deceptive, insecure, and malformed origins", () => {
  for (const origin of [
    "https://evil.example",
    "https://another-project-tammam2.vercel.app",
    "https://ibnalarabstore-tammam2.vercel.app.evil.example",
    "http://ibnalarabstore-git-main-tammam2.vercel.app",
    "https://ibnalarabstore-git-main-otherteam.vercel.app",
    "not a URL"
  ]) assert.equal(isAllowedStoreMaintenanceOrigin(origin), false, origin);
});

test("preserves requests without an Origin header", () => {
  assert.equal(isAllowedStoreMaintenanceOrigin(""), true);
  assert.equal(isAllowedStoreMaintenanceOrigin(undefined), true);
});
