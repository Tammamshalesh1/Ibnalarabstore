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
  assert.ok(app.includes("/api/store/services"));
  assert.ok(app.includes("ApprovedAlayhamCatalog"));
  assert.ok(app.includes("StoreCategoryManagement"));
  for (const legacy of ["CATALOG_OPERATIONS_PAUSED", "APPROVED_CATALOG_MODE_ENABLED", "CATALOG_PAUSED_MESSAGE", 'collection(db, "services")', 'doc(db, "services")', 'adminTab === "services"', "apiPricing", "supplierApiEndpoints", "loadAdminServicesPage", "deleteServicesDirectly"]) {
    assert.equal(app.includes(legacy), false, "legacy frontend reference remains: " + legacy);
  }
  assert.equal(productionEnv.includes("VITE_APPROVED_CATALOG_MODE_ENABLED"), false);
});

test("Render serves and purchases only from the approved private JSON file", () => {
  assert.ok(server.includes('CATALOG_GITHUB_BRANCH = "catalog-data"'));
  assert.ok(server.includes("data/alayham-catalog"));
  assert.ok(server.includes('app.get("/api/store/services"'));
  assert.ok(server.includes("getApprovedCatalogSnapshot"));
  assert.ok(server.includes("const service = approvedCatalogEntry.privateService"));
  for (const legacy of ["CATALOG_OPERATIONS_PAUSED", "APPROVED_CATALOG_MODE_ENABLED", 'db.collection("services")', '/api/admin/services', "supplierCatalogStaging", "publicStoreCatalogChunks", "clearsamacardstaging"]) {
    assert.equal(server.includes(legacy), false, "legacy server reference remains: " + legacy);
  }
});

test("Firestore and Cloud Functions no longer contain legacy service catalog paths", () => {
  for (const legacy of ["match /services/{serviceId}", "supplierCatalogStaging", "orderPricingIsValid", "validServiceDocument"]) {
    assert.equal(rules.includes(legacy), false, "legacy Firestore rule remains: " + legacy);
  }
  assert.ok(rules.includes("allow create: if false;"));
  assert.ok(rules.includes('settingId != "catalogControl"'));
  assert.equal(functions.includes("adminSetUserServicePrice"), false);
  assert.equal(functions.includes('collection("services")'), false);
});

test("project documentation describes the single JSON catalog source without legacy mode switches", () => {
  assert.ok(readme.includes("approved-products.json"));
  assert.ok(readme.includes("لا يوجد مسار بديل إلى مجموعة Firestore " + String.fromCharCode(96) + "services" + String.fromCharCode(96)));
  for (const legacy of ["APPROVED_CATALOG_MODE_ENABLED", "VITE_APPROVED_CATALOG_MODE_ENABLED", "CATALOG_OPERATIONS_PAUSED"]) {
    assert.equal(readme.includes(legacy), false, "legacy documentation reference remains: " + legacy);
  }
});

test("full storefront reset reuses the approved-file write and publish flows", () => {
  const categoryManagement = read("platform/src/StoreCategoryManagement.tsx");
  assert.ok(categoryManagement.includes('request("PUT", emptyPayload)'));
  assert.ok(categoryManagement.includes("await publish()"));
  assert.ok(categoryManagement.includes("products: []"));
  assert.ok(categoryManagement.includes("حذف جميع خدمات المتجر وأقسامها"));
  assert.ok(server.includes("buildApprovedCatalogSnapshot(req.body)"));
  assert.ok(server.includes("approvedCatalogCache.snapshot = approvedSnapshot"));
  assert.ok(server.includes("if (allowStale && approvedCatalogCache.snapshot)"));
  assert.ok(server.includes('res.setHeader("Cache-Control", "no-store")'));
  assert.ok(server.includes("An empty approved file is an intentional reset"));
  assert.equal(server.includes('app.delete("/api/admin/alayhamcell/approved/clear"'), false);
  assert.equal(categoryManagement.includes("/approved/clear"), false);
});
