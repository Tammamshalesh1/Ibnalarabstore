"use strict";

require("dotenv").config();

const http = require("node:http");
const crypto = require("node:crypto");
const express = require("express");
const { Readable } = require("node:stream");
const WebSocket = require("ws");
const { validateCommand, validateDeviceResult, validateOperationResult } = require("./policy.cjs");

const PORT = Number(process.env.PORT || 10000);
const DEVICE_ID = String(process.env.YAH_PHONE_DEVICE_ID || "");
const DEVICE_TOKEN = String(process.env.YAH_PHONE_DEVICE_TOKEN || "");
// The local bridge serializes ADB work. Allow one in-flight command and leave
// room for the worst-case bounded sequence of five 12-second ADB calls.
const MAX_PENDING = 1;
const COMMAND_TIMEOUT_MS = 75000;
const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);

function equalSecret(a, b) {
  const left = Buffer.from(String(a || ""));
  const right = Buffer.from(String(b || ""));
  return left.length >= 32 && left.length === right.length && crypto.timingSafeEqual(left, right);
}
function bearer(req) {
  const value = String(req.headers.authorization || "");
  return value.startsWith("Bearer ") ? value.slice(7) : "";
}

const server = http.createServer(app);
const wss = new WebSocket.Server({ noServer: true, maxPayload: 8 * 1024 * 1024 });
let deviceSocket = null;
const pending = new Map();
let lastCommandAt = 0;

function auditCommand(operation, requestId, outcome, startedAt) {
  const allowed = ["device.status", "screen.capture", "ui.inspect", "ui.tap", "ui.scroll", "nav.back"];
  console.log(JSON.stringify({
    event: "phone_command",
    at: new Date().toISOString(),
    requestId,
    operation: allowed.includes(operation) ? operation : "invalid",
    outcome,
    durationMs: Math.max(0, Date.now() - startedAt)
  }));
}

function dispatchCommand(operation, args) {
  const startedAt = Date.now();
  const requestId = crypto.randomUUID();
  if (!validateCommand(operation, args)) {
    auditCommand(operation, requestId, "rejected_invalid", startedAt);
    return Promise.reject(Object.assign(new Error("operation_not_allowed_or_invalid_arguments"), { status: 400 }));
  }
  const targetSocket = deviceSocket;
  if (!targetSocket || targetSocket.readyState !== WebSocket.OPEN) {
    auditCommand(operation, requestId, "device_offline", startedAt);
    return Promise.reject(Object.assign(new Error("device_offline"), { status: 503 }));
  }
  if (pending.size >= MAX_PENDING) {
    auditCommand(operation, requestId, "overloaded", startedAt);
    return Promise.reject(Object.assign(new Error("too_many_pending_commands"), { status: 429 }));
  }
  const now = Date.now();
  if (now - lastCommandAt < 350) {
    auditCommand(operation, requestId, "rate_limited", startedAt);
    return Promise.reject(Object.assign(new Error("rate_limited"), { status: 429 }));
  }
  lastCommandAt = now;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      const item = pending.get(requestId);
      if (!item) return;
      pending.delete(requestId);
      auditCommand(operation, requestId, "timeout", startedAt);
      reject(Object.assign(new Error("device_command_timeout"), { status: 504 }));
    }, COMMAND_TIMEOUT_MS);
    pending.set(requestId, { resolve, reject, timer, socket: targetSocket, operation, startedAt });
    try {
      targetSocket.send(JSON.stringify({ type: "command", requestId, operation, args }), error => {
        if (!error) return;
        const item = pending.get(requestId);
        if (!item) return;
        clearTimeout(item.timer);
        pending.delete(requestId);
        auditCommand(operation, requestId, "send_failed", startedAt);
        reject(Object.assign(new Error("device_send_failed"), { status: 503 }));
      });
    } catch {
      clearTimeout(timer);
      pending.delete(requestId);
      auditCommand(operation, requestId, "send_failed", startedAt);
      reject(Object.assign(new Error("device_send_failed"), { status: 503 }));
    }
  });
}

