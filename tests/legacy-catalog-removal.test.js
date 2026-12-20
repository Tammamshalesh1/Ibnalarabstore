"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const read = relative => fs.readFileSync(path.join(root, relative), "utf8");
const app = read("platform/src/App.tsx");
const server = read("bot.js");
const rules = read("platform/firestore.rules");
const functions = read("platform/functions/src/index.ts");
const productionEnv = read("platform/.env.production");
const readme = read("README.md");

test("the customer storefront and admin catalog screens use the approved JSON catalog only", () => {
  assert.match(app, /api\\/store\\/services/);
  assert.match(app, /ApprovedAlayhamCatalog/);
  assert.match(app, /StoreCategoryManagement/);
  assert.doesNotMatch(app, /CATALOG_OPERATIONS_PAUSED|APPROVED_CATALOG_MODE_ENABLED|CATALOG_PAUSED_MESSAGE/);
  assert.doesNotMatch(app, /(?:collection|doc)\\(db,\\s*["']services["']/);
  assert.doesNotMatch(app, /adminTab\\s*===\\s*["']services["']/);
  assert.doesNotMatch(app, /apiPricing|supplierApiEndpoints|loadAdminServicesPage|deleteServicesDirectly/);
  assert.doesNotMatch(productionEnv, /VITE_APPROVED_CATALOG_MODE_ENABLED/);
});

test("Render serves and purchases only from the approved private JSON file", () => {
  assert.match(server, /CATALOG_GITHUB_BRANCH = "catalog-data"/);
  assert.match(server, /data\\/alayham-catalog/);
  assert.match(server, /app\\.get\\("\\/api\\/store\\/services"/);
  assert.match(server, /getApprovedCatalogSnapshot/);
  assert.match(server, /const service = approvedCatalogEntry\\.privateService/);
  assert.doesNotMatch(server, /CATALOG_OPERATIONS_PAUSED|APPROVED_CATALOG_MODE_ENABLED/);
  assert.doesNotMatch(server, /db\\.collection\\(["']services["']\\)/);
  assert.doesNotMatch(server, /app\\.(?:get|post|delete)\\(["']\\/api\\/admin\\/services/);
  assert.doesNotMatch(server, /supplierCatalogStaging|publicStoreCatalogChunks|clearsamacardstaging/);
});

test("Firestore and Cloud Functions no longer contain legacy service catalog paths", () => {
  assert.doesNotMatch(rules, /match\\s*\\/services\\//);
  assert.doesNotMatch(rules, /supplierCatalogStaging|catalogControl|orderPricingIsValid|validServiceDocument/);
  assert.match(rules, /allow create: if false;/);
  assert.doesNotMatch(functions, /adminSetUserServicePrice|collection\\(["']services["']\\)/);
});

test("project documentation describes the single JSON catalog source without legacy mode switches", () => {
  assert.match(readme, /approved-products\\.json/);
  assert.match(readme, /لا يقرأ مجموعة Firestore \\x60services\\x60/);
  assert.doesNotMatch(readme, /APPROVED_CATALOG_MODE_ENABLED|VITE_APPROVED_CATALOG_MODE_ENABLED|CATALOG_OPERATIONS_PAUSED/);
});
