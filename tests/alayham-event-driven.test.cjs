"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

const source = fs.readFileSync(require.resolve("../bot.js"), "utf8");

function functionBody(name, nextMarker) {
  const start = source.indexOf("function " + name + "(");
  assert.notEqual(start, -1, "expected function " + name);
  const end = source.indexOf(nextMarker, start);
  assert.notEqual(end, -1, "expected end marker for " + name);
  return source.slice(start, end);
}

test("AlayhamCell order status reconciliation does not schedule supplier polling", () => {
  const body = functionBody("startAlayhamOrderReconciliation", "async function alayhamGet");
  assert.match(body, /event-driven/);
  assert.doesNotMatch(body, /setInterval|setTimeout|reconcileAlayhamOrdersBatch\(/);
});

test("approved supplier price and new-product checks are not scheduled at startup", () => {
  const body = functionBody("startApprovedAlayhamPriceMonitor", "// The legacy Firestore catalog sync");
  assert.match(body, /webhook-driven only/);
  const executable = body.replace(/^\s*\/\/.*$/gm, "");
  assert.doesNotMatch(executable, /setInterval|setTimeout|monitorApprovedAlayhamPrices\(|discoverAndQueueNewAlayhamProducts\(/);
});

test("supplier webhook wakes both approved price refresh and new-product discovery", () => {
  const start = source.indexOf('app.post("/api/webhooks/alayhamcell"');
  const end = source.indexOf('const STORE_ORIGIN', start);
  assert.notEqual(start, -1);
  const webhook = source.slice(start, end);
  assert.match(webhook, /monitorApprovedAlayhamPrices\(/);
  assert.match(webhook, /discoverAndQueueNewAlayhamProducts\(/);
});

test("webhook-discovered products stay in review and never auto-publish", () => {
  const start = source.indexOf("async function discoverAndQueueNewAlayhamProducts()");
  const end = source.indexOf("async function monitorApprovedAlayhamPrices()", start);
  assert.notEqual(start, -1);
  const discovery = source.slice(start, end);
  assert.match(discovery, /readCatalogFile\("draft"\)/);
  assert.match(discovery, /writeCatalogFile\("draft"/);
  assert.match(discovery, /reviewOnly: true/);
  assert.match(discovery, /approvedChanged: false/);
  assert.doesNotMatch(discovery, /writeCatalogFile\("approved"/);
  assert.doesNotMatch(discovery, /AUTO_PUBLISHED/);
});

test("health endpoint reports supplier event-driven mode and Firestore polling pause", () => {
  assert.match(source, /firestoreBackgroundPollingPaused: FIRESTORE_BACKGROUND_POLLING_PAUSED/);
  assert.match(source, /alayhamSupplierEventDriven: true/);
  assert.match(source, /alayhamOrderReconciliationEnabled: false/);
});