app.get("/healthz", (_req, res) => res.status(200).json({ ok: true }));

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
        auditCommand(item.operation, msg.requestId, "invalid_device_result", item.startedAt);
        item.reject(Object.assign(new Error("invalid_device_result_payload"), { status: 502 }));
      } else {
        auditCommand(item.operation, msg.requestId, "success", item.startedAt);
        item.resolve(msg.data);
      }
    } else {
      auditCommand(item.operation, msg.requestId, "device_error", item.startedAt);
      item.reject(Object.assign(new Error(msg.error), { status: 502 }));
    }
  });
  ws.on("close", () => {
    if (deviceSocket === ws) deviceSocket = null;
    // Fail only commands that were actually sent over this socket.
    for (const [id, item] of pending) {
      if (item.socket !== ws) continue;
      clearTimeout(item.timer);
      pending.delete(id);
      auditCommand(item.operation, id, "device_disconnected", item.startedAt);
      item.reject(Object.assign(new Error("device_disconnected"), { status: 503 }));
    }
  });
  ws.on("error", () => {
    // The close handler owns pending-request cleanup.
  });
});

function htmlEscape(value) {
  return String(value || "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;"
  })[char]);
}

function pageResponse(res, title, body, script) {
  const nonce = crypto.randomBytes(18).toString("base64");
  const html = "<!doctype html><html lang=\"ar\" dir=\"rtl\"><head><meta charset=\"utf-8\">" +
    "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">" +
    "<title>" + htmlEscape(title) + "</title>" +
    "<style>body{font-family:system-ui,sans-serif;max-width:620px;margin:12vh auto;padding:24px;background:#101010;color:#f5f5f5}" +
    "main{border:1px solid #444;border-radius:14px;padding:24px}button{padding:12px 18px;margin:8px;border:0;border-radius:8px;font-size:16px;cursor:pointer}" +
    ".primary{background:#d5ad55;color:#111}.secondary{background:#444;color:#fff}code{overflow-wrap:anywhere}</style></head><body><main>" +
    body + "</main><script nonce=\"" + nonce + "\">" + script + "</script></body></html>";
  res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-" + nonce + "'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.type("html").send(html);
}

