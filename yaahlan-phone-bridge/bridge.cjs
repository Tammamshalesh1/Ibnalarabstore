"use strict";

const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const crypto = require("node:crypto");
const fs = require("node:fs");
const WebSocket = require("ws");
const { DOMParser } = require("@xmldom/xmldom");

const execFileAsync = promisify(execFile);
const ADB = process.env.YAH_PHONE_ADB_PATH || "adb.exe";
const SERIAL = String(process.env.YAH_PHONE_ADB_SERIAL || "").trim();
let selectedSerial = SERIAL;
const RELAY = String(process.env.YAH_PHONE_RELAY_WSS || "");
const DEVICE_ID = String(process.env.YAH_PHONE_DEVICE_ID || "");
const TOKEN = String(process.env.YAH_PHONE_DEVICE_TOKEN || "");
const STOP_FILE = process.env.YAH_PHONE_STOP_FILE || ".phone-bridge.stop";
const UI_DUMP = "/sdcard/yah-phone-bridge-ui.xml";
const MAX_NODES = 250;
const MAX_SCREENSHOT = 5 * 1024 * 1024;
let stopped = false;
let snapshot = null;
let activeSocket = null;
let commandQueue = Promise.resolve();

function assertConfig() {
  if (!RELAY.startsWith("wss://")) throw new Error("YAH_PHONE_RELAY_WSS must use wss://.");
  if (!/^[0-9a-f-]{36}$/i.test(DEVICE_ID)) throw new Error("YAH_PHONE_DEVICE_ID must be a UUID.");
  if (TOKEN.length < 32) throw new Error("YAH_PHONE_DEVICE_TOKEN must contain at least 32 characters.");
}

function assertRunning() {
  if (stopped || fs.existsSync(STOP_FILE)) throw new Error("LOCAL_EMERGENCY_STOP");
}

async function adb(args, encoding = "utf8", maxBuffer = 1024 * 1024) {
  assertRunning();
  const prefix = selectedSerial ? ["-s", selectedSerial] : [];
  const result = await execFileAsync(ADB, [...prefix, ...args], {
    encoding, timeout: 12000, windowsHide: true, maxBuffer
  });
  return result.stdout;
}

async function selectedDevice() {
  assertRunning();
  const { stdout: output } = await execFileAsync(ADB, ["devices", "-l"], { encoding: "utf8", timeout: 12000, windowsHide: true });
  const connected = output.split(/\r?\n/).slice(1)
    .filter(line => /\tdevice\s/.test(line) && /\busb:/.test(line))
    .map(line => line.split("\t")[0].trim());
  if (SERIAL) {
    if (!connected.includes(SERIAL)) throw new Error("Configured USB device is not in ADB USB device state.");
    selectedSerial = SERIAL;
    return SERIAL;
  }
  if (connected.length !== 1) throw new Error("Exactly one authorized USB ADB device is required; configure its exact serial if multiple devices are attached.");
  selectedSerial = connected[0];
  return selectedSerial;
}

function readBounds(raw) {
  const match = /^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$/.exec(raw || "");
  if (!match) return null;
  const b = match.slice(1).map(Number);
  if (b[2] <= b[0] || b[3] <= b[1]) return null;
  return b;
}

async function inspectUi() {
  await selectedDevice();
  await adb(["shell", "uiautomator", "dump", "--compressed", UI_DUMP]);
  const xml = await adb(["shell", "cat", UI_DUMP]);
  const doc = new DOMParser({ errorHandler: { warning() {}, error(message) { throw new Error(String(message)); }, fatalError(message) { throw new Error(String(message)); } } }).parseFromString(xml, "text/xml");
  const all = doc.getElementsByTagName("node");
  const id = crypto.randomUUID();
  const nodes = [];
  for (let i = 0; i < all.length && nodes.length < MAX_NODES; i++) {
    const el = all.item(i);
    const bounds = readBounds(el.getAttribute("bounds"));
    nodes.push({
      id: id + ":" + i,
      text: String(el.getAttribute("text") || "").slice(0, 240),
      description: String(el.getAttribute("content-desc") || "").slice(0, 240),
      className: String(el.getAttribute("class") || "").slice(0, 180),
      clickable: el.getAttribute("clickable") === "true",
      scrollable: el.getAttribute("scrollable") === "true",
      enabled: el.getAttribute("enabled") === "true",
      bounds
    });
  }
  snapshot = { id, nodes, at: Date.now() };
  return { snapshotId: id, nodes };
}

