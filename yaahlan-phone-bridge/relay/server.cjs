"use strict";

require("dotenv").config();

const http = require("node:http");
const crypto = require("node:crypto");
const express = require("express");
const WebSocket = require("ws");
const { validateCommand, validateDeviceResult, validateOperationResult } = require("./policy.cjs");

const PORT = Number(process.env.PORT || 10000);
const DEVICE_ID = String(process.env.YAH_PHONE_DEVICE_ID || "");
const DEVICE_TOKEN = String(process.env.YAH_PHONE_DEVICE_TOKEN || "");
const PLUGIN_TOKEN = String(process.env.YAH_PHONE_PLUGIN_TOKEN || "");
const MAX_PENDING = 4;
const COMMAND_TIMEOUT_MS = 15000;
const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "64kb", strict: true }));

function equalSecret(a, b) {
  const left = Buffer.from(String(a || ""));
  const right = Buffer.from(String(b || ""));
  return left.length >= 32 && left.length === right.length && crypto.timingSafeEqual(left, right);
}
function bearer(req) {
  const value = String(req.headers.authorization || "");
  return value.startsWith("Bearer ") ? value.slice(7) : "";
}
function pluginAuth(req, res, next) {
  if (!equalSecret(bearer(req), PLUGIN_TOKEN)) return res.status(401).json({ error: "unauthorized" });
  next();
}

const server = http.createServer(app);
const wss = new WebSocket.Server({ noServer: true, maxPayload: 8 * 1024 * 1024 });
let deviceSocket = null;
const pending = new Map();
let lastCommandAt = 0;

function dispatchCommand(operation, args) {
  if (!validateCommand(operation, args)) {
    return Promise.reject(Object.assign(new Error("operation_not_allowed_or_invalid_arguments"), { status: 400 }));
  }
  const targetSocket = deviceSocket;
  if (!targetSocket || targetSocket.readyState !== WebSocket.OPEN) {
    return Promise.reject(Object.assign(new Error("device_offline"), { status: 503 }));
  }
  if (pending.size >= MAX_PENDING) {
    return Promise.reject(Object.assign(new Error("too_many_pending_commands"), { status: 429 }));
  }
  const now = Date.now();
  if (now - lastCommandAt < 350) {
    return Promise.reject(Object.assign(new Error("rate_limited"), { status: 429 }));
  }
  lastCommandAt = now;
  const requestId = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      const item = pending.get(requestId);
      if (!item) return;
      pending.delete(requestId);
      reject(Object.assign(new Error("device_command_timeout"), { status: 504 }));
    }, COMMAND_TIMEOUT_MS);
    pending.set(requestId, { resolve, reject, timer, socket: targetSocket, operation });
    try {
      targetSocket.send(JSON.stringify({ type: "command", requestId, operation, args }), error => {
        if (!error) return;
        const item = pending.get(requestId);
        if (!item) return;
        clearTimeout(item.timer);
        pending.delete(requestId);
        reject(Object.assign(new Error("device_send_failed"), { status: 503 }));
      });
    } catch {
      clearTimeout(timer);
      pending.delete(requestId);
      reject(Object.assign(new Error("device_send_failed"), { status: 503 }));
    }
  });
}

app.get("/healthz", (_req, res) => res.status(200).json({
  ok: true,
  deviceConnected: Boolean(deviceSocket && deviceSocket.readyState === WebSocket.OPEN)
}));

app.post("/v1/device/commands", pluginAuth, async (req, res) => {
  const { operation, args = {} } = req.body || {};
  try {
    const data = await dispatchCommand(operation, args);
    if (!res.headersSent && !res.writableEnded) res.status(200).json({ ok: true, data });
  } catch (error) {
    const status = Number(error.status) || 502;
    if (!res.headersSent && !res.writableEnded) res.status(status).json({ ok: false, error: String(error.message || "device_operation_failed").slice(0, 240) });
  }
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
  const previous = deviceSocket;
  deviceSocket = ws;
  if (previous && previous !== ws && previous.readyState === WebSocket.OPEN) {
    previous.close(4001, "replaced by a new authenticated session");
  }
  ws.on("message", raw => {
    let msg;
    try { msg = JSON.parse(raw.toString("utf8")); } catch { return; }
    if (!validateDeviceResult(msg)) return;
    const item = pending.get(msg.requestId);
    if (!item) return;
    clearTimeout(item.timer);
    pending.delete(msg.requestId);
    if (msg.ok === true) {
      if (!validateOperationResult(item.operation, msg.data)) {
        item.reject(Object.assign(new Error("invalid_device_result_payload"), { status: 502 }));
      } else {
        item.resolve(msg.data);
      }
    } else item.reject(Object.assign(new Error(msg.error), { status: 502 }));
  });
  ws.on("close", () => {
    if (deviceSocket === ws) deviceSocket = null;
    // Fail only commands that were actually sent over this socket.
    for (const [id, item] of pending) {
      if (item.socket !== ws) continue;
      clearTimeout(item.timer);
      pending.delete(id);
      item.reject(Object.assign(new Error("device_disconnected"), { status: 503 }));
    }
  });
  ws.on("error", () => {
    // The close handler owns pending-request cleanup.
  });
});