function startMcpEndpoint() {
  return Promise.all([
    import("./auth.mjs"),
    import("better-auth/node"),
    import("@better-auth/mcp"),
    import("@modelcontextprotocol/server"),
    import("@modelcontextprotocol/express"),
    import("zod")
  ]).then(async ([authModule, authNode, betterAuthMcp, mcpSdk, expressMcp, zod]) => {
    const {
      auth,
      resource,
      firestore,
      namedDefaultFirestore,
      firebaseProjectId,
      firebaseServiceAccountProjectMatch
    } = authModule.initializeBridgeAuth();

    // Read-only probes distinguish the standard "(default)" database from
    // the separately named "default" database. No documents are created or read.
    const databaseProbes = [
      { databaseId: "(default)", client: firestore },
      { databaseId: "default", client: namedDefaultFirestore }
    ];
    await Promise.all(databaseProbes.map(async ({ databaseId, client }) => {
      try {
        const probe = await client.collection("__yaahlan_bridge_health__").limit(1).get();
        console.log(JSON.stringify({
          event: "firestore_preflight",
          status: "ok",
          firebaseProjectId,
          databaseId,
          firebaseServiceAccountProjectMatch,
          probeDocumentCount: probe.size,
          at: new Date().toISOString()
        }));
      } catch (error) {
        console.error(JSON.stringify({
          event: "firestore_preflight",
          status: "failed",
          firebaseProjectId,
          databaseId,
          firebaseServiceAccountProjectMatch,
          errorCode: String(error && error.code || "unknown").slice(0, 80),
          errorName: String(error && error.name || "Error").slice(0, 80),
          at: new Date().toISOString()
        }));
      }
    }));

    const authHandler = authNode.toNodeHandler(auth);

    // Trace the complete OAuth browser round-trip BEFORE Better Auth's catch-all
    // handler. Never record query strings, request bodies, cookies, OAuth codes,
    // state, tokens, authorization headers, or redirect locations.
    app.use((req, res, next) => {
      const path = req.path;
      const isOAuthPath =
        path === "/" ||
        path === "/sign-in" ||
        path === "/consent" ||
        path === "/consent/decision" ||
        path === "/oauth-reauth-complete" ||
        path.startsWith("/api/auth/") ||
        path.startsWith("/oauth2/") ||
        path.startsWith("/.well-known/");
      if (!isOAuthPath) return next();

      const traceId = crypto.randomUUID();
      const startedAt = Date.now();
      const cookieHeader = typeof req.headers.cookie === "string" ? req.headers.cookie : "";
      const hasBetterAuthSessionCookie =
        /(?:^|;\s*)(?:__Secure-)?better-auth\.session_token=/i.test(cookieHeader);
      const route =
        path === "/api/auth/sign-in/social" ? "social_sign_in" :
        path === "/api/auth/callback/google" ? "google_callback" :
        path === "/api/auth/oauth2/continue" ? "oauth_continue" :
        path === "/oauth2/authorize" ? "oauth_authorize" :
        path === "/consent" ? "consent_page" :
        path === "/consent/decision" ? "consent_decision" :
        path === "/oauth-reauth-complete" ? "owner_reauth_complete" :
        path === "/sign-in" ? "sign_in_page" :
        path === "/" ? "root_callback" :
        path.startsWith("/.well-known/") ? "oauth_discovery" :
        "better_auth_endpoint";

      console.log(JSON.stringify({
        event: "oauth_http_request",
        traceId,
        route,
        method: req.method,
        path,
        hasCookieHeader: Boolean(cookieHeader),
        hasBetterAuthSessionCookie,
        at: new Date().toISOString()
      }));

      res.on("finish", () => {
        const setCookie = res.getHeader("set-cookie");
        const setCookieValues = Array.isArray(setCookie) ? setCookie : (setCookie ? [setCookie] : []);
        const issuedBetterAuthSessionCookie = setCookieValues.some(value =>
          /^(?:__Secure-)?better-auth\.session_token=/i.test(String(value))
        );
        console.log(JSON.stringify({
          event: "oauth_http_response",
          traceId,
          route,
          method: req.method,
          path,
          status: res.statusCode,
          issuedBetterAuthSessionCookie,
          durationMs: Math.max(0, Date.now() - startedAt),
          at: new Date().toISOString()
        }));
      });
      next();
    });

    // Better Auth must receive the raw request stream before express.json().
    // The tracing middleware above intentionally runs first so these routes
    // are observable without consuming or modifying their request bodies.
    app.all("/api/auth/*", authHandler);
    app.all(/^\/\.well-known\/.*/, authHandler);

    app.get("/", (_req, res) => {
      pageResponse(
        res,
        "وسيط يا أهلا للهاتف",
        "<h1>وسيط يا أهلا للهاتف</h1><p>وصلت إلى الصفحة الرئيسية للجسر. يمكنك الآن متابعة إعداد ربط الهاتف.</p><p><a href=\"/sign-in\">فتح تسجيل الدخول</a></p>",
        ""
      );
    });

    // Google returns here after re-authentication. Continue the original signed
    // OAuth authorization request instead of dropping it at the generic home page.
    app.get("/oauth-reauth-complete", async (req, res) => {
      const log = (event, details = {}) => console.log(JSON.stringify({
        event: "oauth_owner_reauth_" + event,
        at: new Date().toISOString(),
        ...details,
      }));
      try {
        // The signed authorization query is carried as this route's oauth_query
        // parameter. Reconstruct it as the original query before verification.
        const carriedQuery = req.query && req.query.oauth_query;
        if (typeof carriedQuery !== "string" || !carriedQuery || carriedQuery.length > 12000) {
          log("missing_signed_query");
          return res.status(400).type("text").send("طلب التفويض الأصلي مفقود أو غير صالح. أعد بدء الربط من ChatGPT.");
        }
        const origin = req.protocol + "://" + req.get("host");
        const verified = await authModule.verifyConsentQuery(auth, origin + "/?" + carriedQuery);
        if (!verified) {
          log("signed_query_rejected");
          return res.status(400).type("text").send("انتهت صلاحية طلب التفويض الأصلي أو تعذر التحقق من توقيعه. أعد بدء الربط من ChatGPT.");
        }
        log("signed_query_verified");

        const headers = new Headers();
        for (const [name, value] of Object.entries(req.headers)) {
          if (typeof value === "string") headers.set(name, value);
          else if (Array.isArray(value)) headers.set(name, value.join(", "));
        }
        const session = await auth.api.getSession({ headers });
        const allowedEmail = String(process.env.GOOGLE_ALLOWED_EMAIL || "").trim().toLowerCase();
        const signedInEmail = String(session && session.user && session.user.email || "").trim().toLowerCase();
        if (!session || !session.user || signedInEmail !== allowedEmail) {
          log("owner_session_rejected", { hasSession: Boolean(session), hasUser: Boolean(session && session.user) });
          return res.status(403).type("text").send("لم تثبت جلسة حساب المالك بعد العودة من Google. أعد تأكيد حساب المالك.");
        }
        log("owner_session_verified");

        // Resume the exact signed authorization request on the server. This
        // avoids losing the query or depending on a second browser-side fetch.
        const result = await auth.api.oauth2Continue({
          body: { postLogin: true, oauth_query: verified.toString() },
          headers,
        });
        if (!result || result.redirect !== true || typeof result.url !== "string") {
          throw new Error("لم يُرجع خادم OAuth عنوان متابعة صالحاً.");
        }
        const next = new URL(result.url, origin);
        const isLoopback = ["127.0.0.1", "localhost", "[::1]"].includes(next.hostname);
        if (next.protocol !== "https:" && !(next.protocol === "http:" && isLoopback)) {
          throw new Error("رفض عنوان متابعة OAuth غير آمن.");
        }
        log("authorization_resumed", {
          protocol: next.protocol,
          hostname: next.hostname,
          port: next.port || null,
          pathname: next.pathname,
          isLoopback,
          status: 303,
        });
        return res.redirect(303, next.href);
      } catch (error) {
        const message = String(error && error.message || "تعذر استكمال طلب التفويض.");
        log("failed", { errorName: String(error && error.name || "Error").slice(0, 80) });
        return res.status(400).type("text").send("تمت العودة من Google، لكن تعذر استكمال ربط ChatGPT: " + htmlEscape(message.slice(0, 240)));
      }
    });

    app.get("/sign-in", async (req, res) => {
      let session = null;
      try {
        const headers = new Headers();
        for (const [name, value] of Object.entries(req.headers)) {
          if (typeof value === "string") headers.set(name, value);
          else if (Array.isArray(value)) headers.set(name, value.join(", "));
        }
        session = await auth.api.getSession({ headers });
      } catch {
        session = null;
      }

      let signedOAuthRequest = null;
      try {
        const requestUrl = req.protocol + "://" + req.get("host") + req.originalUrl;
        signedOAuthRequest = await authModule.verifyConsentQuery(auth, requestUrl);
      } catch {
        signedOAuthRequest = null;
      }

      console.log(JSON.stringify({
        event: "oauth_sign_in_page_state",
        hasSession: Boolean(session && session.user),
        hasSignedOAuthRequest: Boolean(signedOAuthRequest),
        hasBetterAuthSessionCookie: /(?:^|;\\s*)(?:__Secure-)?better-auth\\.session_token=/i.test(String(req.headers.cookie || "")),
        at: new Date().toISOString()
      }));

      // A fresh OAuth login request can require re-authentication even when
      // the owner already has a bridge session. Never strand that request on
      // the generic "already signed in" page: ask Google to verify the owner
      // again and pass the verified signed query through the social callback.
      if (session && session.user && signedOAuthRequest) {
        const oauthQueryLiteral = JSON.stringify(signedOAuthRequest.toString())
          .replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");
        const script = [
          'const button = document.getElementById("google-sign-in");',
          'button.addEventListener("click", async () => {',
          '  button.disabled = true;',
          '  document.getElementById("status").textContent = "جارٍ تأكيد هوية المالك عبر Google...";',
          '  try {',
          '    const response = await fetch("/api/auth/sign-in/social", { method: "POST", headers: { "content-type": "application/json" }, credentials: "same-origin", body: JSON.stringify({ provider: "google", callbackURL: "/oauth-reauth-complete?oauth_query=" + encodeURIComponent(' + oauthQueryLiteral + '), oauth_query: ' + oauthQueryLiteral + ' }) });',
          '    const result = await response.json();',
          '    if (!response.ok || !result.url) throw new Error("تعذر بدء تأكيد الهوية عبر Google.");',
          '    location.assign(result.url);',
          '  } catch (error) {',
          '    document.getElementById("status").textContent = error.message || "فشل تأكيد الهوية.";',
          '    button.disabled = false;',
          '  }',
          '});'
        ].join("\n");
        pageResponse(
          res,
          "تأكيد هوية مالك وسيط الهاتف",
          "<h1>طلب تسجيل دخول جديد إلى وسيط الهاتف</h1><p>الحساب الحالي: <strong>" + htmlEscape(session.user.email || "حساب المالك") + "</strong></p><p>يلزم تأكيد هوية المالك عبر Google لإكمال طلب التفويض القادم من ChatGPT.</p><button id=\"google-sign-in\" class=\"primary\">تأكيد الهوية والمتابعة</button><p id=\"status\" role=\"status\"></p>",
          script
        );
        return;
      }

      if (session && session.user) {
        const script = [
          'document.getElementById("sign-out").addEventListener("click", async () => {',
          '  const button = document.getElementById("sign-out");',
          '  button.disabled = true;',
          '  document.getElementById("status").textContent = "جارٍ تسجيل الخروج...";',
          '  try {',
          '    const response = await fetch("/api/auth/sign-out", { method: "POST", credentials: "same-origin" });',
          '    if (!response.ok) throw new Error("تعذر تسجيل الخروج. حاول مرة أخرى.");',
          '    location.replace("/sign-in");',
          '  } catch (error) {',
          '    document.getElementById("status").textContent = error.message || "فشل تسجيل الخروج.";',
          '    button.disabled = false;',
          '  }',
          '});'
        ].join("\n");
        pageResponse(
          res,
          "حساب مالك الجسر",
          "<h1>تم تسجيل دخول المالك</h1><p>الجلسة الحالية موثّقة لهذا الجسر. يُسمح فقط بحساب Google المصرّح به.</p><button id=\"sign-out\" class=\"secondary\">تسجيل الخروج</button><p id=\"status\" role=\"status\"></p>",
          script
        );
        return;
      }

      const script = [
        'const button = document.getElementById("google-sign-in");',
        'button.addEventListener("click", async () => {',
        '  const params = new URLSearchParams(location.search);',
        '  const signedKeys = new Set(["sig", "ba_param", ...params.getAll("ba_param")]);',
        '  const oauth_query = new URLSearchParams([...params].filter(([key]) => signedKeys.has(key))).toString();',
        '  button.disabled = true;',
        '  document.getElementById("status").textContent = "جارٍ تحويلك إلى Google...";',
        '  try {',
        '    const payload = { provider: "google", callbackURL: "/" };',
        '    if (oauth_query) payload.oauth_query = oauth_query;',
        '    const response = await fetch("/api/auth/sign-in/social", { method: "POST", headers: { "content-type": "application/json" }, credentials: "same-origin", body: JSON.stringify(payload) });',
        '    const result = await response.json();',
        '    if (!response.ok || !result.url) throw new Error("تعذر بدء تسجيل الدخول عبر Google.");',
        '    location.assign(result.url);',
        '  } catch (error) {',
        '    document.getElementById("status").textContent = error.message || "فشل تسجيل الدخول.";',
        '    button.disabled = false;',
        '  }',
        '});'
      ].join("\n");
      pageResponse(res, "تسجيل دخول وسيط الهاتف", "<h1>تسجيل دخول المالك</h1><p>يُسمح فقط بحساب Google المصرّح به لهذا الجسر.</p><button id=\"google-sign-in\" class=\"primary\">المتابعة باستخدام Google</button><p id=\"status\" role=\"status\"></p>", script);
    });

    app.get("/consent", async (req, res) => {
      try {
        const requestUrl = req.protocol + "://" + req.get("host") + req.originalUrl;
        const verified = await authModule.verifyConsentQuery(auth, requestUrl);
        if (!verified) return res.status(400).type("text").send("طلب تفويض غير صالح أو منتهي الصلاحية.");

        const clientId = verified.get("client_id");
        if (!clientId) return res.status(400).type("text").send("معرّف العميل غير موجود في طلب التفويض.");
        const requestHeaders = new Headers();
        for (const [name, value] of Object.entries(req.headers)) {
          if (typeof value === "string") requestHeaders.set(name, value);
          else if (Array.isArray(value)) requestHeaders.set(name, value.join(", "));
        }
        const client = await auth.api.getOAuthClientPublic({
          query: { client_id: clientId },
          headers: requestHeaders
        });
        const redirectUri = verified.get("redirect_uri") || "غير محدد";
        let redirectTarget = redirectUri;
        try {
          const parsedRedirect = new URL(redirectUri);
          redirectTarget = parsedRedirect.host || parsedRedirect.protocol;
        } catch {}
        const scopes = (verified.get("scope") || "").split(/\s+/).filter(Boolean);
        const scopeHtml = scopes.length
          ? "<ul>" + scopes.map(scope => "<li><code>" + htmlEscape(scope) + "</code></li>").join("") + "</ul>"
          : "<p>لم تُطلب صلاحيات محددة.</p>";
        const oauthQueryLiteral = JSON.stringify(verified.toString()).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");
        const body = "<h1>مراجعة صلاحيات الوصول</h1>" +
          "<p>الاسم الذي يعلنه التطبيق (غير موثّق): <strong>" + htmlEscape(client.name || "غير محدد") + "</strong></p>" +
          "<p>موقع التطبيق الذي يعلنه (غير موثّق): <code>" + htmlEscape(client.uri || "غير محدد") + "</code></p>" +
          "<p>معرّف العميل: <code>" + htmlEscape(clientId) + "</code></p>" +
          "<p>مضيف إعادة التوجيه: <code>" + htmlEscape(redirectTarget) + "</code></p>" +
          "<p>عنوان إعادة التوجيه الكامل: <code>" + htmlEscape(redirectUri) + "</code></p>" +
          "<p>الصلاحيات المطلوبة:</p>" + scopeHtml +
          "<p>لن تُمنح أي صلاحية قبل موافقتك الصريحة.</p>" +
          "<form method=\"post\" action=\"/consent/decision\">" +
          "<input type=\"hidden\" name=\"oauth_query\" value=\"" + htmlEscape(verified.toString()) + "\">" +
          "<button type=\"submit\" name=\"accept\" value=\"true\" class=\"primary\">موافقة</button>" +
          "<button type=\"submit\" name=\"accept\" value=\"false\" class=\"secondary\">رفض</button></form>"; 
        pageResponse(res, "موافقة الوصول إلى الهاتف", body, "");
      } catch {
        res.status(400).type("text").send("تعذر التحقق من طلب التفويض.");
      }
    });

    // Complete consent on the server and issue a real browser redirect.
    // This avoids a client-side fetch/redirect handoff that can leave the consent
    // page spinning when the OAuth callback is a loopback URL.
    app.post("/consent/decision", express.urlencoded({ extended: false, limit: "16kb" }), async (req, res) => {
      try {
        const accept = req.body && req.body.accept === "true";
        const oauth_query = String((req.body && req.body.oauth_query) || "");
        if (!oauth_query || oauth_query.length > 12000 ||
            !(req.body.accept === "true" || req.body.accept === "false")) {
          return res.status(400).type("text").send("طلب الموافقة غير مكتمل أو غير صالح. أعد فتح شاشة الربط من ChatGPT.");
        }

        const headers = new Headers();
        for (const [name, value] of Object.entries(req.headers)) {
          if (typeof value === "string") headers.set(name, value);
          else if (Array.isArray(value)) headers.set(name, value.join(", "));
        }

        const result = await auth.api.oauth2Consent({
          body: { accept, oauth_query },
          headers
        });
        if (!result || result.redirect !== true || typeof result.url !== "string") {
          throw new Error("لم يُرجع خادم التفويض عنوان متابعة صالحاً.");
        }

        const next = new URL(result.url, req.protocol + "://" + req.get("host"));
        const isLoopback = ["127.0.0.1", "localhost", "[::1]"].includes(next.hostname);
        if (next.protocol !== "https:" && !(next.protocol === "http:" && isLoopback)) {
          throw new Error("رفض عنوان متابعة غير آمن.");
        }
        // Record only the redirect destination components needed to diagnose
        // OAuth handoff. Never log query strings, fragments, codes, or state.
        console.log(JSON.stringify({
          event: "oauth_consent_redirect",
          protocol: next.protocol,
          hostname: next.hostname,
          port: next.port || null,
          pathname: next.pathname,
          isLoopback,
          status: 303,
          at: new Date().toISOString()
        }));
        return res.redirect(303, next.href);
      } catch (error) {
        const message = String(error && error.message || "تعذر إكمال الموافقة.");
        console.error("OAuth consent decision failed:", message.slice(0, 300));
        return pageResponse(
          res,
          "تعذر إكمال الموافقة",
          "<h1>تعذر إكمال الموافقة</h1><p role=\"alert\">" + htmlEscape(message) + "</p><p>أعد فتح الربط من ChatGPT وحاول مرة أخرى.</p>",
          ""
        );
      }
    });

    app.use(express.json({ limit: "64kb", strict: true }));

    const allowedHosts = String(process.env.MCP_ALLOWED_HOSTS || "").split(",").map(x => x.trim()).filter(Boolean);
    if (!allowedHosts.length) throw new Error("MCP_ALLOWED_HOSTS must contain the exact relay hostname(s).");
    app.use("/mcp", expressMcp.hostHeaderValidation(allowedHosts));

    const { requireMcpAuth } = betterAuthMcp;
    const { createMcpHandler, McpServer } = mcpSdk;
    const z = zod.z;
    const mcpHandler = createMcpHandler(() => {
      const mcpServer = new McpServer({ name: "yaahlan-secure-phone-bridge", version: "1.0.0" });

      mcpServer.registerTool("phone_status", {
        description: "Read connection status for the single paired Android phone.",
        inputSchema: z.object({})
      }, async () => ({ content: [{ type: "text", text: JSON.stringify(await dispatchCommand("device.status", {})) }] }));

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
      }, async () => ({ content: [{ type: "text", text: JSON.stringify(await dispatchCommand("ui.inspect", {})) }] }));

      mcpServer.registerTool("tap_phone_ui_node", {
        description: "Tap only a clickable enabled node from a recent inspect_phone_ui result. Returns a fresh verification snapshot.",
        inputSchema: {
          snapshotId: z.string().min(1).max(80),
          nodeId: z.string().min(1).max(100)
        }
      }, async args => ({ content: [{ type: "text", text: JSON.stringify(await dispatchCommand("ui.tap", args)) }] }));

      mcpServer.registerTool("scroll_phone_ui_node", {
        description: "Scroll only a scrollable enabled node from a recent inspect_phone_ui result, in one of the four cardinal directions.",
        inputSchema: {
          snapshotId: z.string().min(1).max(80),
          nodeId: z.string().min(1).max(100),
          direction: z.enum(["up", "down", "left", "right"])
        }
      }, async args => ({ content: [{ type: "text", text: JSON.stringify(await dispatchCommand("ui.scroll", args)) }] }));

      mcpServer.registerTool("phone_back", {
        description: "Send Android Back and return a fresh verification snapshot.",
        inputSchema: z.object({})
      }, async () => ({ content: [{ type: "text", text: JSON.stringify(await dispatchCommand("nav.back", {})) }] }));

      return mcpServer;
    }, { legacy: "reject" });

    const protectedMcpHandler = requireMcpAuth(
      auth,
      request => mcpHandler.fetch(request),
      { resource, requiredScopes: ["phone:control"] }
    );

    app.post("/mcp", async (req, res) => {
      try {
        const headers = new Headers();
        for (const [name, value] of Object.entries(req.headers)) {
          if (["host", "content-length", "transfer-encoding", "connection"].includes(name)) continue;
          if (typeof value === "string") headers.set(name, value);
          else if (Array.isArray(value)) headers.set(name, value.join(", "));
        }
        const requestUrl = new URL(req.originalUrl, req.protocol + "://" + req.get("host"));
        const request = new Request(requestUrl, {
          method: "POST",
          headers,
          body: JSON.stringify(req.body || {})
        });
        const response = await protectedMcpHandler(request);
        res.status(response.status);
        response.headers.forEach((value, name) => res.setHeader(name, value));
        if (!response.body) return res.end();
        Readable.fromWeb(response.body).pipe(res);
      } catch {
        if (!res.headersSent) res.status(500).json({ error: "mcp_request_failed" });
        else res.end();
      }
    });
    app.all("/mcp", (_req, res) => res.sendStatus(405));
  });
}

async function start() {
  if (!/^[0-9a-f-]{36}$/i.test(DEVICE_ID) ||
      DEVICE_TOKEN.length < 32) {
    throw new Error("A UUID device ID and a 32+ character device-only secret are required; refusing to start.");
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
