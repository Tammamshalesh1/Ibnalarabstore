"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const app = fs.readFileSync(path.join(root, "platform/src/App.tsx"), "utf8");
const server = fs.readFileSync(path.join(root, "bot.js"), "utf8");
const productionEnv = fs.readFileSync(path.join(root, "platform/.env.production"), "utf8");

test("production storefront build enables the approved catalog", () => {
  assert.match(productionEnv, /^VITE_APPROVED_CATALOG_MODE_ENABLED=true$/m);
  assert.match(app, /VITE_APPROVED_CATALOG_MODE_ENABLED === "true"/);
  assert.match(app, /api\/store\/services/);
  assert.match(app, /CATALOG_OPERATIONS_PAUSED && !APPROVED_CATALOG_MODE_ENABLED/);
  assert.match(app, /setServices\(customerCatalog\)/);
});

test("legacy client-side catalog importers and Firestore staging writes are removed", () => {
  for (const legacyName of [
    "importAllCatalogs",
    "importLiveAppCatalog",
    "importTelecomUtilityCatalog",
    "importGameTopUpCatalog",
    "importDigitalCodeCatalog",
    "importSelectedAlayhamcellProducts",
    "importSavedArabicCsv",
    "moveSelectedSavedAlayhamcellProducts",
  ]) {
    assert.equal(app.includes(legacyName), false, "legacy frontend reference remains: " + legacyName);
  }
  assert.match(app, /api\/alayhamcell\/profile/);
  assert.equal(/(?:collection|doc)\(db,\s*["\x27]supplierCatalogStaging["\x27]/.test(app), false);
  assert.match(app, /ApprovedAlayhamCatalog/);
});

test("legacy staging audit, destructive replacement and automatic sync routes are removed", () => {
  for (const legacyName of [
    "/api/alayhamcell/catalog-audit",
    "/api/alayhamcell/replace-catalog",
    "syncAlayhamcellCatalog",
    "startAutomaticAlayhamcellSync",
    "alayhamSyncTimer",
    "استيراد الكتالوج القديم",
    'req.path.startsWith("/import/")'
  ]) {
    assert.equal(server.includes(legacyName), false, "legacy server path remains: " + legacyName);
  }
  assert.match(server, /app\.get\("\/api\/store\/services"/);
  assert.match(server, /startApprovedAlayhamPriceMonitor\(\)/);
});
