"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { validateCommand, validateDeviceResult, validateOperationResult } = require("./policy.cjs");

test("accepts only the six documented operations with exact empty argument objects", () => {
  for (const operation of ["device.status", "screen.capture", "ui.inspect", "nav.back"]) {
    assert.equal(validateCommand(operation, {}), true, operation);
    assert.equal(validateCommand(operation, { extra: true }), false, operation);
  }
});

test("requires exact, bounded tap arguments", () => {
  assert.equal(validateCommand("ui.tap", { snapshotId: "snapshot", nodeId: "node:1" }), true);
  assert.equal(validateCommand("ui.tap", { snapshotId: "snapshot", nodeId: "node:1", direction: "up" }), false);
  assert.equal(validateCommand("ui.tap", { snapshotId: "", nodeId: "node:1" }), false);
  assert.equal(validateCommand("ui.tap", { snapshotId: "s".repeat(81), nodeId: "node:1" }), false);
  assert.equal(validateCommand("ui.tap", { snapshotId: "snapshot", nodeId: "n".repeat(101) }), false);
});

test("requires exact scroll arguments and a supported direction", () => {
  const base = { snapshotId: "snapshot", nodeId: "node:2", direction: "down" };
  assert.equal(validateCommand("ui.scroll", base), true);
  assert.equal(validateCommand("ui.scroll", { ...base, direction: "diagonal" }), false);
  assert.equal(validateCommand("ui.scroll", { ...base, unexpected: 1 }), false);
  assert.equal(validateCommand("ui.scroll", { snapshotId: "snapshot", nodeId: "node:2" }), false);
});

test("rejects unknown operations and malformed argument containers", () => {
  assert.equal(validateCommand("shell.exec", {}), false);
  assert.equal(validateCommand("ui.tap", []), false);
  assert.equal(validateCommand("ui.tap", null), false);
  assert.equal(validateCommand(null, {}), false);
});

test("validates correlated device result envelopes", () => {
  assert.equal(validateDeviceResult({ type: "result", requestId: "id", ok: true, data: {} }), true);
  assert.equal(validateDeviceResult({ type: "result", requestId: "id", ok: false, error: "blocked" }), true);
  assert.equal(validateDeviceResult({ type: "result", requestId: "id", ok: true }), false);
  assert.equal(validateDeviceResult({ type: "result", requestId: "id", ok: false, error: "x".repeat(241) }), false);
  assert.equal(validateDeviceResult({ type: "command", requestId: "id", ok: true, data: {} }), false);
});

test("validates bounded screenshot results and PNG signatures", () => {
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    Buffer.alloc(100)
  ]).toString("base64");
  assert.equal(validateOperationResult("screen.capture", { contentType: "image/png", imageBase64: png }), true);
  assert.equal(validateOperationResult("screen.capture", { contentType: "image/jpeg", imageBase64: png }), false);
  assert.equal(validateOperationResult("screen.capture", { contentType: "image/png", imageBase64: Buffer.alloc(100).toString("base64") }), false);
});

test("validates inspection snapshots and operation verification envelopes", () => {
  const snapshot = { snapshotId: "snapshot-id", nodes: [{
    id: "snapshot-id:0", enabled: true, clickable: true, scrollable: false, bounds: [0, 0, 100, 100]
  }] };
  assert.equal(validateOperationResult("ui.inspect", snapshot), true);
  assert.equal(validateOperationResult("ui.inspect", { ...snapshot, nodes: new Array(251).fill(snapshot.nodes[0]) }), false);
  assert.equal(validateOperationResult("nav.back", { navigatedBack: true, verification: snapshot }), true);
  assert.equal(validateOperationResult("ui.tap", { tapped: true, nodeId: "snapshot-id:0", verification: snapshot }), true);
  assert.equal(validateOperationResult("ui.scroll", { scrolled: true, direction: "diagonal", nodeId: "x", verification: snapshot }), false);
});