function findLiveNode(snapshotId, nodeId, requirement) {
  assertRunning();
  if (!snapshot || snapshot.id !== snapshotId || Date.now() - snapshot.at > 15000) {
    throw new Error("STALE_UI_SNAPSHOT");
  }
  const node = snapshot.nodes.find(item => item.id === nodeId);
  if (!node || !node.bounds || !node.enabled || (requirement && !node[requirement])) {
    throw new Error("NODE_NOT_ELIGIBLE");
  }
  return node;
}

async function captureScreen() {
  await selectedDevice();
  const png = await adb(["exec-out", "screencap", "-p"], null, MAX_SCREENSHOT + 1);
  const bytes = Buffer.isBuffer(png) ? png : Buffer.from(png);
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (bytes.length < 100 || bytes.length > MAX_SCREENSHOT || !bytes.subarray(0, 8).equals(signature)) {
    throw new Error("SCREENSHOT_INVALID_OR_TOO_LARGE");
  }
  return { contentType: "image/png", imageBase64: bytes.toString("base64") };
}

async function execute(operation, args) {
  assertRunning();
  switch (operation) {
    case "device.status":
      return { connected: true, serial: await selectedDevice() };
    case "screen.capture":
      return await captureScreen();
    case "ui.inspect":
      return await inspectUi();
    case "ui.tap": {
      const node = findLiveNode(args.snapshotId, args.nodeId, "clickable");
      const [l, t, r, b] = node.bounds;
      const x = Math.round((l + r) / 2), y = Math.round((t + b) / 2);
      await adb(["shell", "input", "tap", String(x), String(y)]);
      snapshot = null;
      const verification = await inspectUi();
      return { tapped: true, nodeId: node.id, verification };
    }
    case "ui.scroll": {
      const node = findLiveNode(args.snapshotId, args.nodeId, "scrollable");
      const [l, t, r, b] = node.bounds;
      const x = Math.round((l + r) / 2), y = Math.round((t + b) / 2);
      if (r - l < 32 || b - t < 32) throw new Error("SCROLL_NODE_TOO_SMALL");
      const delta = Math.max(20, Math.min(260, Math.round(Math.min(r - l, b - t) * 0.35)));
      const vectors = {
        up: [x, Math.min(b - 8, y + delta), x, Math.max(t + 8, y - delta)],
        down: [x, Math.max(t + 8, y - delta), x, Math.min(b - 8, y + delta)],
        left: [Math.min(r - 8, x + delta), y, Math.max(l + 8, x - delta), y],
        right: [Math.max(l + 8, x - delta), y, Math.min(r - 8, x + delta), y]
      };
      if (!Object.hasOwn(vectors, args.direction)) throw new Error("INVALID_SCROLL_DIRECTION");
      await adb(["shell", "input", "swipe", ...vectors[args.direction].map(String), "350"]);
      snapshot = null;
      const verification = await inspectUi();
      return { scrolled: true, direction: args.direction, nodeId: node.id, verification };
    }
    case "nav.back":
      await selectedDevice();
      await adb(["shell", "input", "keyevent", "4"]);
      snapshot = null;
      const verification = await inspectUi();
      return { navigatedBack: true, verification };
    default:
      throw new Error("OPERATION_NOT_ALLOWED");
  }
}

function sendResult(ws, requestId, ok, value) {
  if (ws.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify(ok
    ? { type: "result", requestId, ok: true, data: value }
    : { type: "result", requestId, ok: false, error: String(value.message || value).slice(0, 240) }));
}

