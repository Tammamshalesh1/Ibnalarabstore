"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { validateCommand, validateDeviceResult } = require("./policy.cjs");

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
