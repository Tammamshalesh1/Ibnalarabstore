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


function validSnapshot(value) {
  return Boolean(value && typeof value === "object" &&
    typeof value.snapshotId === "string" && value.snapshotId.length >= 1 && value.snapshotId.length <= 80 &&
    Array.isArray(value.nodes) && value.nodes.length <= 250 &&
    value.nodes.every(node => node && typeof node === "object" &&
      typeof node.id === "string" && node.id.length <= 100 &&
      typeof node.enabled === "boolean" && typeof node.clickable === "boolean" &&
      typeof node.scrollable === "boolean" &&
      (node.bounds === null || (Array.isArray(node.bounds) && node.bounds.length === 4 &&
        node.bounds.every(Number.isFinite)))));
}

function validateOperationResult(operation, data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return false;
  if (operation === "screen.capture") {
    if (data.contentType !== "image/png" || typeof data.imageBase64 !== "string" ||
        data.imageBase64.length > 7_000_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data.imageBase64)) return false;
    const png = Buffer.from(data.imageBase64, "base64");
    return png.length >= 100 && png.length <= 5 * 1024 * 1024 &&
      png.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  }
  if (operation === "device.status") {
    return data.connected === true && typeof data.serial === "string" && data.serial.length > 0 && data.serial.length <= 128;
  }
  if (operation === "ui.inspect") return validSnapshot(data);
  if (operation === "nav.back") return data.navigatedBack === true && validSnapshot(data.verification);
  if (operation === "ui.tap") {
    return data.tapped === true && typeof data.nodeId === "string" && data.nodeId.length <= 100 && validSnapshot(data.verification);
  }
  if (operation === "ui.scroll") {
    return data.scrolled === true && ["up", "down", "left", "right"].includes(data.direction) &&
      typeof data.nodeId === "string" && data.nodeId.length <= 100 && validSnapshot(data.verification);
  }
  return false;
}

module.exports = { ALLOWED_OPERATIONS, validateCommand, validateDeviceResult, validateOperationResult };