async function handleMessage(ws, raw) {
  let msg;
  try { msg = JSON.parse(raw.toString("utf8")); } catch { return; }
  if (!msg || msg.type !== "command" || typeof msg.requestId !== "string" ||
      msg.requestId.length < 1 || msg.requestId.length > 100 ||
      typeof msg.operation !== "string" || !msg.args ||
      typeof msg.args !== "object" || Array.isArray(msg.args)) return;
  const expected = {
    "device.status": [], "screen.capture": [], "ui.inspect": [], "nav.back": [],
    "ui.tap": ["snapshotId", "nodeId"],
    "ui.scroll": ["snapshotId", "nodeId", "direction"]
  }[msg.operation];
  if (!expected || Object.keys(msg.args).length !== expected.length ||
      Object.keys(msg.args).some(key => !expected.includes(key))) return;
  if (["ui.tap", "ui.scroll"].includes(msg.operation) &&
      (typeof msg.args.snapshotId !== "string" || msg.args.snapshotId.length < 1 || msg.args.snapshotId.length > 80 ||
       typeof msg.args.nodeId !== "string" || msg.args.nodeId.length < 1 || msg.args.nodeId.length > 100)) return;
  if (msg.operation === "ui.scroll" && !["up", "down", "left", "right"].includes(msg.args.direction)) return;
  try {
    const data = await execute(msg.operation, msg.args);
    sendResult(ws, msg.requestId, true, data);
  } catch (error) {
    sendResult(ws, msg.requestId, false, error);
    if (String(error.message || error) === "LOCAL_EMERGENCY_STOP") {
      stopped = true;
      ws.close(1000, "local emergency stop");
    }
  }
}

let reconnectTimer = null;

function scheduleReconnect() {
  if (stopped || fs.existsSync(STOP_FILE) || reconnectTimer) return;
  console.log("Relay reconnect scheduled in 5 seconds.");
  // Keep this timer referenced so Node.js stays alive while waiting to reconnect.
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    try {
      connect();
    } catch (error) {
      console.error("Relay reconnect attempt failed:", error.message || error);
      scheduleReconnect();
    }
  }, 5000);
}

function connect() {
  assertRunning();
  console.log("Connecting to relay:", new URL(RELAY).host);
  let ws;
  try {
    ws = new WebSocket(RELAY, {
      headers: {
        Authorization: "Bearer " + TOKEN,
        "X-Yaahlan-Device-Id": DEVICE_ID
      },
      handshakeTimeout: 10000,
      maxPayload: 1024 * 1024
    });
  } catch (error) {
    console.error("Relay connection could not start:", error.message || error);
    scheduleReconnect();
    return;
  }
  activeSocket = ws;
  ws.on("open", () => console.log("Relay WebSocket connected."));
  ws.on("message", raw => {
    commandQueue = commandQueue.then(() => handleMessage(ws, raw)).catch(error => {
      console.error("Command processing failed:", error.message || error);
    });
  });
  ws.on("error", error => {
    console.error("Relay WebSocket error:", error.message || error);
  });
  ws.on("close", (code, reason) => {
    if (activeSocket === ws) activeSocket = null;
    const detail = reason && reason.length ? reason.toString() : "no reason supplied";
    console.log("Relay WebSocket closed. Code:", code, "Reason:", detail);
    scheduleReconnect();
  });
}

assertConfig();
console.log("Yaahlan Phone Bridge starting. Local stop: create " + STOP_FILE + " or press Ctrl+C.");
process.on("SIGINT", () => {
  stopped = true;
  if (reconnectTimer) clearTimeout(reconnectTimer);
  activeSocket?.close(1000, "local stop");
  process.exit(0);
});
process.on("SIGTERM", () => {
  stopped = true;
  if (reconnectTimer) clearTimeout(reconnectTimer);
  activeSocket?.close(1000, "local stop");
  process.exit(0);
});
connect();
