"use strict";

const http = require("node:http");
const crypto = require("node:crypto");
const express = require("express");
const WebSocket = require("ws");

const PORT = Number(process.env.PORT || 10000);
const DEVICE_ID = String(process.env.YAH_PHONE_DEVICE_ID || "");
const DEVICE_TOKEN = String(process.env.YAH_PHONE_DEVICE_TOKEN || "");
const PLUGIN_TOKEN = String(process.env.YAH_PHONE_PLUGIN_TOKEN || "");
const MAX_PENDING = 4;
const COMMAND_TIMEOUT_MS = 15000;
const allowed = new Set(["device.status", "screen.capture", "ui.inspect", "ui.tap", "ui.scroll", "nav.back"]);
const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "7mb", strict: true }));

function equalSecret(a, b) {
  const left = Buffer.from(String(a || ""));
  const right = Buffer.from(String(b || ""));
  return left.length > 0 && left.length === right.length && crypto.timingSafeEqual(left, right);
}
function bearer(req) {
  const value = String(req.headers.authorization || "");
  return value.startsWith("Bearer ") ? value.slice(7) : "";
}
function pluginAuth(req, res, next) {
  if (!equalSecret(bearer(req), PLUGIN_TOKEN)) return res.status(401).json({ error: "unauthorized" });
  next();
}
function validArgs(operation, args) {
  if (!args || typeof args !== "object" || Array.isArray(args)) return false;
  if (operation === "ui.tap" || operation === "ui.scroll") {
    if (typeof args.snapshotId !== "string" || typeof args.nodeId !== "string") return false;
  }
  if (operation === "ui.scroll" && !["up", "down", "left", "right"].includes(args.direction)) return false;
  return Object.keys(args).every(key =>
    (operation === "ui.tap" || operation === "ui.scroll") && ["snapshotId", "nodeId", "direction"].includes(key)
  );
}

const server = http.createServer(app);
const wss = new WebSocket.Server({ noServer: true, maxPayload: 8 * 1024 * 1024 });
let deviceSocket = null;
const pending = new Map();
let lastCommandAt = 0;

app.get("/healthz", (_req, res) => res.status(200).json({ ok: true, deviceConnected: Boolean(deviceSocket && deviceSocket.readyState === WebSocket.OPEN) }));
app.post("/v1/device/commands", pluginAuth, async (req, res) => {
  const { operation, args = {} } = req.body || {};
  if (!allowed.has(operation) || !validArgs(operation, args)) return res.status(400).json({ error: "operation_not_allowed_or_invalid_arguments" });
  if (!deviceSocket || deviceSocket.readyState !== WebSocket.OPEN) return res.status(503).json({ error: "device_offline" });
  if (pending.size >= MAX_PENDING) return res.status(429).json({ error: "too_many_pending_commands" });
  const now = Date.now();
  if (now - lastCommandAt < 350) return res.status(429).json({ error: "rate_limited" });
  lastCommandAt = now;
  const requestId = crypto.randomUUID();
  const timer = setTimeout(() => {
    const item = pending.get(requestId);
    if (!item) return;
    pending.delete(requestId);
    item.res.status(504).json({ error: "device_command_timeout" });
  }, COMMAND_TIMEOUT_MS);
  pending.set(requestId, { res, timer });
  deviceSocket.send(JSON.stringify({ type: "command", requestId, operation, args }));
});
server.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname !== "/v1/device/connect" ||
      url.search.length > 0 ||
      req.headers["x-yaahlan-device-id"] !== DEVICE_ID ||
      !equalSecret(bearer(req), DEVICE_TOKEN)) {
    socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, ws => wss.emit("connection", ws));
});
wss.on("connection", ws => {
  if (deviceSocket && deviceSocket.readyState === WebSocket.OPEN) deviceSocket.close(4001, "replaced by a new authenticated session");
  deviceSocket = ws;
  ws.on("message", raw => {
    let msg;
    try { msg = JSON.parse(raw.toString("utf8")); } catch { return; }
    if (!msg || msg.type !== "result" || typeof msg.requestId !== "string") return;
    const item = pending.get(msg.requestId);
    if (!item) return;
    clearTimeout(item.timer);
    pending.delete(msg.requestId);
    if (msg.ok === true) item.res.status(200).json({ ok: true, data: msg.data });
    else item.res.status(502).json({ ok: false, error: String(msg.error || "device_operation_failed").slice(0, 240) });
  });
  ws.on("close", () => {
    if (deviceSocket === ws) deviceSocket = null;
    for (const [id, item] of pending) {
      clearTimeout(item.timer);
      pending.delete(id);
      if (!item.res.headersSent) item.res.status(503).json({ error: "device_disconnected" });
    }
  });
});
server.listen(PORT, "0.0.0.0", () => {
  if (!DEVICE_ID || DEVICE_TOKEN.length < 32 || PLUGIN_TOKEN.length < 32) {
    console.error("Missing required relay secrets or device ID; refusing to accept commands.");
    server.close(() => process.exit(1));
    return;
  }
  console.log("Yaahlan Phone Bridge relay listening on port " + PORT);
});
