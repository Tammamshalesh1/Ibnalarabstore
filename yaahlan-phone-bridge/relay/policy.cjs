"use strict";

const ALLOWED_OPERATIONS = Object.freeze({
  "device.status": [],
  "screen.capture": [],
  "ui.inspect": [],
  "nav.back": [],
  "ui.tap": ["snapshotId", "nodeId"],
  "ui.scroll": ["snapshotId", "nodeId", "direction"]
});

function validateCommand(operation, args) {
  if (typeof operation !== "string" || !Object.hasOwn(ALLOWED_OPERATIONS, operation)) return false;
  if (!args || typeof args !== "object" || Array.isArray(args)) return false;
  const expected = ALLOWED_OPERATIONS[operation];
  const keys = Object.keys(args);
  if (keys.length !== expected.length || keys.some(key => !expected.includes(key))) return false;
  if (operation === "ui.tap" || operation === "ui.scroll") {
    if (typeof args.snapshotId !== "string" || args.snapshotId.length < 1 || args.snapshotId.length > 80) return false;
    if (typeof args.nodeId !== "string" || args.nodeId.length < 1 || args.nodeId.length > 100) return false;
  }
  if (operation === "ui.scroll" && !["up", "down", "left", "right"].includes(args.direction)) return false;
  return true;
}

function validateDeviceResult(message) {
  if (!message || typeof message !== "object" || Array.isArray(message) ||
      message.type !== "result" || typeof message.requestId !== "string" ||
      message.requestId.length < 1 || message.requestId.length > 100 ||
      typeof message.ok !== "boolean") return false;
  if (!message.ok) return typeof message.error === "string" && message.error.length <= 240;
  if (!Object.hasOwn(message, "data")) return false;
  return true;
}

module.exports = { ALLOWED_OPERATIONS, validateCommand, validateDeviceResult };