function startMcpEndpoint() {
  // Loaded lazily so the REST relay remains independently testable.
  return Promise.all([
    import("@modelcontextprotocol/server"),
    import("@modelcontextprotocol/node"),
    import("@modelcontextprotocol/express"),
    import("zod")
  ]).then(([mcp, nodeMcp, expressMcp, zod]) => {
    const { McpServer } = mcp;
    const { NodeStreamableHTTPServerTransport } = nodeMcp;
    const { hostHeaderValidation } = expressMcp;
    const z = zod.z;
    const allowedHosts = String(process.env.MCP_ALLOWED_HOSTS || "").split(",").map(x => x.trim()).filter(Boolean);
    if (!allowedHosts.length) throw new Error("MCP_ALLOWED_HOSTS must contain the exact relay hostname(s).");
    app.use("/mcp", hostHeaderValidation(allowedHosts));

    app.post("/mcp", pluginAuth, async (req, res) => {
      const mcpServer = new McpServer({ name: "yaahlan-secure-phone-bridge", version: "0.1.0" });
      const transport = new NodeStreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      const textResult = value => ({ content: [{ type: "text", text: JSON.stringify(value) }] });

      mcpServer.registerTool("phone_status", {
        description: "Read connection status for the single paired Android phone.",
        inputSchema: z.object({})
      }, async () => textResult(await dispatchCommand("device.status", {})));

      mcpServer.registerTool("capture_phone_screen", {
        description: "Capture the paired Android phone screen as a PNG image.",
        inputSchema: z.object({})
      }, async () => {
        const result = await dispatchCommand("screen.capture", {});
        return { content: [{ type: "image", data: result.imageBase64, mimeType: "image/png" }] };
      });

      mcpServer.registerTool("inspect_phone_ui", {
        description: "Read the current Android accessibility UI tree and return short-lived node IDs for safe interaction.",
        inputSchema: z.object({})
      }, async () => textResult(await dispatchCommand("ui.inspect", {})));

      mcpServer.registerTool("tap_phone_ui_node", {
        description: "Tap only a clickable enabled node from a recent inspect_phone_ui result. Returns a fresh verification snapshot.",
        inputSchema: {
          snapshotId: z.string().min(1).max(80),
          nodeId: z.string().min(1).max(100)
        }
      }, async args => textResult(await dispatchCommand("ui.tap", args)));

      mcpServer.registerTool("scroll_phone_ui_node", {
        description: "Scroll only a scrollable enabled node from a recent inspect_phone_ui result, in one of the four cardinal directions.",
        inputSchema: {
          snapshotId: z.string().min(1).max(80),
          nodeId: z.string().min(1).max(100),
          direction: z.enum(["up", "down", "left", "right"])
        }
      }, async args => textResult(await dispatchCommand("ui.scroll", args)));

      mcpServer.registerTool("phone_back", {
        description: "Send Android Back and return a fresh verification snapshot.",
        inputSchema: z.object({})
      }, async () => textResult(await dispatchCommand("nav.back", {})));

      try {
        await mcpServer.connect(transport);
        await transport.handleRequest(req, res, req.body);
      } catch (error) {
        if (!res.headersSent) res.status(500).json({ error: "mcp_request_failed" });
      } finally {
        // Stateless requests do not retain per-client session state.
        if (res.writableEnded) {
          await Promise.resolve(transport.close()).catch(() => {});
          await Promise.resolve(mcpServer.close()).catch(() => {});
        } else {
          res.once("close", () => {
            Promise.resolve(transport.close()).catch(() => {});
            Promise.resolve(mcpServer.close()).catch(() => {});
          });
        }
      }
    });
  });
}

async function start() {
  if (!/^[0-9a-f-]{36}$/i.test(DEVICE_ID) ||
      DEVICE_TOKEN.length < 32 || PLUGIN_TOKEN.length < 32 ||
      equalSecret(DEVICE_TOKEN, PLUGIN_TOKEN)) {
    throw new Error("A UUID device ID and two distinct 32+ character secrets are required; refusing to start.");
  }
  await startMcpEndpoint();
  server.listen(PORT, "0.0.0.0", () => {
    console.log("Yaahlan Phone Bridge relay and MCP endpoint listening on port " + PORT);
  });
}

start().catch(error => {
  console.error(String(error.message || error));
  process.exitCode = 1;
});
