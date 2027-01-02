const { Telegraf } = require("telegraf");
const express = require("express");
const path = require("path");
const crypto = require("crypto");
const { validateCatalogPayload, catalogValidationIssues } = require("./catalog-validation");
const { buildApprovedCatalogSnapshot } = require("./approved-catalog");
const { SERVICE_ID: YAAHLAN_PHONE_SERVICE_ID, buildYaahlanServiceEntry, validateYaahlanCatalogSettings } = require("./yaahlan-direct-service.cjs");
const { createYaahlanPhoneOrderHandler, registerYaahlanPhoneAgentRoutes } = require("./yaahlan-phone-queue.cjs");
const { normalizeSupplierAvailability, findNewSupplierProducts, findSupplierPriceChanges, selectCheapestDuplicateProducts, selectBestUnitPriceDuplicateProducts, filterProductsToCategories } = require("./catalog-discovery");
const { planApprovedCatalogPriceUpdate, supplierProductId } = require("./catalog-price-monitor");
const { checkPrivateCatalogRead } = require("./github-catalog-read-check.cjs");
const { extractAlayhamBalance, extractAlayhamAccountName } = require("./alayham-balance.cjs");
const { parseSupplierJson } = require("./supplier-json.cjs");
const pricingCorePromise = import("./shared/pricing-core.mjs");
const decimalMathPromise = import("./shared/decimal-math.mjs");
const { planWalletReservation, planOrderSettlement, planSupplierStatusTransition, normalizeSupplierResponseStatus, extractSupplierOrderId, extractSupplierResponseDetails, extractSupplierReplay, classifySupplierRejectionMessage, shouldDispatchSupplierOrder, resolveSupplierPlayerId, isSupplierPlayerIdParam, buildSupplierStatusLookup, buildAlayhamOrderPath, classifyAlayhamApiErrorCode, istanbulDayKey } = require("./order-lifecycle.cjs");
const zlib = require("zlib");
const { Input } = require("telegraf");
const admin = require("firebase-admin");
const { createSendPushToAll } = require("./push-notification-core.cjs");
const { createYaahlanPushOutbox } = require("./yaahlan-push-outbox.cjs");
const { createAdminMessageHandlers } = require("./admin-message-notification-routes.cjs");
const { createPublicStatsStream } = require("./public-stats-stream.cjs");
const { isAllowedStoreMaintenanceOrigin } = require("./store-origin-policy.cjs");
const { DEFAULT_WALLET_DEPOSIT_RATES, normalizeWalletDepositRates } = require("./wallet-deposit.cjs");
const { getFacebookConfig, checkFacebookPage, getLatestFacebookPagePost, getFacebookPostCooldownMs, extractFacebookPostMessage, publishFacebookPagePost, publishFacebookPagePhotos, publishFacebookPageReel, publishFacebookPageVideo, publishFacebookPagePhotoStory, publishFacebookPageVideoStory } = require("./facebook-page.cjs");
const { normalizeFacebookReelVideo } = require("./facebook-reel-video.cjs");
const { exchangeFacebookPageToken } = require("./facebook-token-exchange.cjs");
const { SCHEDULE_INTERVAL_MINUTES, getCurrentScheduleSlot, getNextScheduleSlot, generateUniqueFacebookPost } = require("./facebook-auto-publisher.cjs");
const { startFacebookImagePublisher } = require("./facebook-image-publisher.cjs");

const token = process.env.TELEGRAM_BOT_TOKEN;
const chatId = process.env.TELEGRAM_CHAT_ID;
const serviceAccountText = process.env.FIREBASE_SERVICE_ACCOUNT;
const TARGET_FIREBASE_PROJECT_ID = "ibnalarabstore-d92cf";
const STORE_OWNER_ADMIN_UID = "MSch8kbQtcbJd8bZwZUyMqIahcs2"; // Wallet admin routes must remain bound to the store project.
// The approved private GitHub JSON catalog is the sole source of storefront services.
// Temporarily stop non-essential background Firestore polling while project quota is protected.
const FIRESTORE_BACKGROUND_POLLING_PAUSED = true;
// Keep non-essential Firestore polling paused. API order reconciliation is a separate,
// bounded workload (10 processing orders per 15-minute pass) and is enabled explicitly
// on Render so supplier outcomes do not remain stuck. Unknown outcomes remain reserved
// for an administrator; no new supplier purchase is ever sent by the checker.
const ALAYHAM_ORDER_RECONCILIATION_BATCH_SIZE = 10;
// Reduce Firestore polling pressure: default 15 minutes, never less than 10 minutes.
const pollIntervalMs = Math.max(10 * 60 * 1000, Number(process.env.POLL_INTERVAL_MS || 15 * 60 * 1000));

let db = null;
let firebaseProjectId = null;
if (serviceAccountText) {
  try {
    const serviceAccount = JSON.parse(serviceAccountText);
    firebaseProjectId = String(serviceAccount.project_id || "");
    admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });
    db = admin.firestore();
    console.log("Firebase Admin initialized successfully.");
  } catch (err) {
    console.error("Firebase credentials are missing or invalid:", err.message);
  }
}
const sendPushToAll = createSendPushToAll({ db, admin });
const yaahlanPushOutbox = createYaahlanPushOutbox({ db, admin, logger: console });
const bot = token ? new Telegraf(token) : null;
const app = express();
app.use(express.json({ limit: "1mb" }));

// One server-side Firestore listener feeds all public daily-stats SSE clients.
const publicStatsStream = createPublicStatsStream({ db, logger: console });
publicStatsStream.start();

// Supplier account data is cached in Render memory. Webhook payloads are signals only;
// every displayed balance is re-read from the supplier's authenticated profile API.
const alayhamAccountStreams = new Set();
let alayhamAccountSnapshot = null;
let alayhamAccountRefreshPending = null;
let alayhamAccountLastRefreshAt = 0;

// Serve catalog artwork directly from this Render service, not Firebase Storage/Firestore.
app.use("/store-assets", express.static(path.join(__dirname, "public", "images"), {
  maxAge: "1d",
  index: false,
  dotfiles: "deny"
}));

// Send browser push notifications through the existing Render service and FCM credentials.
// Targeted events read one customer's tokens; explicit admin broadcasts read only
// opted-in push-token documents, never all user profiles.
async function sendPushToUser(uid, payload, eventKey) {
  if (!db || !uid || !eventKey) return { sent: 0, skipped: true };
  const eventId = crypto.createHash("sha256").update(String(eventKey)).digest("hex");
  const eventRef = db.collection("pushNotificationEvents").doc(eventId);
  try {
    await eventRef.create({
      uid: String(uid),
      kind: String(payload.kind || "general"),
      status: "claimed",
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    });
  } catch (err) {
    if (err.code === 6 || String(err.code || "").toLowerCase().includes("already-exists")) {
      return { sent: 0, duplicate: true };
    }
    throw err;
  }

  try {
    const tokenSnapshot = await db.collection("users").doc(String(uid)).collection("pushTokens").get();
    const registrations = tokenSnapshot.docs
      .map(doc => ({ ref: doc.ref, token: String(doc.get("token") || "").trim() }))
      .filter(entry => entry.token.length >= 80 && entry.token.length <= 4096);
    if (!registrations.length) {
      // Do not retain a deduplication marker when the customer has no opted-in
      // devices; a later retry after enabling notifications must remain eligible.
      await eventRef.delete();
      return { sent: 0, noTokens: true };
    }

    let successCount = 0;
    let failureCount = 0;
    for (let offset = 0; offset < registrations.length; offset += 500) {
      const chunk = registrations.slice(offset, offset + 500);
      const response = await admin.messaging().sendEachForMulticast({
        tokens: chunk.map(entry => entry.token),
        data: {
          title: String(payload.title || "ابن العرب ستور").slice(0, 120),
          body: String(payload.body || "لديك إشعار جديد").slice(0, 1200),
          kind: String(payload.kind || "general"),
          url: "/",
          ...(payload.orderId ? { orderId: String(payload.orderId) } : {}),
          ...(payload.requestId ? { requestId: String(payload.requestId) } : {})
        },
        webpush: { headers: { TTL: "86400" } }
      });
      successCount += response.successCount;
      failureCount += response.failureCount;

      const stale = response.responses
        .map((result, index) => ({ result, registration: chunk[index] }))
        .filter(({ result }) => !result.success && (
          result.error?.code === "messaging/registration-token-not-registered" ||
          result.error?.code === "messaging/invalid-registration-token"
        ));
      if (stale.length) {
        const batch = db.batch();
        stale.forEach(({ registration }) => batch.delete(registration.ref));
        await batch.commit();
      }
    }

    if (successCount === 0 && failureCount > 0) {
      throw new Error("FCM did not accept the notification for any registered device.");
    }
    return { sent: successCount, failed: failureCount };
  } catch (err) {
    await eventRef.delete().catch(cleanupError => {
      console.warn("Could not release failed push notification claim:", cleanupError.code || cleanupError.message);
    });
    throw err;
  }
}

// Central request diagnostics: record every failed API response without query strings,
// request bodies, customer identifiers, IP addresses, or authorization headers.
app.use((req, res, next) => {
  const requestId = crypto.randomUUID();
  const startedAt = Date.now();
  res.setHeader("X-Request-Id", requestId);
  res.on("finish", () => {
    if (res.statusCode < 400) return;
    const route = req.route?.path ? req.baseUrl + req.route.path : req.baseUrl + "/:unmatched";
    console.warn("HTTP_REQUEST_FAILURE", JSON.stringify({
      requestId, method: req.method, route: route.slice(0, 180),
      status: res.statusCode, durationMs: Date.now() - startedAt
    }));
  });
  next();
});

const clientErrorRateLimits = new Map();
function redactDiagnosticText(value, maxLength = 1200) {
  return String(value ?? "")
    .replace(/Bearer\s+[A-Za-z0-9._~+\/-]+=*/gi, "Bearer [REDACTED]")
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{8,}\b/g, "[TOKEN]")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[EMAIL]")
    .replace(/(https?:\/\/[^\s?]+)\?[^\s]*/gi, "$1?[REDACTED]")
    .slice(0, maxLength);
}

// Browser diagnostics are forwarded to Render logs; they are never written to Firestore.
app.options("/api/diagnostics/client-error", (_req, res) => {
  res.setHeader("Access-Control-Allow-Origin", STORE_ORIGIN);
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Vary", "Origin");
  return res.sendStatus(204);
});
app.post("/api/diagnostics/client-error", (req, res) => {
  const origin = req.get("origin");
  if (origin && origin !== STORE_ORIGIN) return res.sendStatus(403);
  res.setHeader("Access-Control-Allow-Origin", STORE_ORIGIN);
  res.setHeader("Vary", "Origin");
  const now = Date.now();
  const key = String(req.ip || req.socket?.remoteAddress || "unknown").slice(0, 128);
  const current = clientErrorRateLimits.get(key);
  if (current && current.resetAt > now && current.count >= 20) {
    return res.status(429).json({ ok: false });
  }
  if (!current || current.resetAt <= now) clientErrorRateLimits.set(key, { count: 1, resetAt: now + 60_000 });
  else current.count++;
  if (clientErrorRateLimits.size > 1500) {
    for (const [entryKey, entry] of clientErrorRateLimits) if (entry.resetAt <= now) clientErrorRateLimits.delete(entryKey);
  }
  const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
  const type = String(body.type || "client_error").replace(/[^a-z0-9_-]/gi, "_").slice(0, 48);
  console.error("CLIENT_DIAGNOSTIC", JSON.stringify({
    type,
    message: redactDiagnosticText(body.message, 1000),
    stack: redactDiagnosticText(body.stack, 2500),
    source: redactDiagnosticText(body.source, 240),
    method: redactDiagnosticText(body.method, 12),
    httpStatus: Number.isSafeInteger(body.httpStatus) ? body.httpStatus : null,
    durationMs: Number.isFinite(body.durationMs) && Number(body.durationMs) >= 0 ? Math.round(Number(body.durationMs)) : null,
    online: typeof body.online === "boolean" ? body.online : null,
    line: Number.isSafeInteger(body.line) ? body.line : null,
    column: Number.isSafeInteger(body.column) ? body.column : null,
    occurredAt: redactDiagnosticText(body.occurredAt, 48),
    receivedAt: new Date().toISOString()
  }));
  return res.status(202).json({ ok: true });
});

app.get("/", (_req, res) => res.status(200).send("Ibn Al Arab Store Telegram notifier is running."));
app.get("/health", (_req, res) => res.status(200).json({ ok: true, service: "ibnalarabstore-telegram", firebase: Boolean(db), firestoreBackgroundPollingPaused: FIRESTORE_BACKGROUND_POLLING_PAUSED, alayhamOrderReconciliationEnabled: process.env.ALAYHAM_ORDER_RECONCILIATION_ENABLED === "true", telegram: Boolean(bot && chatId), alayhamcell: Boolean(process.env.ALAYHAMCELL_API_TOKEN) }));

// One-shot, server-to-server photo gateway. It can only send to TELEGRAM_CHAT_ID.
// Keep the gateway token separate from the Telegram bot token and never log it.
const photoGatewayRateLimits = new Map();

// Temporary screenshot links for visual troubleshooting.
// Images remain in process memory for at most 10 minutes and are removed on expiry.
const pendingTelegramScreenshots = new Map();
function getPendingTelegramScreenshot(req, res) {
  const key = String(req.params.token || "");
  const entry = pendingTelegramScreenshots.get(key);
  if (!entry) return null;
  res.set({
    "Cache-Control": "no-store, private, max-age=0",
    "Pragma": "no-cache",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer"
  });
  return entry;
}

// Keep the short-lived token readable for repeated GET/HEAD requests. Browser
// previews and security scanners may request a URL before the actual image view;
// consuming the token on the first request made legitimate review unreliable.
app.head("/api/telegram/screenshot/:token", (req, res) => {
  const entry = getPendingTelegramScreenshot(req, res);
  if (!entry) return res.status(404).end();
  return res.status(200).type(entry.contentType).end();
});
app.get("/api/telegram/screenshot/:token", (req, res) => {
  const entry = getPendingTelegramScreenshot(req, res);
  if (!entry) return res.status(404).type("text").send("Screenshot link expired.");
  res.set("Content-Disposition", "inline; filename=yaahlan-agent-screen");
  return res.status(200).type(entry.contentType).send(entry.buffer);
});

// A simple HTML wrapper gives browser-based reviewers a normal page containing
// the screenshot, while the underlying image URL remains directly accessible.
app.get("/api/telegram/screenshot-view/:token", (req, res) => {
  const entry = getPendingTelegramScreenshot(req, res);
  if (!entry) return res.status(404).type("text").send("Screenshot link expired.");
  const imageUrl = "/api/telegram/screenshot/" + encodeURIComponent(String(req.params.token || ""));
  res.set({
    "Content-Security-Policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'",
    "Content-Type": "text/html; charset=utf-8"
  });
  return res.status(200).send(
    "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>Yaahlan Agent Screenshot</title></head>" +
    "<body style=\"margin:0;background:#111;display:grid;place-items:center;min-height:100vh\">" +
    "<img src=\"" + imageUrl + "\" alt=\"Yaahlan Agent screenshot\" style=\"max-width:100%;max-height:100vh;object-fit:contain\">" +
    "</body></html>"
  );
});
function verifyPhotoGatewayToken(req, res, next) {
  const configuredSecret = String(process.env.TELEGRAM_PHOTO_GATEWAY_TOKEN || "");
  const suppliedSecret = String(req.get("x-photo-gateway-token") || "");
  if (configuredSecret.length < 32) {
    return res.status(503).json({ ok: false, error: "Photo gateway is not configured." });
  }
  const expected = Buffer.from(configuredSecret, "utf8");
  const supplied = Buffer.from(suppliedSecret, "utf8");
  if (expected.length !== supplied.length || !crypto.timingSafeEqual(expected, supplied)) {
    return res.status(401).json({ ok: false, error: "Unauthorized." });
  }

  const now = Date.now();
  const key = String(req.ip || req.socket?.remoteAddress || "unknown").slice(0, 128);
  const current = photoGatewayRateLimits.get(key);
  if (current && current.resetAt > now && current.count >= 10) {
    return res.status(429).json({ ok: false, error: "Photo gateway rate limit exceeded." });
  }
  if (!current || current.resetAt <= now) photoGatewayRateLimits.set(key, { count: 1, resetAt: now + 60_000 });
  else current.count++;
  if (photoGatewayRateLimits.size > 1500) {
    for (const [entryKey, entry] of photoGatewayRateLimits) {
      if (entry.resetAt <= now) photoGatewayRateLimits.delete(entryKey);
    }
  }
  return next();
}

app.post(
  "/api/telegram/send-photo",
  verifyPhotoGatewayToken,
  express.raw({ type: ["image/jpeg", "image/png", "image/webp"], limit: "10mb" }),
  async (req, res) => {
    if (!bot || !chatId) {
      return res.status(503).json({ ok: false, error: "Telegram bot or destination chat is not configured." });
    }
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      return res.status(400).json({ ok: false, error: "Send the image as a raw JPEG, PNG, or WEBP request body." });
    }
    const contentType = String(req.get("content-type") || "").split(";")[0].trim().toLowerCase();
    const image = req.body;
    const validPng = contentType === "image/png" &&
      image.length >= 8 && image.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const validJpeg = contentType === "image/jpeg" &&
      image.length >= 3 && image[0] === 0xff && image[1] === 0xd8 && image[2] === 0xff;
    const validWebp = contentType === "image/webp" &&
      image.length >= 12 && image.toString("ascii", 0, 4) === "RIFF" &&
      image.toString("ascii", 8, 12) === "WEBP";
    if (!validPng && !validJpeg && !validWebp) {
      return res.status(415).json({ ok: false, error: "Image bytes do not match the declared JPEG, PNG, or WEBP type." });
    }

    const caption = String(req.get("x-photo-caption") || "").slice(0, 900);
    try {
      const sent = await bot.telegram.sendPhoto(
        chatId,
        { source: image, filename: "chat-photo." + (validPng ? "png" : validJpeg ? "jpg" : "webp") },
        caption ? { caption } : {}
      );
      return res.status(200).json({
        ok: true,
        messageId: sent.message_id,
        chatId: String(chatId),
        bytes: image.length,
        contentType
      });
    } catch (err) {
      console.warn("Telegram photo gateway send failed:", err.code || err.name || "TelegramError");
      return res.status(502).json({ ok: false, error: "Telegram did not accept the photo." });
    }
  }
);

/*
 * AlayhamCell webhook receiver.
 * Treat the provider callback only as a wake-up signal: verify the current
 * order state against AlayhamCell's authenticated API before settlement.
 */
const alayhamWebhookRateLimits = new Map();
app.get("/api/webhooks/alayhamcell", (_req, res) => {
  return res.status(200).json({ ok: true, endpoint: "alayhamcell-webhook", accepts: "POST", processing: true });
});
app.post("/api/webhooks/alayhamcell", async (req, res) => {
  const now = Date.now();
  const key = String(req.ip || req.socket?.remoteAddress || "unknown").slice(0, 128);
  const current = alayhamWebhookRateLimits.get(key);
  if (current && current.resetAt > now && current.count >= 30) {
    return res.status(429).json({ ok: false, error: "Too many webhook requests." });
  }
  if (!current || current.resetAt <= now) alayhamWebhookRateLimits.set(key, { count: 1, resetAt: now + 60 * 1000 });
  else current.count += 1;
  if (alayhamWebhookRateLimits.size > 2000) {
    for (const [ip, entry] of alayhamWebhookRateLimits) if (entry.resetAt <= now) alayhamWebhookRateLimits.delete(ip);
  }

  const body = req.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return res.status(400).json({ ok: false, error: "Expected a JSON object." });
  }
  const externalId = String(body.orderId ?? body.order_id ?? body.id ?? "").trim();
  if (!/^ID_[A-Za-z0-9_-]{4,170}$/i.test(externalId)) {
    // Balance/deposit callbacks may carry a transaction ID rather than an order ID.
    // Treat them as a refresh signal only; never trust a balance supplied in the body.
    if (!process.env.ALAYHAMCELL_API_TOKEN) {
      return res.status(503).json({ ok: false, error: "Supplier account verification is unavailable." });
    }
    try {
      const account = await refreshAlayhamAccountSnapshot(true);
      void monitorApprovedAlayhamPrices().catch(err => console.warn("Webhook-triggered AlayhamCell price refresh failed:", err.code || err.name));
      return res.status(200).json({ ok: true, received: true, balanceRefreshed: true, updatedAt: account.updatedAt });
    } catch (err) {
      console.warn("AlayhamCell balance webhook refresh failed:", safeAlayhamDiagnostic(err.code || err.name || "Error"));
      return res.status(503).json({ ok: false, error: "Supplier balance could not be refreshed; retry later." });
    }
  }
  // Existing order callbacks also wake the balance display; order settlement below
  // remains unchanged and continues to verify the order against the supplier API.
  void refreshAlayhamAccountSnapshot(true).catch(err =>
    console.warn("AlayhamCell order-webhook balance refresh failed:", safeAlayhamDiagnostic(err.code || err.name || "Error"))
  );
  void monitorApprovedAlayhamPrices().catch(err =>
    console.warn("Webhook-triggered AlayhamCell price refresh failed:", err.code || err.name || "Error")
  );
  if (!db || !process.env.ALAYHAMCELL_API_TOKEN) {
    return res.status(503).json({ ok: false, error: "Supplier status verification is unavailable." });
  }
  try {
    const mappingKey = crypto.createHash("sha256").update(externalId).digest("hex");
    const mappingSnap = await db.collection("supplierOrderMappings").doc(mappingKey).get();
    if (!mappingSnap.exists) {
      console.warn("AlayhamCell webhook received without a known order mapping.");
      return res.status(202).json({ ok: true, received: true, matched: false });
    }
    const orderId = String(mappingSnap.get("orderId") || "");
    if (!/^[A-Za-z0-9_-]{1,150}$/.test(orderId)) {
      return res.status(202).json({ ok: true, received: true, matched: false });
    }
    const orderRef = db.collection("orders").doc(orderId);
    const orderSnap = await orderRef.get();
    if (!orderSnap.exists || orderSnap.get("fulfillment") !== "api" ||
        String(orderSnap.get("supplierOrderId") || "") !== externalId) {
      return res.status(202).json({ ok: true, received: true, matched: false });
    }
    const result = await checkAlayhamOrder(orderId, orderSnap.data());
    console.info("AlayhamCell webhook verified:", {
      matched: true,
      outcome: result.uncertain ? "uncertain" : result.skipped ? "skipped" : "checked"
    });
    return res.status(200).json({
      ok: true, received: true, matched: true,
      verified: result.uncertain !== true && result.skipped !== true,
      status: result.status || "processing"
    });
  } catch (err) {
    console.warn("AlayhamCell webhook processing failed:", safeAlayhamDiagnostic(err.code || err.name || "Error"));
    return res.status(503).json({ ok: false, error: "Supplier status could not be verified; retry later." });
  }
});

const STORE_ORIGIN = "https://ibnalarabstore-d92cf.web.app";

app.get("/api/public-stats/daily/stream", (req, res) =>
  publicStatsStream.handle(req, res, STORE_ORIGIN)
);
const storeAdminReadLimits = new Map();

const approvedCatalogCache = { expiresAt: 0, snapshot: null, pending: null, generation: 0 };
const approvedCatalogPricePendingIds = new Set();
const yaahlanCatalogSettingsCache = { value: null, expiresAt: 0, pending: null, generation: 0 };
const yaahlanCatalogWriteLimits = new Map();
const storeCatalogStreams = new Set();
const YAAHLAN_CATALOG_SETTINGS_PATH = "data/ibnalarab-catalog/yaahlan-service.json";

async function readYaahlanCatalogSettingsFile() {
  try {
    const file = await githubCatalogRequest(YAAHLAN_CATALOG_SETTINGS_PATH + "?ref=" + encodeURIComponent(CATALOG_GITHUB_BRANCH));
    const encoded = String(file.content || "").replace(/\s/g, "");
    const payload = JSON.parse(Buffer.from(encoded, "base64").toString("utf8"));
    if (payload?.schemaVersion !== 1 || payload.serviceId !== YAAHLAN_PHONE_SERVICE_ID) throw new Error("Invalid Yaahlan settings file.");
    return { settings: validateYaahlanCatalogSettings(payload), sha: file.sha };
  } catch (err) {
    if (err.statusCode === 404) return { settings: validateYaahlanCatalogSettings(), sha: null };
    throw err;
  }
}
async function getYaahlanCatalogSettings(force = false) {
  if (!force && yaahlanCatalogSettingsCache.value && Date.now() < yaahlanCatalogSettingsCache.expiresAt) return yaahlanCatalogSettingsCache.value;
  if (!yaahlanCatalogSettingsCache.pending) {
    const generation = yaahlanCatalogSettingsCache.generation;
    const pending = readYaahlanCatalogSettingsFile().then(result => {
      // Do not let a read started before a successful save overwrite the newer cached settings.
      if (generation !== yaahlanCatalogSettingsCache.generation) {
        return yaahlanCatalogSettingsCache.value || result.settings;
      }
      yaahlanCatalogSettingsCache.value = result.settings;
      yaahlanCatalogSettingsCache.expiresAt = Date.now() + 60000;
      return result.settings;
    }).catch(err => {
      // Keep the last validated settings across a temporary GitHub outage, even after TTL expiry.
      if (yaahlanCatalogSettingsCache.value) {
        console.warn("Yaahlan settings read failed; using last validated cached settings:", err.statusCode || err.code || err.name || "Error");
        return yaahlanCatalogSettingsCache.value;
      }
      throw err;
    });
    yaahlanCatalogSettingsCache.pending = pending;
  }
  const pending = yaahlanCatalogSettingsCache.pending;
  try { return await pending; }
  finally {
    if (yaahlanCatalogSettingsCache.pending === pending) yaahlanCatalogSettingsCache.pending = null;
  }
}
async function writeYaahlanCatalogSettings(settings) {
  const current = await readYaahlanCatalogSettingsFile();
  const payload = { schemaVersion: 1, serviceId: YAAHLAN_PHONE_SERVICE_ID, ...settings, updatedAt: new Date().toISOString() };
  const body = {
    message: "Update IbnAlArab Yaahlan service catalog settings",
    content: Buffer.from(JSON.stringify(payload, null, 2) + "\n", "utf8").toString("base64"),
    branch: CATALOG_GITHUB_BRANCH,
    ...(current.sha ? { sha: current.sha } : {})
  };
  await githubCatalogRequest(YAAHLAN_CATALOG_SETTINGS_PATH, { method: "PUT", body: JSON.stringify(body) });
  yaahlanCatalogSettingsCache.generation++;
  yaahlanCatalogSettingsCache.value = settings;
  yaahlanCatalogSettingsCache.expiresAt = Date.now() + 60000;
  yaahlanCatalogSettingsCache.pending = null;
  return payload;
}
function broadcastStoreCatalogUpdate(revision) {
  const frame = "event: catalog-updated\ndata: " + JSON.stringify({ revision: String(revision || ""), updatedAt: Date.now() }) + "\n\n";
  for (const response of storeCatalogStreams) {
    if (response.writableEnded) { storeCatalogStreams.delete(response); continue; }
    try { response.write(frame); } catch { storeCatalogStreams.delete(response); }
  }
}
const APPROVED_CATALOG_CACHE_MS = 60 * 1000;
function applyApprovedCatalogPriceReadiness(snapshot) {
  for (const entry of snapshot.services) {
    if (entry.privateService.provider !== "alayhamcell") continue;
    const pending = entry.privateService.pricePending === true || approvedCatalogPricePendingIds.has(String(entry.privateService.supplierProductId || ""));
    entry.privateService.pricePending = pending;
    entry.privateService.supplierPriceReady = !pending;
    entry.publicService.pricePending = pending;
    entry.publicService.supplierPriceReady = !pending;
    if (pending) {
      entry.privateService.enabled = false;
      entry.privateService.supplierOrderable = false;
      entry.publicService.enabled = false;
      entry.publicService.supplierOrderable = false;
    }
  }
  return snapshot;
}

async function getApprovedCatalogSnapshot(options = {}) {
  const allowStale = options.allowStale === true;
  if (approvedCatalogCache.snapshot && Date.now() < approvedCatalogCache.expiresAt) return applyApprovedCatalogPriceReadiness(approvedCatalogCache.snapshot);
  // Capture the generation for both the creator and every waiter of an in-flight read.
  // Keeping this outside the conditional prevents ReferenceError when pending already exists.
  const generation = approvedCatalogCache.generation;
  if (!approvedCatalogCache.pending) {
    approvedCatalogCache.pending = (async () => {
      const [stored, yaahlanSettings] = await Promise.all([
        readCatalogFile("approved"),
        getYaahlanCatalogSettings().catch(err => {
          // A Yaahlan settings read failure must hide only Yaahlan, not the unrelated approved Alayham catalog.
          console.warn("Yaahlan settings unavailable; keeping only Yaahlan disabled:", err.code || err.name || "Error");
          return validateYaahlanCatalogSettings({ enabled: false });
        })
      ]);
      const snapshot = applyApprovedCatalogPriceReadiness(buildApprovedCatalogSnapshot(stored.payload));
      const directServiceEntry = buildYaahlanServiceEntry(yaahlanSettings);
      snapshot.services.push(directServiceEntry);
      snapshot.revision = crypto.createHash("sha256")
        .update(snapshot.revision + JSON.stringify(directServiceEntry.publicService))
        .digest("hex");
      // A concurrent admin approval may invalidate this in-flight read.
      if (approvedCatalogCache.generation === generation) {
        approvedCatalogCache.snapshot = snapshot;
        approvedCatalogCache.expiresAt = Date.now() + APPROVED_CATALOG_CACHE_MS;
      }
      return snapshot;
    })();
  }
  const pending = approvedCatalogCache.pending;
  try {
    const snapshot = await pending;
    // Never return an in-flight pre-clear snapshot after an administrator has
    // deliberately replaced the approved catalog.
    if (generation !== approvedCatalogCache.generation) return getApprovedCatalogSnapshot(options);
    return snapshot;
  } catch (err) {
    // An explicitly cached empty snapshot is intentional and must remain empty
    // during a temporary GitHub read outage; do not resurrect old products.
    if (allowStale && approvedCatalogCache.snapshot) return applyApprovedCatalogPriceReadiness(approvedCatalogCache.snapshot);
    throw err;
  } finally {
    if (approvedCatalogCache.pending === pending) approvedCatalogCache.pending = null;
  }
}

// Maintenance mode is stored server-side and cached briefly to keep Firestore reads bounded.
const maintenanceStatusCache = { value: null, expiresAt: 0, pending: null };
async function getMaintenanceStatus(force = false) {
  const now = Date.now();
  if (!force && maintenanceStatusCache.value && maintenanceStatusCache.expiresAt > now) {
    const cached = maintenanceStatusCache.value;
    return { active: cached.enabled === true && cached.endsAtMs > now, endsAtMs: cached.endsAtMs, serverNowMs: now };
  }
  if (!maintenanceStatusCache.pending) {
    maintenanceStatusCache.pending = (async () => {
      if (!db) throw new Error("Firebase Admin is unavailable.");
      const snap = await db.collection("settings").doc("maintenance").get();
      const data = snap.exists ? snap.data() : {};
      const endsAtMs = Number(data.endsAtMs || 0);
      const value = { enabled: data.enabled === true, endsAtMs: Number.isFinite(endsAtMs) ? endsAtMs : 0 };
      maintenanceStatusCache.value = value; maintenanceStatusCache.expiresAt = Date.now() + 3000;
      return value;
    })();
  }
  try {
    const value = await maintenanceStatusCache.pending;
    return { active: value.enabled === true && value.endsAtMs > Date.now(), endsAtMs: value.endsAtMs, serverNowMs: Date.now() };
  } finally { maintenanceStatusCache.pending = null; }
}
app.get("/api/store/maintenance", async (req, res) => {
  const origin = String(req.headers.origin || "");
  if (!isAllowedStoreMaintenanceOrigin(origin)) return res.sendStatus(403);
  res.setHeader("Access-Control-Allow-Origin", origin || STORE_ORIGIN); res.setHeader("Vary", "Origin"); res.setHeader("Cache-Control", "no-store");
  try { return res.status(200).json({ ok: true, ...(await getMaintenanceStatus()) }); }
  catch (err) { console.error("Maintenance status read failed:", err.code || err.name || "Error"); return res.status(503).json({ ok: false, error: "تعذر جلب حالة الصيانة حالياً." }); }
});
app.use("/api/admin/maintenance", (req, res, next) => {
  const origin = String(req.headers.origin || ""); if (!isAllowedStoreMaintenanceOrigin(origin)) return res.sendStatus(403);
  res.setHeader("Access-Control-Allow-Origin", origin || STORE_ORIGIN); res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type"); res.setHeader("Access-Control-Allow-Methods", "GET, PUT, OPTIONS"); res.setHeader("Cache-Control", "no-store");
  if (req.method === "OPTIONS") return res.sendStatus(204); next();
});
app.get("/api/admin/maintenance", requireStoreAdmin, async (_req, res) => {
  try { return res.status(200).json({ ok: true, ...(await getMaintenanceStatus(true)) }); }
  catch (_) { return res.status(503).json({ ok: false, error: "تعذر قراءة حالة الصيانة حالياً." }); }
});
app.put("/api/admin/maintenance", requireStoreAdmin, async (req, res) => {
  try {
    const action = String(req.body?.action || ""), now = Date.now(), current = await getMaintenanceStatus(true);
    let enabled = false, endsAtMs = 0;
    if (action === "start" || action === "extend") {
      const durationMinutes = Number(req.body?.durationMinutes);
      if (!Number.isInteger(durationMinutes) || durationMinutes < 1 || durationMinutes > 10080) return res.status(400).json({ ok: false, error: "يجب أن تكون مدة الصيانة بين دقيقة و7 أيام." });
      enabled = true; endsAtMs = (action === "extend" && current.active ? current.endsAtMs : now) + durationMinutes * 60000;
    } else if (action !== "stop") return res.status(400).json({ ok: false, error: "إجراء الصيانة غير صالح." });
    await db.collection("settings").doc("maintenance").set({ enabled, endsAtMs, endsAt: admin.firestore.Timestamp.fromMillis(endsAtMs || now), updatedAt: admin.firestore.FieldValue.serverTimestamp(), updatedBy: req.storeAdminUid }, { merge: true });
    maintenanceStatusCache.value = { enabled, endsAtMs }; maintenanceStatusCache.expiresAt = Date.now() + 3000;
    return res.status(200).json({ ok: true, active: enabled && endsAtMs > Date.now(), endsAtMs, serverNowMs: Date.now() });
  } catch (err) { console.error("Maintenance update failed:", err.code || err.name || "Error"); return res.status(503).json({ ok: false, error: "تعذر تحديث حالة الصيانة حالياً." }); }
});

app.get("/api/store/services/events", (req, res) => {
  const origin = String(req.headers.origin || "");
  if (origin && origin !== STORE_ORIGIN) return res.sendStatus(403);
  res.setHeader("Access-Control-Allow-Origin", STORE_ORIGIN);
  res.setHeader("Vary", "Origin");
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  if (typeof res.flushHeaders === "function") res.flushHeaders();
  storeCatalogStreams.add(res);
  res.write("event: connected\ndata: {}\n\n");
  const heartbeat = setInterval(() => { if (!res.writableEnded) res.write(": keep-alive\n\n"); }, 25000);
  res.on("close", () => { clearInterval(heartbeat); storeCatalogStreams.delete(res); });
});

app.get("/api/store/services", async (_req, res) => {
  res.setHeader("Access-Control-Allow-Origin", STORE_ORIGIN);
  res.setHeader("Vary", "Origin");
  // Do not let a browser or intermediary keep serving products after an admin reset.
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  try {
    const maintenance = await getMaintenanceStatus();
    if (maintenance.active) return res.status(423).json({ ok: false, maintenance: true, endsAtMs: maintenance.endsAtMs });
    const snapshot = await getApprovedCatalogSnapshot({ allowStale: true });
    // An empty approved list is a valid deliberate storefront state after a full reset.
    return res.status(200).json({
      ok: true, data: snapshot.services.map(item => item.publicService),
      catalogRevision: snapshot.revision, source: "approved-private-catalog"
    });
  } catch (err) {
    console.error("Approved private catalog read failed:", err.statusCode || err.name || "Error");
    const directService = buildYaahlanServiceEntry({ enabled: false });
    const directRevision = crypto.createHash("sha256").update(JSON.stringify(directService.publicService)).digest("hex");
    return res.status(200).json({
      ok: true, data: [directService.publicService], catalogRevision: directRevision,
      source: "local-direct-service", degraded: true
    });
  }
});

const manualOrderReconcileLimits = new Map();
let manualOrderReconcileRunning = false;

app.use("/api/admin/orders", (req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", STORE_ORIGIN);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  if (req.method !== "POST") return res.status(405).json({ ok: false, error: "Method not allowed." });
  next();
});

async function requireStoreAdmin(req, res, next) {
  try {
    if (!db) return res.status(503).json({ ok: false, error: "Firebase Admin is unavailable." });
    const authorization = String(req.headers.authorization || "");
    const match = authorization.match(/^Bearer\s+(.+)$/i);
    if (!match) return res.status(401).json({ ok: false, error: "Authentication required." });
    const decoded = await admin.auth().verifyIdToken(match[1]);
    const userDoc = await db.collection("users").doc(decoded.uid).get();
    if (decoded.uid !== STORE_OWNER_ADMIN_UID || !userDoc.exists || !["admin", "Admin"].includes(userDoc.get("role"))) {
      return res.status(403).json({ ok: false, error: "Administrator access required." });
    }
    const now = Date.now();
    const previous = storeAdminReadLimits.get(decoded.uid) || 0;
    if (now - previous < 1500) return res.status(429).json({ ok: false, error: "Please wait before trying again." });
    storeAdminReadLimits.set(decoded.uid, now);
    req.storeAdminUid = decoded.uid;
    next();
  } catch (err) {
    const code = String(err.code || err.name || "Error").toLowerCase();
    console.warn("Store administrator authentication failed:", code);
    if (code === "8" || code.includes("resource-exhausted") || code.includes("quota")) {
      return res.status(503).json({
        ok: false,
        error: "تعذر التحقق من صلاحية المدير مؤقتاً بسبب بلوغ حد استخدام Firebase. لم يتم استيراد أو تعديل كتالوج المورد؛ يرجى المحاولة بعد استعادة الخدمة."
      });
    }
    return res.status(401).json({ ok: false, error: "Authentication failed." });
  }
}

app.use("/api/admin/ibnalarab-catalog", (req, res, next) => {
  const origin = String(req.headers.origin || "");
  if (origin && origin !== STORE_ORIGIN) return res.sendStatus(403);
  res.setHeader("Access-Control-Allow-Origin", STORE_ORIGIN);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
  res.setHeader("Access-Control-Allow-Methods", "GET, PUT, OPTIONS");
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  if (!["GET", "PUT"].includes(req.method)) return res.status(405).json({ ok: false, error: "Method not allowed." });
  next();
});
app.get("/api/admin/ibnalarab-catalog/yaahlan", requireStoreAdmin, async (_req, res) => {
  try {
    const settings = await getYaahlanCatalogSettings(true);
    return res.status(200).json({ ok: true, data: settings, serviceId: YAAHLAN_PHONE_SERVICE_ID });
  } catch (err) {
    console.warn("IbnAlArab Yaahlan catalog read failed:", err.code || err.name || "Error");
    return res.status(err.statusCode || 502).json({ ok: false, error: "تعذر تحميل إعدادات خدمة يا أهلاً." });
  }
});
app.put("/api/admin/ibnalarab-catalog/yaahlan", requireStoreAdmin, async (req, res) => {
  const uid = req.storeAdminUid, now = Date.now();
  if (now - (yaahlanCatalogWriteLimits.get(uid) || 0) < 2500) return res.status(429).json({ ok: false, error: "انتظر قليلاً قبل حفظ تعديلات الخدمة." });
  let settings;
  try { settings = validateYaahlanCatalogSettings(req.body); }
  catch (err) { return res.status(400).json({ ok: false, error: err.message || "إعدادات الخدمة غير صالحة." }); }
  yaahlanCatalogWriteLimits.set(uid, now);
  try {
    const saved = await writeYaahlanCatalogSettings(settings);
    approvedCatalogCache.generation++;
    approvedCatalogCache.snapshot = null;
    approvedCatalogCache.expiresAt = 0;
    approvedCatalogCache.pending = null;
    const snapshot = await getApprovedCatalogSnapshot();
    broadcastStoreCatalogUpdate(snapshot.revision);
    return res.status(200).json({ ok: true, saved: true, data: settings, revision: snapshot.revision, updatedAt: saved.updatedAt, firestoreAccess: false });
  } catch (err) {
    console.warn("IbnAlArab Yaahlan catalog save failed:", err.code || err.name || "Error");
    return res.status(err.statusCode || 503).json({ ok: false, error: "تعذر حفظ التعديلات ونشرها. لم يتم تأكيد نجاح الحفظ؛ أعد تحميل القسم للتحقق." });
  }
});

function walletAdminCors(req, res, next) {
  const origin = String(req.headers.origin || "");
  if (origin && origin !== STORE_ORIGIN) return res.sendStatus(403);
  res.setHeader("Access-Control-Allow-Origin", STORE_ORIGIN);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
  res.setHeader("Access-Control-Allow-Methods", "GET, PUT, POST, OPTIONS");
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
}

async function authenticateWalletAdmin(req, res) {
  if (!db || firebaseProjectId !== TARGET_FIREBASE_PROJECT_ID) {
    res.status(503).json({ ok: false, error: "خدمة Firebase غير متاحة أو مرتبطة بمشروع غير صحيح." });
    return null;
  }
  const match = String(req.headers.authorization || "").match(/^Bearer\s+(.+)$/i);
  if (!match) {
    res.status(401).json({ ok: false, error: "يرجى تسجيل الدخول من جديد." });
    return null;
  }
  try {
    const decoded = await admin.auth().verifyIdToken(match[1]);
    const profile = await db.collection("users").doc(decoded.uid).get();
    if (decoded.uid !== STORE_OWNER_ADMIN_UID || !profile.exists || !["admin", "Admin"].includes(String(profile.get("role") || ""))) {
      res.status(403).json({ ok: false, error: "هذه العملية متاحة للإدارة فقط." });
      return null;
    }
    return decoded.uid;
  } catch (err) {
    const code = String(err.code || err.name || "Error").toLowerCase();
    console.warn("Wallet administrator authentication failed:", code);
    res.status(code === "8" || code.includes("resource-exhausted") ? 503 : 401)
      .json({ ok: false, error: code.includes("resource-exhausted") ? "تعذر التحقق مؤقتاً بسبب حد استخدام Firebase." : "تعذر التحقق من تسجيل الدخول." });
    return null;
  }
}

app.use("/api/admin/wallet-deposit-rates", walletAdminCors);
app.all("/api/admin/wallet-deposit-rates", async (req, res) => {
  if (!["GET", "PUT"].includes(req.method)) return res.status(405).json({ ok: false, error: "Method not allowed." });
  const adminUid = await authenticateWalletAdmin(req, res);
  if (!adminUid) return;
  try {
    const ref = db.collection("settings").doc("walletDepositRates");
    if (req.method === "GET") {
      const snap = await ref.get();
      const rates = normalizeWalletDepositRates(snap.exists ? snap.data() : DEFAULT_WALLET_DEPOSIT_RATES);
      return res.status(200).json({ ok: true, rates, configured: snap.exists });
    }

    const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
    const values = [Number(body.usdFrom), Number(body.usdToTry), Number(body.sypFrom), Number(body.sypToTry)];
    if (values.some(value => !Number.isFinite(value) || value <= 0 || value > 1000000000000)) {
      return res.status(400).json({ ok: false, error: "قيم أسعار الصرف غير صحيحة." });
    }
    const rates = { usdFrom: values[0], usdToTry: values[1], sypFrom: values[2], sypToTry: values[3], targetCurrency: "TRY" };
    await ref.set({ ...rates, updatedAt: admin.firestore.FieldValue.serverTimestamp(), updatedBy: adminUid }, { merge: true });
    return res.status(200).json({ ok: true, rates });
  } catch (err) {
    const code = String(err.code || err.name || "Error").toLowerCase();
    console.error("Wallet deposit rates request failed:", code);
    return res.status(code === "8" || code.includes("resource-exhausted") ? 503 : 500)
      .json({ ok: false, error: code.includes("resource-exhausted") ? "بلغ المشروع حد استخدام Firebase مؤقتاً." : "تعذر حفظ إعدادات أسعار الصرف." });
  }
});

// Deposit approval and all wallet mutations are handled by Firebase Callable Functions.
// The legacy Render settlement endpoint is intentionally no longer registered.

/*
 * AlayhamCell catalog/profile integration.
 * This is intentionally read-only: no newOrder endpoint is exposed here.
 * Supplier purchases must be wired to the store's wallet reservation/settlement
 * flow before any order can be sent upstream.
 */
const ALAYHAMCELL_API_BASE = "https://api.alayhamcell.net";
app.use("/api/alayhamcell", (req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", STORE_ORIGIN);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  if (!["GET", "POST"].includes(req.method)) return res.status(405).json({ ok: false, error: "Method not allowed." });
  next();
});

function alayhamCurrency() {
  // The supplier account and store settlement currency are Turkish lira.
  const value = String(process.env.ALAYHAMCELL_CURRENCY || "TRY").trim().toUpperCase();
  return ["TRY", "USD", "SYP"].includes(value) ? value : "TRY";
}



// Customer-facing order gateway. Firebase ID tokens are verified only on Render;
// the AlayhamCell API token is never returned to the browser.
const storeOrderRateLimits = new Map();
const storePriceRateLimits = new Map();
async function requireStoreCustomer(req, res, next) {
  try {
    if (!db) return res.status(503).json({ ok: false, error: "خدمة الطلبات غير متاحة مؤقتاً." });
    const match = String(req.headers.authorization || "").match(/^Bearer\s+(.+)$/i);
    if (!match) return res.status(401).json({ ok: false, error: "سجّل الدخول أولاً." });
    const decoded = await admin.auth().verifyIdToken(match[1]);
    // Throttle before the profile read so repeated requests do not each bill a
    // Firestore read. Token verification is local to Firebase Auth's verifier.
    const isPriceLookup = req.method === "POST" && req.path === "/api/store/prices";
    const now = Date.now();
    if (isPriceLookup) {
      const previous = storePriceRateLimits.get(decoded.uid) || 0;
      if (now - previous < 1000) return res.status(429).json({ ok: false, error: "انتظر لحظة قبل تحديث أسعار الخدمات." });
      storePriceRateLimits.set(decoded.uid, now);
    } else {
      const previous = storeOrderRateLimits.get(decoded.uid) || 0;
      if (now - previous < 900) return res.status(429).json({ ok: false, error: "انتظر لحظة قبل إرسال طلب آخر." });
      storeOrderRateLimits.set(decoded.uid, now);
    }
    const userSnap = await db.collection("users").doc(decoded.uid).get();
    if (!userSnap.exists || userSnap.get("disabled") === true) {
      return res.status(403).json({ ok: false, error: "الحساب غير متاح لإرسال الطلبات." });
    }
    req.storeUid = decoded.uid;
    req.storeProfile = userSnap.data();
    if (decoded.uid !== STORE_OWNER_ADMIN_UID || !["admin", "Admin"].includes(String(req.storeProfile.role || ""))) {
      const maintenance = await getMaintenanceStatus();
      if (maintenance.active) return res.status(423).json({ ok: false, maintenance: true, endsAtMs: maintenance.endsAtMs });
    }
    next();
  } catch (err) {
    const code = String(err.code || err.name || "Error").toLowerCase();
    console.warn("Store customer authentication failed:", code);
    if (code === "8" || code.includes("resource-exhausted") || code.includes("quota")) {
      return res.status(503).json({ ok: false, error: "خدمة الطلبات متوقفة مؤقتاً بسبب بلوغ حد استخدام قاعدة البيانات. لم يتم إنشاء الطلب أو حجز أي مبلغ؛ يرجى المحاولة بعد استعادة الخدمة." });
    }
    return res.status(401).json({ ok: false, error: "انتهت جلسة الدخول أو تعذر التحقق منها. سجّل الخروج ثم ادخل مجدداً." });
  }
}

app.use("/api/store", (req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", STORE_ORIGIN);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

function normalizeAlayhamStatus(payload, orderUuid) {
  return normalizeSupplierResponseStatus(payload, orderUuid);
}

function safeAlayhamDiagnostic(value) {
  return String(value ?? "")
    .replace(/(api-token|authorization|token|password|secret)\s*[:=]\s*[^\s,;]+/ig, "$1=[redacted]")
    .replace(/[\r\n\t]+/g, " ")
    .slice(0, 180);
}

function buildAlayhamStatusDetail(payload, orderUuid, supplierStatus) {
  const extracted = extractSupplierResponseDetails(payload, orderUuid);
  const code = safeAlayhamDiagnostic(extracted.code);
  const message = safeAlayhamDiagnostic(extracted.message);
  const reply = extractSupplierReplay(payload, orderUuid);
  const customerMessage = supplierStatus === "reject"
    ? classifySupplierRejectionMessage(message)
    : supplierStatus === "unknown"
      ? "لم تصل حالة مؤكدة من المورد؛ بقي الطلب قيد التحقق."
      : "حالة المورد: " + supplierStatus;
  return {
    customerMessage,
    ...(code ? { code } : {}),
    ...(message ? { message } : {}),
    ...(reply.length ? { reply } : {})
  };
}

function alayhamResponseError(result, operation) {
  const payload = result?.data && typeof result.data === "object" ? result.data : {};
  const data = payload.data && typeof payload.data === "object" ? payload.data : {};
  const code = data.code ?? data.error_code ?? data.status_code ?? payload.code ?? payload.error_code ?? payload.status_code ?? "";
  const message = data.message ?? data.error_description ?? data.detail ?? data.error ?? payload.message ?? payload.error_description ?? payload.detail ?? payload.error ?? "";
  const err = new Error(operation + " failed with HTTP " + String(result?.httpStatus ?? "unknown"));
  err.supplierHttpStatus = Number(result?.httpStatus) || null;
  err.supplierCode = safeAlayhamDiagnostic(code);
  err.supplierMessage = safeAlayhamDiagnostic(typeof message === "string" ? message : JSON.stringify(message));
  return err;
}

async function alayhamRawGet(path) {
  const apiToken = process.env.ALAYHAMCELL_API_TOKEN;
  if (!apiToken) {
    const err = new Error("ALAYHAMCELL_API_TOKEN is not configured.");
    err.code = "ALAYHAM_TOKEN_MISSING";
    throw err;
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetch(ALAYHAMCELL_API_BASE + path, {
      method: "GET",
      headers: { "api-token": apiToken, "Accept": "application/json" },
      signal: controller.signal
    });
    const responseText = await response.text();
    let data;
    try {
      data = JSON.parse(responseText);
    } catch (_) {
      const err = new Error("Supplier returned a non-JSON response.");
      err.supplierHttpStatus = response.status;
      err.supplierCode = "NON_JSON_RESPONSE";
      err.supplierMessage = safeAlayhamDiagnostic(responseText);
      throw err;
    }
    return { httpOk: response.ok && String(data?.status || "").toUpperCase() !== "ERROR", httpStatus: response.status, data };
  } finally {
    clearTimeout(timeout);
  }
}

async function applyAlayhamOrderStatus(orderId, supplierStatus, detail, supplierOrderId = "") {
  const orderRef = db.collection("orders").doc(orderId);
  const externalId = String(supplierOrderId || "").trim().slice(0, 180);
  const mappingRef = externalId
    ? db.collection("supplierOrderMappings").doc(crypto.createHash("sha256").update(externalId).digest("hex"))
    : null;
  const ledgerId = "supplier-capture-" + crypto.createHash("sha256").update(String(orderId)).digest("hex");
  const ledgerRef = db.collection("walletTransactions").doc(ledgerId);
  const applied = await db.runTransaction(async tx => {
    const orderSnap = await tx.get(orderRef);
    if (!orderSnap.exists) return { missing: true };
    const order = { ...orderSnap.data(), id: orderId };
    if (["completed", "rejected"].includes(String(order.status))) {
      return { status: order.status, terminal: true, supplierOrderId: order.supplierOrderId || "" };
    }

    const normalized = ["accept", "reject", "wait"].includes(supplierStatus) ? supplierStatus : "unknown";
    const walletRef = db.collection("wallets").doc(String(order.userId));
    const statsRef = db.collection("publicStats").doc("daily");
    const [mappingSnap, walletSnap, statsSnap, ledgerSnap] = await Promise.all([
      mappingRef ? tx.get(mappingRef) : Promise.resolve(null),
      ["accept", "reject"].includes(normalized) ? tx.get(walletRef) : Promise.resolve(null),
      normalized === "accept" ? tx.get(statsRef) : Promise.resolve(null),
      normalized === "accept" ? tx.get(ledgerRef) : Promise.resolve(null)
    ]);

    const storedSupplierId = String(order.supplierOrderId || "");
    const supplierIdChanged = Boolean(externalId && storedSupplierId && externalId !== storedSupplierId);
    const supplierIdAlreadyUsed = Boolean(mappingSnap?.exists && String(mappingSnap.get("orderId") || "") !== orderId);
    if (supplierIdChanged || supplierIdAlreadyUsed) {
      tx.update(orderRef, {
        supplierStatus: "unknown",
        supplierOrderIdConflict: true,
        supplierStatusDetail: supplierIdChanged
          ? "رقم عملية المورد تغيّر عن الرقم المحفوظ؛ أوقفنا التحديث للمراجعة اليدوية."
          : "رقم عملية المورد مرتبط بطلب آخر؛ أوقفنا التحديث للمراجعة اليدوية.",
        supplierCheckedAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });
      return { status: order.status || "processing", supplierStatus: "unknown", conflict: true };
    }

    const wallet = walletSnap?.exists ? walletSnap.data() : null;
    const plan = planSupplierStatusTransition(order, wallet, normalized, "", detail);
    if (plan.noOp) return { status: plan.status || order.status, terminal: Boolean(plan.terminal), missing: Boolean(plan.missing) };
    if (plan.createLedger && ledgerSnap?.exists) {
      throw new Error("A supplier capture ledger already exists while the order is not terminal; manual reconciliation required.");
    }

    if (mappingRef && !mappingSnap?.exists) {
      tx.set(mappingRef, {
        supplierOrderId: externalId,
        orderId,
        userId: String(order.userId),
        createdAt: admin.firestore.FieldValue.serverTimestamp()
      });
    }
    if (plan.walletPatch) {
      tx.update(walletRef, { ...plan.walletPatch, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
    }
    tx.update(orderRef, {
      ...plan.orderPatch,
      ...(externalId ? { supplierOrderId: externalId, supplierOrderIdConflict: false } : {}),
      supplierCheckedAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });
    if (plan.createLedger) {
      tx.create(ledgerRef, {
        userId: String(order.userId),
        type: "purchase",
        amount: -Number(plan.capturedAmount),
        amountExact: "-" + String(order.amountExact || order.amount),
        currency: String(order.currency),
        description: "خصم مبلغ الشحن",
        relatedOrderId: orderId,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        createdBy: "alayhamcell-auto"
      });
      const previousStats = statsSnap?.exists ? statsSnap.data() : {};
      const sameDay = previousStats.dateKey === istanbulDayKey();
      const previousShipmentAmounts = sameDay ? (previousStats.shipmentAmounts || {}) : {};
      const shipmentAmounts = {
        TRY: Number(previousShipmentAmounts.TRY || 0),
        USD: Number(previousShipmentAmounts.USD || 0),
        SYP: Number(previousShipmentAmounts.SYP || 0)
      };
      const shipmentCurrency = String(order.currency || "");
      if (Object.prototype.hasOwnProperty.call(shipmentAmounts, shipmentCurrency)) {
        shipmentAmounts[shipmentCurrency] += Number(plan.capturedAmount || 0);
      }
      tx.set(statsRef, {
        dateKey: istanbulDayKey(),
        deposits: sameDay ? Number(previousStats.deposits || 0) : 0,
        depositAmountTry: sameDay ? Number(previousStats.depositAmountTry || 0) : 0,
        shipments: (sameDay ? Number(previousStats.shipments || 0) : 0) + 1,
        shipmentAmounts
      });
    }

    if (plan.notify) {
      const completed = plan.status === "completed";
      const notificationRef = db.collection("users").doc(String(order.userId)).collection("notifications").doc();
      tx.set(notificationRef, {
        title: completed ? "تم الشحن بنجاح" : "تم رفض طلب الشحن من المورد",
        message: completed
          ? ""
          : "تم رفض طلب " + String(order.serviceName || "") +
            (plan.orderPatch.supplierStatusDetail ? ". السبب: " + String(plan.orderPatch.supplierStatusDetail).slice(0, 220) : "") +
            " وتم تحرير المبلغ المحجوز إلى محفظتك.",
        kind: completed ? "order_completed" : "order_rejected",
        read: false,
        createdAt: admin.firestore.FieldValue.serverTimestamp()
      });
    }
    return {
      status: plan.status || plan.orderPatch.status,
      completed: Boolean(plan.completed),
      released: Boolean(plan.released),
      supplierOrderId: externalId || order.supplierOrderId || "",
      notify: Boolean(plan.notify),
      userId: String(order.userId || ""),
      displayId: order.displayId || orderId,
      serviceName: String(order.serviceName || "")
    };
  });
  if (applied?.notify && applied.userId) {
    const completed = applied.status === "completed";
    await sendPushToUser(applied.userId, {
      title: "تحديث الطلب #" + String(applied.displayId),
      body: completed
        ? "اكتمل تنفيذ طلب " + (applied.serviceName || "الخدمة") + " بنجاح."
        : "تم رفض طلب " + (applied.serviceName || "الخدمة") + " من المورد وتم تحرير المبلغ المحجوز إلى محفظتك.",
      kind: "order",
      orderId
    }, "alayham-order-status:" + orderId + ":" + String(applied.status))
      .catch(err => console.warn("Customer push for AlayhamCell order failed:", err.code || err.message));
  }
  return applied;
}

let alayhamPurchaseQueue = Promise.resolve();

async function dispatchAlayhamOrder(orderId, orderUuid, productId, supplierQty, target, params, requiredSupplierCost, customerSaleTotal, customerSaleCurrency) {
  const { decimalCompare, decimalMultiply, decimalMultiplyToNumberAtLeast } = await decimalMathPromise;
  const execute = async () => {
    // Serialize supplier dispatches in this Render process to preserve
    // the existing one-at-a-time purchase execution flow.
    if (process.env.ALAYHAMCELL_API_TOKEN) {
      try {
        // Re-fetch this product immediately before dispatch. A scheduled catalog
        // sync is not sufficient protection if the supplier price changed between
        // the last sync and this customer's checkout.
        const liveProducts = await fetchApprovedSupplierProducts([String(productId)]);
        const liveProduct = liveProducts.find(item => supplierProductId(item) === String(productId));
        const livePriceRaw = liveProduct?.price ?? liveProduct?.supplierPrice ?? liveProduct?.supplier_price;
        const livePrice = Number(livePriceRaw);
        const liveAvailability = normalizeSupplierAvailability(liveProduct);
        if (liveAvailability === false) {
          const error = new Error("Supplier explicitly reports that this product is unavailable.");
          error.code = "ALAYHAM_LIVE_PRODUCT_UNAVAILABLE";
          throw error;
        }
        if (liveAvailability !== true || !Number.isFinite(livePrice) || decimalCompare(livePriceRaw, "0") <= 0 ||
            customerSaleCurrency !== "TRY" || !Number.isFinite(customerSaleTotal) || decimalCompare(customerSaleTotal, "0") <= 0) {
          const error = new Error("Live supplier price or availability could not be verified.");
          error.code = "ALAYHAM_LIVE_PRICE_UNVERIFIED";
          throw error;
        }
        requiredSupplierCost = decimalMultiply(livePriceRaw, supplierQty);
        if (decimalCompare(customerSaleTotal, requiredSupplierCost) < 0) {
          const error = new Error("Customer charge is below the supplier's current live cost.");
          error.code = "ALAYHAM_LIVE_PRICE_EXCEEDS_SALE";
          throw error;
        }

      } catch (preflightError) {
        const preflightCode = String(preflightError.code || "");
        if (preflightCode === "ALAYHAM_LIVE_PRODUCT_UNAVAILABLE" ||
            preflightCode === "ALAYHAM_LIVE_PRICE_EXCEEDS_SALE") {
          console.warn("ALAYHAMCELL_ORDER_BLOCKED_BEFORE_DISPATCH", {
            orderId,
            reason: safeAlayhamDiagnostic(preflightCode),
            requiredSupplierCost: requiredSupplierCost === null || requiredSupplierCost === undefined ? null : String(requiredSupplierCost)
          });
          const genericCustomerDetail = "تعذر إتمام الطلب حالياً.";
          const applied = await applyAlayhamOrderStatus(orderId, "reject", genericCustomerDetail, "");
          return { ...applied, status: applied.status || "rejected", supplierStatus: "reject", blocked: true };
        }
        // Never dispatch a purchase when live product availability/price
        // cannot be verified. Keep the reservation and reconcile later.
        console.warn("ALAYHAMCELL_LIVE_PRODUCT_PREFLIGHT_UNVERIFIED", {
          orderId,
          reason: safeAlayhamDiagnostic(preflightError.code || preflightError.name || "PRODUCT_LOOKUP_FAILED"),
          supplierHttpStatus: Number(preflightError.statusCode) || Number(preflightError.supplierHttpStatus) || null
        });
        const pendingDetail = { customerMessage: "تعذر التحقق من توفر الخدمة وسعرها لدى المورد؛ بقي الطلب قيد المراجعة ولم يُرسل طلب شراء.", code: safeAlayhamDiagnostic(preflightError.code || preflightError.name || "PRODUCT_LOOKUP_FAILED") };
        const pending = await applyAlayhamOrderStatus(orderId, "unknown", pendingDetail, "");
        return { ...pending, status: pending.status || "processing", supplierStatus: "unknown", blocked: true };
      }
    }

    let supplierStatus = "unknown";
    let supplierOrderId = "";
    let detail = "لم تصل نتيجة مؤكدة من المورد؛ سيجري الاستعلام عن حالة الطلب.";
    try {
      // Supplier documentation supplied for this integration specifies GET for
      // /newOrder/{productId}/params. The browser calls this Render gateway with POST.
      const result = await alayhamRawGet(buildAlayhamOrderPath(productId, supplierQty, target, params, orderUuid));
      if (!result.httpOk) throw alayhamResponseError(result, "Supplier order dispatch");
      supplierOrderId = extractSupplierOrderId(result.data, orderUuid);
      supplierStatus = normalizeAlayhamStatus(result.data, orderUuid);
      detail = buildAlayhamStatusDetail(result.data, orderUuid, supplierStatus);
    } catch (err) {
      // Transport failures are ambiguous. Explicit documented supplier error codes are handled separately.
      const supplierCode = safeAlayhamDiagnostic(err.supplierCode || "");
      const supplierMessage = safeAlayhamDiagnostic(err.supplierMessage || "");
      const classified = classifyAlayhamApiErrorCode(supplierCode);
      if (classified === "reject") {
        supplierStatus = "reject";
        detail = { customerMessage: classifySupplierRejectionMessage(supplierMessage), code: supplierCode, ...(supplierMessage ? { message: supplierMessage } : {}) };
      } else if (classified === "wait") {
        supplierStatus = "wait";
        detail = { customerMessage: "\u0637\u0644\u0628 \u0627\u0644\u0645\u0648\u0631\u062f \u0625\u0639\u0627\u062f\u0629 \u0627\u0644\u0645\u062d\u0627\u0648\u0644\u0629 \u0628\u0639\u062f \u062f\u0642\u064a\u0642\u0629. \u0628\u0642\u064a \u0627\u0644\u0637\u0644\u0628 \u0642\u064a\u062f \u0627\u0644\u0645\u062a\u0627\u0628\u0639\u0629 \u0648\u0627\u0644\u062d\u062c\u0632 \u0645\u062d\u0641\u0648\u0638\u0627\u064b\u060c \u0648\u0644\u0645 \u062a\u064f\u0631\u0633\u0644 \u0625\u0639\u0627\u062f\u0629 \u0634\u0631\u0627\u0621 \u062a\u0644\u0642\u0627\u0626\u064a\u0629.", code: supplierCode, ...(supplierMessage ? { message: supplierMessage } : {}) };
      } else {
        detail = err.name === "AbortError" ? "\u0627\u0646\u062a\u0647\u062a \u0645\u0647\u0644\u0629 \u0627\u0644\u0645\u0648\u0631\u062f\u061b \u0627\u0644\u0646\u062a\u064a\u062c\u0629 \u063a\u064a\u0631 \u0645\u0624\u0643\u062f\u0629." : "\u062a\u0639\u0630\u0631 \u062a\u0623\u0643\u064a\u062f \u0627\u0633\u062a\u062c\u0627\u0628\u0629 \u0627\u0644\u0645\u0648\u0631\u062f\u061b \u0627\u0644\u0646\u062a\u064a\u062c\u0629 \u063a\u064a\u0631 \u0645\u0624\u0643\u062f\u0629.";
      }
      console.warn("AlayhamCell order dispatch result requires reconciliation:", { orderId, errorName: safeAlayhamDiagnostic(err.name || "Error"), errorCode: safeAlayhamDiagnostic(err.code || ""), supplierHttpStatus: Number(err.supplierHttpStatus) || null, supplierCode, supplierMessage, classified, timedOut: err.name === "AbortError" });
    }
    let applied;
    try {
      applied = await applyAlayhamOrderStatus(orderId, supplierStatus, detail, supplierOrderId);
      void refreshAlayhamAccountSnapshot(true).catch(err =>
        console.warn("AlayhamCell post-order balance refresh failed:", err.code || err.name || "Error")
      );
    } catch (err) {
      console.error("ALAYHAMCELL_ORDER_DISPATCH_STATUS_PERSIST_FAILED", {
        orderId,
        supplierStatus,
        errorName: safeAlayhamDiagnostic(err.name || "Error"),
        errorCode: safeAlayhamDiagnostic(err.code || "")
      });
      throw err;
    }
    console.info("ALAYHAMCELL_ORDER_DISPATCH_RESULT", {
      orderId,
      supplierStatus,
      orderStatus: applied.status || "unknown"
    });
    return { ...applied, supplierStatus: applied.supplierStatus || supplierStatus, supplierOrderId: applied.supplierOrderId || supplierOrderId };
  };
  const queued = alayhamPurchaseQueue.then(execute, execute);
  alayhamPurchaseQueue = queued.then(() => undefined, () => undefined);
  return queued;
}


const STORE_ALLOWED_NOTIFICATION_ORIGINS = new Set([
  STORE_ORIGIN,
  "https://ibnalarabstore.vercel.app",
  "https://ibnalarabstore-tammam2.vercel.app",
  "https://ibnalarabstore-git-main-tammam2.vercel.app"
]);
app.use("/api/notifications", (req, res, next) => {
  const origin = String(req.headers.origin || "");
  if (STORE_ALLOWED_NOTIFICATION_ORIGINS.has(origin)) res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  if (req.method !== "POST") return res.status(405).json({ ok: false, error: "Method not allowed." });
  next();
});
async function verifyNotificationEventToken(req) {
  const match = String(req.headers.authorization || "").match(/^Bearer\s+(.+)$/i);
  if (!match || !db) throw Object.assign(new Error("Authentication required."), { statusCode: 401 });
  const decoded = await admin.auth().verifyIdToken(match[1]);
  // Authentication, event ownership/recency, admin-role checks and durable
  // per-event deduplication protect these one-shot requests. Do not throttle
  // legitimate consecutive admin credits or browser retries with a global UID timer.
  return decoded;
}

// Event-driven only: invoked after a customer action; no polling or history scan.
app.post("/api/notifications/signup", async (req, res) => {
  try {
    const decoded = await verifyNotificationEventToken(req);
    const authUser = await admin.auth().getUser(decoded.uid);
    const createdAt = Date.parse(authUser.metadata.creationTime || "");
    if (!Number.isFinite(createdAt) || Date.now() - createdAt > 15 * 60 * 1000) {
      return res.status(403).json({ ok: false, error: "Signup event is no longer eligible." });
    }
    const message = "🆕 <b>تسجيل عميل جديد</b>\nالبريد: " + escapeHtml(authUser.email || "بدون بريد إلكتروني") +
      "\nمعرّف الحساب: <code>" + escapeHtml(decoded.uid) + "</code>";
    await sendEventNotification("signup_" + decoded.uid, message);
    return res.status(200).json({ ok: true });
  } catch (err) {
    console.warn("Telegram signup event notification failed:", err.code || err.statusCode || err.message);
    return res.status(err.statusCode || 503).json({ ok: false, error: "Notification could not be processed." });
  }
});


function formatOrderNotificationDateTime(value) {
  const date = value && typeof value.toDate === "function"
    ? value.toDate()
    : value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return { date: "غير متوفر", time: "غير متوفر" };
  return {
    date: new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Istanbul", day: "2-digit", month: "2-digit", year: "numeric" }).format(date),
    time: new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Istanbul", hour: "numeric", minute: "2-digit", hourCycle: "h12" }).format(date)
  };
}

app.post("/api/notifications/order", async (req, res) => {
  try {
    const decoded = await verifyNotificationEventToken(req);
    const orderId = String(req.body?.orderId || "");
    if (!/^[A-Za-z0-9_-]{1,150}$/.test(orderId)) return res.status(400).json({ ok: false, error: "Invalid order ID." });
    const orderSnap = await db.collection("orders").doc(orderId).get();
    if (!orderSnap.exists || String(orderSnap.get("userId")) !== decoded.uid ||
        orderSnap.get("fulfillment") !== "manual" || orderSnap.get("status") !== "pending") {
      return res.status(404).json({ ok: false, error: "New manual order not found." });
    }
    const order = orderSnap.data();
    const orderCreatedAt = order.createdAt && typeof order.createdAt.toMillis === "function" ? order.createdAt.toMillis() : Date.parse(order.createdAt || "");
    if (!Number.isFinite(orderCreatedAt) || Date.now() - orderCreatedAt > 15 * 60 * 1000 || orderCreatedAt > Date.now() + 60 * 1000) {
      return res.status(403).json({ ok: false, error: "Only newly created manual orders can trigger notifications." });
    }
    const orderDateTime = formatOrderNotificationDateTime(order.createdAt);
    const message = "📦 <b>طلب شحن خدمة جديد</b>\nرقم الطلب: <b>" + escapeHtml(order.displayId || orderId) +
      "</b>\nالخدمة: " + escapeHtml(order.serviceName || "غير محددة") +
      "\nالعميل: " + escapeHtml(order.customerName || decoded.uid) +
      "\nالكمية: " + escapeHtml(order.quantity ?? "—") +
      "\nالمعرّف / الحساب: " + escapeHtml(order.target || "—") +
      "\nالقيمة: <b>" + formatMoney(order.amount, order.currency) + "</b>" +
      "\n📅 التاريخ: " + escapeHtml(orderDateTime.date) +
      "\n🕒 الوقت: " + escapeHtml(orderDateTime.time) + " (توقيت تركيا)";
    await sendPushToUser(decoded.uid, {
      title: "تم استلام طلبك #" + String(order.displayId || orderId),
      body: "استلمنا طلب " + String(order.serviceName || "الخدمة") + " وسيتم التعامل معه.",
      kind: "order",
      orderId
    }, "customer-new-order:" + orderId).catch(err => {
      console.warn("Customer push for new manual order failed:", err.code || err.message);
    });
    await sendEventNotification("order_" + orderId, message);
    return res.status(200).json({ ok: true });
  } catch (err) {
    console.warn("Telegram manual order event notification failed:", err.code || err.statusCode || err.message);
    return res.status(err.statusCode || 503).json({ ok: false, error: "Notification could not be processed." });
  }
});

app.post("/api/notifications/admin-credit", async (req, res) => {
  try {
    const decoded = await verifyNotificationEventToken(req);
    const adminSnap = await db.collection("users").doc(decoded.uid).get();
    if (decoded.uid !== STORE_OWNER_ADMIN_UID || !adminSnap.exists || String(adminSnap.get("role") || "").toLowerCase() !== "admin") {
      return res.status(403).json({ ok: false, error: "Administrator access required." });
    }
    const transactionId = String(req.body?.transactionId || "");
    if (!/^[A-Za-z0-9_-]{1,150}$/.test(transactionId)) {
      return res.status(400).json({ ok: false, error: "Invalid wallet transaction ID." });
    }
    const transactionSnap = await db.collection("walletTransactions").doc(transactionId).get();
    if (!transactionSnap.exists) return res.status(404).json({ ok: false, error: "Wallet credit transaction not found." });
    const credit = transactionSnap.data();
    if (credit.type !== "admin_credit" || String(credit.createdBy || "") !== decoded.uid ||
        !credit.userId || !Number.isFinite(Number(credit.amount)) || Number(credit.amount) <= 0) {
      return res.status(403).json({ ok: false, error: "This transaction is not an authorized administrator credit." });
    }
    const createdAt = credit.createdAt && typeof credit.createdAt.toMillis === "function"
      ? credit.createdAt.toMillis() : Date.parse(credit.createdAt || "");
    if (!Number.isFinite(createdAt) || Date.now() - createdAt > 15 * 60 * 1000 || createdAt > Date.now() + 60 * 1000) {
      return res.status(403).json({ ok: false, error: "Only newly committed wallet credits can trigger notifications." });
    }
    const [customerSnap, walletSnap] = await Promise.all([
      db.collection("users").doc(String(credit.userId)).get(),
      db.collection("wallets").doc(String(credit.userId)).get()
    ]);
    const customer = customerSnap.exists ? customerSnap.data() : {};
    const walletType = walletSnap.exists ? walletSnap.get("walletType") : "prepaid";
    const appliedToDebt = Math.max(0, Number(credit.amountAppliedToDebt || 0));
    const balanceAdded = Math.max(0, Number(credit.amount) - appliedToDebt);
    const message = [
      "💳 <b>إضافة رصيد من الإدارة</b>",
      "العميل: " + escapeHtml(customer.displayName || customer.customerName || customer.email || credit.userId),
      "رقم الحساب: <code>" + escapeHtml(customer.accountNumber ?? "غير متوفر") + "</code>",
      "نوع المحفظة: " + (walletType === "postpaid" ? "آجلة الدفع" : "مسبقة الدفع"),
      "المبلغ: <b>" + formatMoney(credit.amount, credit.currency) + "</b>",
      ...(appliedToDebt > 0 ? ["المستخدم لسداد الدين: " + formatMoney(appliedToDebt, credit.currency)] : []),
      "الرصيد المضاف فعلياً: <b>" + formatMoney(balanceAdded, credit.currency) + "</b>"
    ].join("\n");
    await sendPushToUser(String(credit.userId), {
      title: "تحديث محفظتك",
      body: balanceAdded > 0
        ? "أضافت الإدارة " + formatMoney(balanceAdded, credit.currency) + " إلى رصيدك المتاح."
        : "تم تسجيل دفعة إلى محفظتك واستخدامها لتسديد الدين.",
      kind: "wallet"
    }, "admin-wallet-credit:" + transactionId).catch(err => {
      console.warn("Customer push for administrator wallet credit failed:", err.code || err.message);
    });
    await sendEventNotification("admin_credit_" + transactionId, message);
    return res.status(200).json({ ok: true });
  } catch (err) {
    console.warn("Telegram administrator wallet-credit notification failed:", err.code || err.statusCode || err.message);
    return res.status(err.statusCode || 503).json({ ok: false, error: "Notification could not be processed." });
  }
});

const adminMessageHandlers = createAdminMessageHandlers({ db, verifyNotificationEventToken, sendPushToUser, sendPushToAll, ownerAdminUid: STORE_OWNER_ADMIN_UID });
app.post("/api/notifications/direct-message", adminMessageHandlers.directMessage);
app.post("/api/notifications/announcement", adminMessageHandlers.announcement);

app.post("/api/notifications/order-status", async (req, res) => {
  try {
    const decoded = await verifyNotificationEventToken(req);
    const adminSnap = await db.collection("users").doc(decoded.uid).get();
    if (decoded.uid !== STORE_OWNER_ADMIN_UID || !adminSnap.exists || !["admin", "Admin"].includes(String(adminSnap.get("role") || ""))) {
      return res.status(403).json({ ok: false, error: "Administrator access required." });
    }
    const orderId = String(req.body?.orderId || "");
    if (!/^[A-Za-z0-9_-]{1,150}$/.test(orderId)) return res.status(400).json({ ok: false, error: "Invalid order ID." });
    const orderSnap = await db.collection("orders").doc(orderId).get();
    if (!orderSnap.exists) return res.status(404).json({ ok: false, error: "Order not found." });
    const order = orderSnap.data();
    const status = String(order.status || "");
    if (!["processing", "completed", "rejected"].includes(status) || String(order.reviewedBy || "") !== decoded.uid) {
      return res.status(403).json({ ok: false, error: "This order status change is not authorized for this administrator." });
    }
    const reviewedAt = order.reviewedAt && typeof order.reviewedAt.toMillis === "function"
      ? order.reviewedAt.toMillis() : Date.parse(order.reviewedAt || "");
    if (!Number.isFinite(reviewedAt) || Date.now() - reviewedAt > 15 * 60 * 1000 || reviewedAt > Date.now() + 60 * 1000) {
      return res.status(403).json({ ok: false, error: "Only recent order status changes can trigger notifications." });
    }
    await sendPushToUser(String(order.userId || ""), {
      title: "تحديث الطلب #" + String(order.displayId || orderId),
      body: status === "processing"
        ? "بدأ تنفيذ طلبك."
        : status === "completed"
          ? "اكتمل تنفيذ طلبك بنجاح."
          : "تم رفض طلبك وإعادة المبلغ المحجوز إلى محفظتك.",
      kind: "order",
      orderId
    }, "admin-order-status:" + orderId + ":" + status + ":" + reviewedAt)
      .catch(err => console.warn("Customer push for administrator order status failed:", err.code || err.message));
    return res.status(200).json({ ok: true });
  } catch (err) {
    console.warn("Order status push event failed:", err.code || err.statusCode || err.message);
    return res.status(err.statusCode || 503).json({ ok: false, error: "Notification could not be processed." });
  }
});

app.post("/api/notifications/deposit-status", async (req, res) => {
  try {
    const decoded = await verifyNotificationEventToken(req);
    const adminSnap = await db.collection("users").doc(decoded.uid).get();
    if (decoded.uid !== STORE_OWNER_ADMIN_UID || !adminSnap.exists || !["admin", "Admin"].includes(String(adminSnap.get("role") || ""))) {
      return res.status(403).json({ ok: false, error: "Administrator access required." });
    }
    const requestId = String(req.body?.requestId || "");
    if (!/^[A-Za-z0-9_-]{1,150}$/.test(requestId)) return res.status(400).json({ ok: false, error: "Invalid deposit request ID." });
    const depositSnap = await db.collection("depositRequests").doc(requestId).get();
    if (!depositSnap.exists) return res.status(404).json({ ok: false, error: "Deposit request not found." });
    const deposit = depositSnap.data();
    const status = String(deposit.status || "");
    if (!["approved", "rejected"].includes(status) || String(deposit.reviewedBy || "") !== decoded.uid) {
      return res.status(403).json({ ok: false, error: "This deposit decision is not authorized for this administrator." });
    }
    const reviewedAt = deposit.reviewedAt && typeof deposit.reviewedAt.toMillis === "function"
      ? deposit.reviewedAt.toMillis() : Date.parse(deposit.reviewedAt || "");
    if (!Number.isFinite(reviewedAt) || Date.now() - reviewedAt > 15 * 60 * 1000 || reviewedAt > Date.now() + 60 * 1000) {
      return res.status(403).json({ ok: false, error: "Only recent deposit decisions can trigger notifications." });
    }
    const amountText = formatMoney(deposit.amount, deposit.currency);
    await sendPushToUser(String(deposit.userId || ""), {
      title: status === "approved" ? "تم قبول طلب الإيداع" : "تم رفض طلب الإيداع",
      body: status === "approved"
        ? "تمت الموافقة على طلب الإيداع بقيمة " + amountText + " وتحديث محفظتك."
        : "تم رفض طلب الإيداع بقيمة " + amountText + ". يمكنك مراجعة التفاصيل داخل المتجر.",
      kind: "deposit",
      requestId
    }, "admin-deposit-status:" + requestId + ":" + status + ":" + reviewedAt)
      .catch(err => console.warn("Customer push for deposit decision failed:", err.code || err.message));
    return res.status(200).json({ ok: true });
  } catch (err) {
    console.warn("Deposit status push event failed:", err.code || err.statusCode || err.message);
    return res.status(err.statusCode || 503).json({ ok: false, error: "Notification could not be processed." });
  }
});

app.post("/api/notifications/deposit", async (req, res) => {
  try {
    const decoded = await verifyNotificationEventToken(req);
    const requestId = String(req.body?.requestId || "");
    if (!/^[A-Za-z0-9_-]{1,150}$/.test(requestId)) return res.status(400).json({ ok: false, error: "Invalid deposit request ID." });
    const depositSnap = await db.collection("depositRequests").doc(requestId).get();
    if (!depositSnap.exists || String(depositSnap.get("userId")) !== decoded.uid || depositSnap.get("status") !== "pending") {
      return res.status(404).json({ ok: false, error: "Deposit request not found." });
    }
    const deposit = depositSnap.data();
    const depositCreatedAt = deposit.createdAt && typeof deposit.createdAt.toMillis === "function" ? deposit.createdAt.toMillis() : Date.parse(deposit.createdAt || "");
    if (!Number.isFinite(depositCreatedAt) || Date.now() - depositCreatedAt > 15 * 60 * 1000 || depositCreatedAt > Date.now() + 60 * 1000) {
      return res.status(403).json({ ok: false, error: "Only newly created deposit requests can trigger notifications." });
    }
    const message = "💰 <b>طلب إضافة رصيد جديد</b>\nرقم الطلب: <b>" + escapeHtml(deposit.displayId || requestId) +
      "</b>\nالمبلغ: <b>" + formatMoney(deposit.amount, deposit.currency) +
      "</b>\nالطريقة: " + escapeHtml(deposit.method || "غير محددة") +
      "\nالعميل: <code>" + escapeHtml(decoded.uid) + "</code>";
    await sendPushToUser(decoded.uid, {
      title: "تم استلام طلب الإيداع",
      body: "استلمنا طلب إيداع بقيمة " + formatMoney(deposit.amount, deposit.currency) + " وسيتم مراجعته.",
      kind: "deposit",
      requestId
    }, "customer-new-deposit:" + requestId).catch(err => {
      console.warn("Customer push for new deposit request failed:", err.code || err.message);
    });
    await sendEventNotification("deposit_" + requestId, message);
    return res.status(200).json({ ok: true });
  } catch (err) {
    console.warn("Telegram deposit event notification failed:", err.code || err.statusCode || err.message);
    return res.status(err.statusCode || 503).json({ ok: false, error: "Notification could not be processed." });
  }
});

app.post("/api/store/prices", requireStoreCustomer, async (req, res) => {
  try {
    const snapshot = await getApprovedCatalogSnapshot({ allowStale: true });
    const { calculateServicePackagePrice, resolveUserMarkup } = await pricingCorePromise;
    const prices = {};
    const unavailableServiceIds = [];
    for (const entry of snapshot.services) {
      if (entry.privateService.provider !== "alayhamcell") continue;
      if (entry.privateService.pricePending === true || approvedCatalogPricePendingIds.has(String(entry.privateService.supplierProductId || ""))) {
        unavailableServiceIds.push(entry.id);
        continue;
      }
      try {
        const markup = resolveUserMarkup(req.storeProfile, entry.id);
        if (!markup.hasPercentageMarkup && !(req.storeUid === STORE_OWNER_ADMIN_UID && ["admin", "Admin"].includes(String(req.storeProfile.role || "")))) {
          unavailableServiceIds.push(entry.id);
          continue;
        }
        prices[entry.id] = calculateServicePackagePrice({
          service: entry.privateService,
          profile: req.storeProfile,
          serviceId: entry.id
        });
      } catch (_) {
        // A bad fixed/custom price blocks only this service, never the whole catalog.
        unavailableServiceIds.push(entry.id);
      }
    }
    return res.status(200).json({ ok: true, prices, unavailableServiceIds, catalogRevision: snapshot.revision });
  } catch (err) {
    console.error("Customer catalog pricing failed:", err.code || err.name || "Error");
    return res.status(503).json({ ok: false, error: "تعذر حساب أسعار خدمات المورد لهذا الحساب حالياً." });
  }
});

app.post("/api/store/orders", requireStoreCustomer, async (req, res) => {
  const uid = req.storeUid;
  const requestId = String(req.body?.requestId || "");
  const serviceId = String(req.body?.serviceId || "");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)) {
    return res.status(400).json({ ok: false, error: "معرّف الطلب غير صالح. أعد المحاولة." });
  }
  if (!serviceId || serviceId.length > 180) return res.status(400).json({ ok: false, error: "الخدمة المحددة غير صالحة." });
  if (serviceId === YAAHLAN_PHONE_SERVICE_ID) {
    try {
      req.yaahlanServiceSettings = await getYaahlanCatalogSettings();
    } catch (err) {
      console.warn("Yaahlan order settings check failed:", err.code || err.name || "Error");
      return res.status(503).json({ ok: false, error: "تعذر التحقق من إعدادات خدمة يا أهلاً حالياً. لم يتم إنشاء الطلب." });
    }
    return createYaahlanPhoneOrder(req, res, uid, requestId);
  }
  const orderRef = db.collection("orders").doc(requestId);
  let approvedCatalogEntry = null;
  let approvedCatalogRevision = null;
  let approvedCatalogLookupError = null;
  try {
    const snapshot = await getApprovedCatalogSnapshot();
    approvedCatalogEntry = snapshot.services.find(item => item.id === serviceId) || null;
    approvedCatalogRevision = snapshot.revision;
  } catch (err) {
    // Existing idempotent orders remain readable if GitHub is temporarily unavailable.
    approvedCatalogLookupError = err;
    console.warn("Approved catalog order lookup failed:", err.statusCode || err.name || "Error");
  }
  try {
    const prepared = await db.runTransaction(async tx => {
      const existingSnap = await tx.get(orderRef);
      if (existingSnap.exists) {
        const existing = existingSnap.data();
        if (String(existing.userId) !== uid) throw new Error("هذا المعرّف مرتبط بحساب آخر.");
        return { existing: true, status: existing.status, supplierStatus: existing.supplierStatus || "unknown" };
      }
      if (approvedCatalogLookupError) {
        throw new Error("تعذر التحقق من القائمة المعتمدة. لم يتم إنشاء الطلب أو حجز أي مبلغ.");
      }
      if (!approvedCatalogEntry) {
        throw new Error("المنتج غير موجود ضمن القائمة المعتمدة أو لم يعد متاحاً.");
      }
      const userRef = db.collection("users").doc(uid);
      const walletRef = db.collection("wallets").doc(uid);
      const counterRef = db.collection("counters").doc("orders");
      const [userSnap, walletSnap, counterSnap] = await Promise.all([
        tx.get(userRef), tx.get(walletRef), tx.get(counterRef)
      ]);
      if (!userSnap.exists || !walletSnap.exists) throw new Error("بيانات العميل أو المحفظة غير مكتملة.");
      const service = approvedCatalogEntry.privateService;
      const user = userSnap.data(), wallet = walletSnap.data();
      if (service.pricePending === true || approvedCatalogPricePendingIds.has(String(service.supplierProductId || ""))) {
        throw new Error("تم تعليق هذه الخدمة مؤقتاً حتى التحقق من سعر المورد الجديد. جرّب بعد قليل.");
      }
      if (service.provider !== "alayhamcell" || service.enabled !== true ||
          service.supplierAvailable !== true || service.supplierOrderable !== true || service.supplierUnavailable === true) {
        throw new Error("الخدمة غير متاحة حالياً لدى المورد.");
      }
      const productId = String(service.supplierProductId || "").trim();
      const productType = String(service.supplierProductType || "").toLowerCase();
      if (!productId || !["package", "amount", "specificpackage"].includes(productType)) {
        throw new Error("بيانات المنتج لدى المورد غير مكتملة أو نوع المنتج غير مدعوم.");
      }
      const isCustomAmount = service.allowCustomAmount === true;
      const requestedAmount = Number(req.body?.amount);
      const customerQty = isCustomAmount ? requestedAmount : Number(req.body?.quantity);
      const qtyOptions = service.supplierQtyValues;
      const hasFractionalSupplierOptions = Array.isArray(qtyOptions)
        ? qtyOptions.some(value => Number.isFinite(Number(value)) && !Number.isInteger(Number(value)))
        : !!qtyOptions && typeof qtyOptions === "object" && !Array.isArray(qtyOptions) &&
          ["min", "max", "step"].some(key => qtyOptions[key] !== undefined &&
            Number.isFinite(Number(qtyOptions[key])) && !Number.isInteger(Number(qtyOptions[key])));
      const decimalSupplierAmount = !isCustomAmount && hasFractionalSupplierOptions;
      const validCustomerQuantity = decimalSupplierAmount
        ? Number.isFinite(customerQty) && customerQty > 0
        : Number.isSafeInteger(customerQty);
      if (isCustomAmount) {
        if (!Number.isFinite(requestedAmount) || requestedAmount <= 0 || requestedAmount > 100000000 ||
            requestedAmount < Number(service.minimumOrderAmount ?? 1)) throw new Error("المبلغ المطلوب غير صالح أو أقل من الحد الأدنى.");
      } else if (!validCustomerQuantity || customerQty < 1 || customerQty > 100000000) {
        throw new Error("الكمية المطلوبة غير صالحة.");
      }
      const supplierQty = customerQty;
      const { decimalMultiply, decimalMultiplyToNumberAtLeast, decimalCompare, decimalAddToNumberAtLeast, decimalSubtract } = await decimalMathPromise;
      const supplierUnitPrice = Number(service.supplierPrice);
      if (!Number.isFinite(supplierUnitPrice) || supplierUnitPrice <= 0) {
        throw new Error("بيانات تكلفة الخدمة لدى المورد غير مكتملة.");
      }
      const supplierCost = decimalMultiply(service.supplierPrice, supplierQty);
      if (decimalCompare(supplierCost, "0") <= 0 || decimalCompare(supplierCost, "100000000000") > 0) {
        throw new Error("تعذر التحقق من تكلفة الخدمة لدى المورد.");
      }
      if (Array.isArray(qtyOptions) && !qtyOptions.map(Number).includes(supplierQty)) throw new Error("الكمية أو المبلغ غير موجود ضمن خيارات المنتج.");
      if (qtyOptions && typeof qtyOptions === "object" && !Array.isArray(qtyOptions)) {
        if (qtyOptions.min === undefined || qtyOptions.max === undefined) throw new Error("خيارات كمية المنتج غير مكتملة لدى المورد.");
        const min = Number(qtyOptions.min), max = Number(qtyOptions.max);
        if (!Number.isFinite(min) || !Number.isFinite(max) || min <= 0 || max < min || supplierQty < min || supplierQty > max ||
            (!decimalSupplierAmount && !isCustomAmount && (!Number.isSafeInteger(min) || !Number.isSafeInteger(max)))) throw new Error("الكمية أو المبلغ خارج حدود المنتج.");
      }
      if (!isCustomAmount && !qtyOptions && customerQty !== 1) throw new Error("هذا المنتج يقبل كمية واحدة فقط.");

      const requiredParams = Array.isArray(service.supplierParams) ? service.supplierParams.map(v => String(v).trim()).filter(Boolean) : [];
      const submittedParams = req.body?.supplierParams && typeof req.body.supplierParams === "object" && !Array.isArray(req.body.supplierParams) ? req.body.supplierParams : {};
      const safeParams = {};
      for (const key of requiredParams) {
        const value = String(submittedParams[key] ?? "").trim();
        if (!value || value.length > 500 || /[\u0000-\u001F\u007F]/.test(value)) throw new Error("يرجى إدخال بيانات المنتج المطلوبة بشكل صحيح: " + key);
        safeParams[key] = value;
      }
      const target = String(req.body?.target || "").trim().slice(0, 500);
      const requiresPlayerId = requiredParams.some(isSupplierPlayerIdParam);
      if (requiresPlayerId && !resolveSupplierPlayerId(target, safeParams)) {
        throw new Error("معرّف اللاعب غير صالح؛ أدخل أرقام المعرّف فقط دون أسماء أو كلمات.");
      }
      if (!requiredParams.length && !target && productType !== "amount") throw new Error("بيانات العميل المطلوبة غير مكتملة.");

      const { calculateOrderPricing, resolveUserMarkup } = await pricingCorePromise;
      const markup = resolveUserMarkup(user, serviceId);
      if (!markup.hasPercentageMarkup && !(uid === STORE_OWNER_ADMIN_UID && ["admin", "Admin"].includes(String(user.role || "")))) {
        throw new Error("لم تحدد الإدارة نسبة ربح لهذا الحساب؛ لا يمكن عرض أو شراء خدمات المورد.");
      }
      const pricing = calculateOrderPricing({
        service,
        profile: user,
        serviceId,
        quantity: customerQty,
        requestedAmount: isCustomAmount ? requestedAmount : null
      });
      const packageQuantity = pricing.packageQuantity;
      const salePrice = pricing.packagePrice;
      const unitPrice = pricing.unitPrice;
      const serviceFee = pricing.serviceFee;
      const total = pricing.total;
      const currency = String(service.currency || "");
      if (!["TRY", "USD", "SYP"].includes(currency)) throw new Error("عملة سعر البيع غير مدعومة.");
      if (decimalCompare(total, supplierCost) < 0) {
        throw new Error("إجمالي العميل أقل من تكلفة المورد الفعلية؛ تم إيقاف الطلب لحماية المتجر.");
      }
      if (decimalCompare(salePrice, service.supplierPrice) < 0) {
        throw new Error("السعر الخاص بهذا العميل أقل من تكلفة المورد؛ تم إيقاف الطلب لحماية المتجر.");
      }

      let paymentCurrency = currency;
      let paymentTotal = total;
      let rates = null;
      const walletType = wallet.walletType || "prepaid";
      const currentReserved = Number(wallet.reservedBalances?.[currency] || 0);
      if (walletType === "prepaid") {
        const currentAvailable = Number(wallet.balances?.[currency] || 0) - currentReserved;
        if (!Number.isFinite(currentAvailable) || currentAvailable < 0) throw new Error("بيانات رصيد المحفظة غير سليمة.");
        if (decimalCompare(wallet.balances?.[currency] || 0, decimalAddToNumberAtLeast(currentReserved, total)) < 0) {
          const ratesSnap = await tx.get(db.collection("settings").doc("exchangeRates"));
          rates = ratesSnap.exists ? ratesSnap.data() : null;
          if (!rates || Number(rates.usdToTry) <= 0 || Number(rates.usdToSyp) <= 0 ||
              !Number.isFinite(Number(rates.usdToTry)) || !Number.isFinite(Number(rates.usdToSyp))) {
            throw new Error("رصيدك بالعملة المطلوبة غير كافٍ، وأسعار الصرف غير مضبوطة للدفع بعملة أخرى.");
          }
          const alternatives = (await Promise.all(["USD", "TRY", "SYP"].filter(code => code !== currency)
            .map(async code => ({ code, amount: await convertWalletCurrencyAmount(total, currency, code, rates) }))))
            .filter(item => item.amount !== null &&
              decimalCompare(wallet.balances?.[item.code] || 0, decimalAddToNumberAtLeast(wallet.reservedBalances?.[item.code] || 0, item.amount)) >= 0);
          if (!alternatives.length) throw new Error("رصيدك المتاح غير كافٍ بالعملة المطلوبة أو العملات البديلة.");
          paymentCurrency = alternatives[0].code;
          paymentTotal = Number(alternatives[0].amount);
        }
      } else if (walletType === "postpaid") {
        const limitCurrency = String(wallet.creditLimitCurrency || "TRY");
        if (limitCurrency !== currency) {
          const ratesSnap = await tx.get(db.collection("settings").doc("exchangeRates"));
          rates = ratesSnap.exists ? ratesSnap.data() : null;
          if (!rates || Number(rates.usdToTry) <= 0 || Number(rates.usdToSyp) <= 0 ||
              !Number.isFinite(Number(rates.usdToTry)) || !Number.isFinite(Number(rates.usdToSyp))) {
            throw new Error("أسعار الصرف غير مضبوطة للتحويل إلى عملة الحد الائتماني.");
          }
          const converted = await convertWalletCurrencyAmount(total, currency, limitCurrency, rates);
          if (converted === null) throw new Error("تعذر تحويل الطلب إلى عملة الحد الائتماني.");
          paymentCurrency = limitCurrency;
          paymentTotal = converted;
        }
      }
      const reservation = planWalletReservation(wallet, paymentCurrency, paymentTotal);
      const reservedBalances = reservation.reservedBalances;
      const paymentFactor = paymentTotal / total;
      const paymentTotalExact = paymentCurrency === currency ? pricing.totalExact : String(paymentTotal);
      const paymentUnitPriceExact = paymentCurrency === currency ? pricing.unitPriceExact : String(unitPrice * paymentFactor);
      const serviceProfitExact = decimalSubtract(pricing.totalExact, supplierCost);
      const displayId = (counterSnap.exists ? Number(counterSnap.data().value) : 499) + 1;
      const targetLabel = requiredParams.length
        ? requiredParams.map(key => key + ": " + safeParams[key]).join(" | ")
        : (target || "لا يتطلب بيانات إضافية");
      tx.update(walletRef, { reservedBalances, lastReservationOrderId: requestId, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
      tx.set(counterRef, { value: displayId, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
      tx.set(db.collection("counterMetadata").doc("orders"), { lastDocumentId: requestId, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
      const orderCreatedAt = admin.firestore.Timestamp.now();
      tx.set(orderRef, {
        displayId, userId: uid, customerEmail: String(user.email || "").slice(0, 254),
        customerName: String(user.displayName || user.customerName || "").slice(0, 160),
        serviceId, serviceName: String(service.name || ""), target: targetLabel,
        quantity: customerQty, supplierQuantity: supplierQty, packageQuantity,
        unitPrice: unitPrice * paymentFactor, unitPriceExact: paymentUnitPriceExact,
        serviceFee: serviceFee * paymentFactor, serviceFeeExact: paymentCurrency === currency ? pricing.serviceFeeExact : String(serviceFee * paymentFactor),
        amount: paymentTotal, amountExact: paymentTotalExact,
        reservedAmount: paymentTotal, reservedAmountExact: paymentTotalExact,
        serviceAmount: total, serviceAmountExact: pricing.totalExact,
        serviceCurrency: currency, exchangeRate: paymentFactor,
        reservationStatus: "held",
        fulfillment: "api", currency: paymentCurrency, status: "processing",
        supplierStatus: "dispatching", supplierOrderUuid: requestId,
        supplierProductId: productId, supplierProductType: productType,
        ...(approvedCatalogRevision ? { catalogRevision: approvedCatalogRevision, catalogSource: "approved-private-catalog" } : {}),
        supplierParams: safeParams, createdAt: orderCreatedAt,
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });
      tx.create(db.collection("orderFinancials").doc(requestId), {
        orderId: requestId, userId: uid, displayId, serviceId,
        supplierProductId: productId, supplierCostExact: supplierCost,
        saleAmountExact: pricing.totalExact, grossProfitExact: serviceProfitExact,
        currency, walletCurrency: paymentCurrency, walletAmountExact: paymentTotalExact,
        markupPercent: pricing.appliedMarkupPercent, createdAt: orderCreatedAt
      });
      return { existing: false, productId, supplierQty, supplierCost, serviceAmount: total, serviceCurrency: currency, target: targetLabel, quantity: customerQty, createdAt: orderCreatedAt.toDate().toISOString(), safeParams, displayId, serviceName: String(service.name || ""), customerName: String(user.displayName || user.customerName || user.email || uid), amount: paymentTotal, currency: paymentCurrency };
    });

    if (prepared.existing) {
      return res.status(200).json({ ok: true, duplicate: true, orderId: requestId, status: prepared.status, supplierStatus: prepared.supplierStatus });
    }
    try {
      await sendEventNotification("order_" + requestId,
        "📦 <b>طلب شحن خدمة جديد</b>\nرقم الطلب: <b>" + escapeHtml(prepared.displayId || requestId) +
        "</b>\nالخدمة: " + escapeHtml(prepared.serviceName) +
        "\nالعميل: " + escapeHtml(prepared.customerName) +
        "\nالكمية: " + escapeHtml(prepared.quantity ?? "—") +
        "\nالمعرّف / الحساب: " + escapeHtml(prepared.target || "—") +
        "\nالقيمة: <b>" + formatMoney(prepared.amount, prepared.currency) + "</b>" +
        "\n📅 التاريخ: " + escapeHtml(formatOrderNotificationDateTime(prepared.createdAt).date) +
        "\n🕒 الوقت: " + escapeHtml(formatOrderNotificationDateTime(prepared.createdAt).time) + " (توقيت تركيا)");
    } catch (notificationError) {
      // Notification failure must never prevent the actual supplier dispatch.
      console.warn("Telegram order event notification failed:", notificationError.code || notificationError.message);
    }

    if (!shouldDispatchSupplierOrder(prepared)) {
      return res.status(200).json({ ok: true, duplicate: true, orderId: requestId, status: "processing", supplierStatus: "unknown" });
    }
    const result = await dispatchAlayhamOrder(requestId, requestId, prepared.productId, prepared.supplierQty, prepared.target, prepared.safeParams, prepared.supplierCost, prepared.serviceAmount, prepared.serviceCurrency);
    return res.status(200).json({ ok: true, orderId: requestId, status: result.status || "processing", supplierStatus: result.supplierStatus || "unknown", supplierOrderId: result.supplierOrderId || "", ...(result.blocked ? { blocked: true } : {}) });
  } catch (err) {
    const message = String(err.message || "تعذر إنشاء الطلب.");
    const knownValidation = /غير متاحة|غير مكتملة|غير صالح|غير مدعوم|غير موجود|خارج حدود|يقبل كمية|أدخل|إدخال|المبلغ|الكمية|بيانات العميل|رصيدك|الحد الائتماني|نوع المحفظة|معرّف مرتبط/.test(message);
    const errorCode = String(err.code || err.name || "Error").toLowerCase();
    const quotaExceeded = errorCode === "8" || errorCode.includes("resource-exhausted") || errorCode.includes("quota");
    console.error("AlayhamCell customer order failed:", errorCode, message.slice(0, 180));
    if (quotaExceeded) {
      return res.status(503).json({ ok: false, error: "خدمة الطلبات متوقفة مؤقتاً بسبب بلوغ حد استخدام قاعدة البيانات. لم يتم إنشاء الطلب أو حجز أي مبلغ؛ يرجى المحاولة بعد استعادة الخدمة." });
    }
    return res.status(knownValidation ? 400 : 503).json({ ok: false, error: message.slice(0, 220) });
  }
});

async function checkAlayhamOrder(orderId, orderData) {
  if (["completed", "rejected"].includes(String(orderData.status || ""))) {
    return { terminal: true, status: String(orderData.status) };
  }
  const orderUuid = String(orderData.supplierOrderUuid || "");
  const lookup = buildSupplierStatusLookup(orderData);
  if (!lookup) return { skipped: true };
  const supplierLookupId = lookup.id;
  const query = new URLSearchParams();
  // uuid=1 is only for our order_uuid. Supplier-issued IDs must be checked
  // as ordinary supplier order IDs, without the UUID flag.
  query.set("orders", JSON.stringify([supplierLookupId]));
  if (lookup.useUuid) query.set("uuid", "1");
  try {
    const result = await alayhamRawGet("/client/api/check?" + query.toString());
    if (!result.httpOk) throw alayhamResponseError(result, "Supplier status check");
    const supplierOrderId = extractSupplierOrderId(result.data, orderUuid);
    const supplierStatus = normalizeAlayhamStatus(result.data, supplierLookupId);
    const detail = buildAlayhamStatusDetail(result.data, supplierLookupId, supplierStatus);
    const applied = await applyAlayhamOrderStatus(orderId, supplierStatus, detail, supplierOrderId);
    console.info("ALAYHAMCELL_ORDER_CHECK_RESULT", {
      orderId,
      supplierStatus,
      orderStatus: applied.status || "unknown",
      reservationReleased: applied.released === true
    });
    return { ...applied, supplierStatus: applied.supplierStatus || supplierStatus };
  } catch (err) {
    console.warn("AlayhamCell status check failed:", {
      orderId,
      errorName: safeAlayhamDiagnostic(err.name || "Error"),
      errorCode: safeAlayhamDiagnostic(err.code || ""),
      supplierHttpStatus: Number(err.supplierHttpStatus) || null,
      supplierCode: safeAlayhamDiagnostic(err.supplierCode || ""),
      supplierMessage: safeAlayhamDiagnostic(err.supplierMessage || ""),
      timedOut: err.name === "AbortError"
    });
    await db.collection("orders").doc(orderId).update({
      supplierLastCheckError: err.name === "AbortError" ? "timeout" : "connection_error",
      supplierCheckedAt: admin.firestore.FieldValue.serverTimestamp()
    }).catch(() => {});
    return { uncertain: true };
  }
}

const supplierStatusCheckRateLimits = new Map();
app.post("/api/admin/orders/reconcile", requireStoreAdmin, async (req, res) => {
  const orderIds = Array.isArray(req.body?.orderIds) ? [...new Set(req.body.orderIds.map(value => String(value || "").trim()))] : [];
  if (!orderIds.length || orderIds.length > 10 || orderIds.some(id => !/^[A-Za-z0-9_-]{1,150}$/.test(id))) {
    return res.status(400).json({ ok: false, error: "اختر من 1 إلى 10 طلبات صالحة للفحص." });
  }
  if (!process.env.ALAYHAMCELL_API_TOKEN) return res.status(503).json({ ok: false, error: "اتصال المورد غير مهيأ على الخادم." });
  const now = Date.now();
  const previous = manualOrderReconcileLimits.get(req.storeAdminUid) || 0;
  if (now - previous < 60000) {
    return res.status(429).json({ ok: false, error: "يمكن تنفيذ الفحص اليدوي مرة كل 60 ثانية لحماية حصة Firebase." });
  }
  if (manualOrderReconcileRunning) return res.status(409).json({ ok: false, error: "يوجد فحص طلبات جارٍ حالياً. انتظر حتى ينتهي." });
  manualOrderReconcileLimits.set(req.storeAdminUid, now);
  manualOrderReconcileRunning = true;
  try {
    const results = [];
    for (const orderId of orderIds) {
      const ref = db.collection("orders").doc(orderId);
      const snap = await ref.get();
      if (!snap.exists) {
        results.push({ orderId, outcome: "not_found" });
        continue;
      }
      const order = snap.data();
      if (order.status !== "processing" || order.fulfillment !== "api" ||
          ["reject", "rejected"].includes(String(order.supplierStatus || ""))) {
        results.push({ orderId, outcome: "skipped" });
        continue;
      }
      const result = await checkAlayhamOrder(orderId, order);
      results.push({
        orderId,
        outcome: result?.supplierStatus === "reject" ? "rejected" :
          result?.supplierStatus === "accept" ? "accepted" :
          result?.supplierStatus === "wait" ? "waiting" :
          result?.uncertain ? "uncertain" : "checked",
        supplierStatus: result?.supplierStatus || "unknown"
      });
    }
    const rejected = results.filter(item => item.outcome === "rejected").length;
    return res.status(200).json({ ok: true, checked: results.length, rejected, results });
  } catch (err) {
    console.warn("Manual AlayhamCell order check failed:", err.code || err.name || "Error");
    return res.status(503).json({ ok: false, error: "تعذر إكمال الفحص اليدوي. تحقق من الاتصال ثم أعد المحاولة لاحقاً." });
  } finally {
    manualOrderReconcileRunning = false;
  }
});

app.post("/api/store/orders/:orderId/check", requireStoreCustomer, async (req, res) => {
  try {
    const orderId = String(req.params.orderId || "").trim();
    if (!/^[A-Za-z0-9_-]{1,150}$/.test(orderId)) {
      return res.status(400).json({ ok: false, error: "معرّف الطلب غير صالح." });
    }
    const rateKey = req.storeUid + ":" + orderId;
    const now = Date.now();
    const previous = supplierStatusCheckRateLimits.get(rateKey) || 0;
    if (now - previous < 30000) {
      return res.status(429).json({ ok: false, error: "يمكن فحص حالة هذا الطلب مرة كل 30 ثانية لتقليل الاستدعاءات وحماية الحصة." });
    }
    supplierStatusCheckRateLimits.set(rateKey, now);
    if (supplierStatusCheckRateLimits.size > 5000) {
      for (const [key, timestamp] of supplierStatusCheckRateLimits) {
        if (now - timestamp >= 30000) supplierStatusCheckRateLimits.delete(key);
      }
    }
    const ref = db.collection("orders").doc(orderId);
    const snap = await ref.get();
    if (!snap.exists || String(snap.get("userId")) !== req.storeUid) return res.status(404).json({ ok: false, error: "الطلب غير موجود." });
    if (snap.get("fulfillment") !== "api") return res.status(400).json({ ok: false, error: "هذا الطلب ليس طلب مورد آلي." });
    const result = await checkAlayhamOrder(snap.id, snap.data());
    return res.status(200).json({ ok: true, result });
  } catch (err) {
    return res.status(503).json({ ok: false, error: "تعذر فحص حالة الطلب حالياً." });
  }
});

let alayhamOrderCheckTimer = null;
let alayhamOrderCheckCursor = null;
let alayhamOrderCheckRunning = false;
async function reconcileAlayhamOrdersBatch() {
  if (!db || !process.env.ALAYHAMCELL_API_TOKEN || alayhamOrderCheckRunning) return;
  alayhamOrderCheckRunning = true;
  try {
    let query = db.collection("orders").where("status", "==", "processing");
    if (alayhamOrderCheckCursor) query = query.startAfter(alayhamOrderCheckCursor);
    const snapshot = await query.limit(ALAYHAM_ORDER_RECONCILIATION_BATCH_SIZE).get();
    if (snapshot.empty) {
      alayhamOrderCheckCursor = null;
      return;
    }
    for (const docSnap of snapshot.docs) {
      alayhamOrderCheckCursor = docSnap;
      const order = docSnap.data();
      if (order.fulfillment !== "api" || ["reject", "rejected"].includes(String(order.supplierStatus || ""))) continue;
      await checkAlayhamOrder(docSnap.id, order);
    }
    if (snapshot.size < ALAYHAM_ORDER_RECONCILIATION_BATCH_SIZE) alayhamOrderCheckCursor = null;
  } catch (err) {
    console.warn("AlayhamCell order reconciliation deferred:", err.code || err.name || "Error");
    alayhamOrderCheckCursor = null;
  } finally {
    alayhamOrderCheckRunning = false;
  }
}
function startAlayhamOrderReconciliation() {
  if (process.env.ALAYHAM_ORDER_RECONCILIATION_ENABLED !== "true") {
    console.log("AlayhamCell order reconciliation is disabled by ALAYHAM_ORDER_RECONCILIATION_ENABLED=false.");
    return;
  }
  if (!db || !process.env.ALAYHAMCELL_API_TOKEN) return;
  alayhamOrderCheckTimer = setInterval(() => {
    reconcileAlayhamOrdersBatch().catch(err => console.warn("AlayhamCell order reconciliation failed:", err.code || err.name || "Error"));
  }, 15 * 60 * 1000);
  const initialCheck = setTimeout(() => {
    reconcileAlayhamOrdersBatch().catch(err => console.warn("Initial AlayhamCell order reconciliation failed:", err.code || err.name || "Error"));
  }, 45000);
  if (typeof initialCheck.unref === "function") initialCheck.unref();
  if (typeof alayhamOrderCheckTimer.unref === "function") alayhamOrderCheckTimer.unref();
}

async function alayhamGet(path) {
  const apiToken = process.env.ALAYHAMCELL_API_TOKEN;
  if (!apiToken) {
    const error = new Error("ALAYHAMCELL_API_TOKEN is not configured on the server.");
    error.statusCode = 503;
    throw error;
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetch(ALAYHAMCELL_API_BASE + path, {
      method: "GET",
      headers: { "api-token": apiToken, "Accept": "application/json" },
      signal: controller.signal
    });
    const declaredLength = Number(response.headers.get("content-length") || 0);
    if (declaredLength > 12 * 1024 * 1024) {
      const error = new Error("AlayhamCell response exceeded the 12 MB safety limit.");
      error.statusCode = 502;
      throw error;
    }
    const bodyText = await response.text();
    if (Buffer.byteLength(bodyText, "utf8") > 12 * 1024 * 1024) {
      const error = new Error("AlayhamCell response exceeded the 12 MB safety limit.");
      error.statusCode = 502;
      throw error;
    }
    let data;
    try { data = parseSupplierJson(bodyText); }
    catch (_) {
      const error = new Error("AlayhamCell returned a non-JSON response (HTTP " + response.status + ").");
      error.statusCode = response.status >= 500 ? 502 : 502;
      throw error;
    }
    if (!response.ok || data?.status === "ERROR") {
      const code = data?.code ?? data?.error_code ?? "";
      const error = new Error("AlayhamCell API request failed" + (code ? " (code " + code + ")" : "") + " (HTTP " + response.status + ").");
      error.statusCode = response.status >= 500 ? 502 : 400;
      throw error;
    }
    return data;
  } finally {
    clearTimeout(timeout);
  }
}

function normalizeAlayhamCurrency(value) {
  const currency = String(value ?? "").trim().toUpperCase();
  return ["TRY", "USD", "SYP"].includes(currency) ? currency : "";
}

function extractAlayhamSupplierCurrency(profile) {
  const queue = [profile];
  const seen = new Set();
  const fields = ["currency", "currency_code", "currencyCode", "account_currency", "accountCurrency", "balance_currency", "balanceCurrency"];
  while (queue.length) {
    const value = queue.shift();
    if (!value || typeof value !== "object" || seen.has(value)) continue;
    seen.add(value);
    for (const field of fields) {
      const currency = normalizeAlayhamCurrency(value[field]);
      if (currency) return currency;
    }
    for (const child of Object.values(value)) {
      if (child && typeof child === "object") queue.push(child);
    }
  }
  return "";
}

function resolveAlayhamSupplierCurrency(profile, products = []) {
  const profileCurrency = extractAlayhamSupplierCurrency(profile);
  if (profileCurrency) return { currency: profileCurrency, source: "api_profile" };
  const productCurrencies = Array.from(new Set((Array.isArray(products) ? products : [])
    .map(item => normalizeAlayhamCurrency(item?.currency ?? item?.currency_code ?? item?.currencyCode ?? item?.supplier_currency))
    .filter(Boolean)));
  if (productCurrencies.length === 1) return { currency: productCurrencies[0], source: "api_products" };
  const configuredCurrency = normalizeAlayhamCurrency(process.env.ALAYHAMCELL_CURRENCY);
  if (configuredCurrency) return { currency: configuredCurrency, source: "account_setting" };
  return { currency: "", source: "unavailable" };
}

function broadcastAlayhamAccountSnapshot(snapshot) {
  const message = "data: " + JSON.stringify(snapshot) + "\n\n";
  for (const response of alayhamAccountStreams) {
    try { response.write(message); }
    catch (_) { alayhamAccountStreams.delete(response); }
  }
}

async function refreshAlayhamAccountSnapshot(force = false) {
  if (alayhamAccountRefreshPending) return alayhamAccountRefreshPending;
  if (!force && alayhamAccountSnapshot && Date.now() - alayhamAccountLastRefreshAt < 1200) return alayhamAccountSnapshot;
  const pending = (async () => {
    const profile = await alayhamGet("/client/api/profile");
    const balance = extractAlayhamBalance(profile);
    if (balance === null) {
      const error = new Error("Supplier profile did not contain a valid account balance.");
      error.code = "ALAYHAM_BALANCE_UNAVAILABLE";
      throw error;
    }
    const next = {
      name: extractAlayhamAccountName(profile),
      balance,
      currency: extractAlayhamSupplierCurrency(profile) || normalizeAlayhamCurrency(process.env.ALAYHAMCELL_CURRENCY) || "TRY",
      updatedAt: new Date().toISOString()
    };
    const previous = alayhamAccountSnapshot;
    alayhamAccountLastRefreshAt = Date.now();
    if (!previous || previous.name !== next.name || previous.balance !== next.balance || previous.currency !== next.currency) {
      alayhamAccountSnapshot = next;
      broadcastAlayhamAccountSnapshot(next);
    } else {
      alayhamAccountSnapshot = { ...previous, updatedAt: next.updatedAt };
    }
    return alayhamAccountSnapshot;
  })();
  alayhamAccountRefreshPending = pending;
  try { return await pending; }
  finally { if (alayhamAccountRefreshPending === pending) alayhamAccountRefreshPending = null; }
}

function handleAlayhamError(res, err) {
  const status = Number(err.statusCode) || (err.name === "AbortError" ? 504 : 502);
  console.error("AlayhamCell read request failed:", status, err.name || "Error");
  return res.status(status).json({
    ok: false,
    error: err.name === "AbortError" ? "انتهت مهلة الاتصال بمورّد AlayhamCell." : String(err.message || "تعذر الاتصال بمورّد AlayhamCell.").slice(0, 180)
  });
}

// Quota-safe supplier catalog access: explicit server-side UID allowlist; no Firestore profile reads.
const alayhamCatalogReadLimits = new Map();

async function requireAlayhamCatalogAdmin(req, res, next) {
  try {
    const match = String(req.headers.authorization || "").match(/^Bearer\s+(.+)$/i);
    if (!match) return res.status(401).json({ ok: false, error: "سجّل الدخول أولاً." });
    const decoded = await admin.auth().verifyIdToken(match[1], true);
    if (decoded.uid !== STORE_OWNER_ADMIN_UID) return res.status(403).json({ ok: false, error: "ليس لديك تصريح لقراءة كتالوج المورد." });
    const now = Date.now();
    // A save flow reads the approved file and then writes it immediately.
    // Throttle repeated requests of the same method/path, not GET followed by PUT.
    // Writes also have their own catalogWriteLimits guard in handleCatalogFileWrite.
    const rateKey = decoded.uid + ":" + req.method + ":" + req.path;
    const previous = alayhamCatalogReadLimits.get(rateKey) || 0;
    if (now - previous < 2500) return res.status(429).json({ ok: false, error: "انتظر قليلاً قبل تكرار العملية نفسها." });
    alayhamCatalogReadLimits.set(rateKey, now);
    req.alayhamAdminUid = decoded.uid;
    next();
  } catch (err) {
    console.warn("AlayhamCell catalog authentication failed:", err.code || err.name || "Error");
    return res.status(401).json({ ok: false, error: "تعذر التحقق من جلسة المدير. سجّل الدخول مجدداً." });
  }
}

app.use("/api/admin/alayhamcell", (req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", STORE_ORIGIN);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
  res.setHeader("Access-Control-Allow-Methods", "GET, PUT, POST, DELETE, OPTIONS");
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  if (!["GET", "PUT", "POST", "DELETE"].includes(req.method)) return res.status(405).json({ ok: false, error: "Method not allowed." });
  next();
});

app.get("/api/admin/alayhamcell/diagnostics/github-read", requireAlayhamCatalogAdmin, async (_req, res) => {
  try {
    const result = await checkPrivateCatalogRead({
      token: process.env.GITHUB_CATALOG_TOKEN,
      branch: CATALOG_GITHUB_BRANCH,
      path: catalogFilePath("draft")
    });
    return res.status(200).json(result);
  } catch (err) {
    console.warn("Private GitHub catalog diagnostic failed:", err.code || "GITHUB_READ_FAILED");
    return res.status(err.statusCode || 502).json({
      ok: false,
      code: err.code || "GITHUB_READ_FAILED",
      error: err.message || "تعذر التحقق من وصول الخادم إلى ملف الكتالوج الخاص."
    });
  }
});

app.get("/api/admin/alayhamcell/account", requireAlayhamCatalogAdmin, async (_req, res) => {
  try {
    const account = await refreshAlayhamAccountSnapshot();
    return res.status(200).json({ ok: true, data: account, source: "authenticated-supplier-profile", firestoreAccess: false });
  } catch (err) {
    console.warn("AlayhamCell account profile read failed:", err.code || err.name || "Error");
    return res.status(502).json({ ok: false, error: "تعذر قراءة اسم الحساب ورصيده من حساب المورد." });
  }
});

app.get("/api/admin/alayhamcell/account/events", requireAlayhamCatalogAdmin, async (_req, res) => {
  try {
    const account = await refreshAlayhamAccountSnapshot();
    res.status(200);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    if (typeof res.flushHeaders === "function") res.flushHeaders();
    alayhamAccountStreams.add(res);
    res.write("data: " + JSON.stringify(account) + "\n\n");
    const heartbeat = setInterval(() => {
      if (!res.writableEnded) res.write(": keep-alive\n\n");
    }, 25000);
    res.on("close", () => {
      clearInterval(heartbeat);
      alayhamAccountStreams.delete(res);
    });
  } catch (err) {
    console.warn("AlayhamCell account event stream failed:", err.code || err.name || "Error");
    if (!res.headersSent) res.status(502).json({ ok: false, error: "تعذر فتح تحديثات رصيد المورد." });
    else res.end();
  }
});

app.get("/api/admin/alayhamcell/products", requireAlayhamCatalogAdmin, async (_req, res) => {
  try {
    const data = await alayhamGet("/client/api/products");
    const products = Array.isArray(data) ? data : Array.isArray(data?.products) ? data.products
      : Array.isArray(data?.data) ? data.data : Array.isArray(data?.items) ? data.items : null;
    if (!products) return res.status(502).json({ ok: false, error: "استجابة المورد لا تحتوي على قائمة منتجات معروفة." });
    if (products.length > 10000) return res.status(502).json({ ok: false, error: "قائمة المورد تجاوزت الحد الآمن للعرض؛ لم يتم تحميلها." });

    // Read the currency configured on the supplier account. This is a read-only
    // supplier API request and does not access Firestore.
    const profile = await alayhamGet("/client/api/profile").catch(err => {
      console.warn("AlayhamCell supplier currency lookup failed:", err.statusCode || err.name || "Error");
      return null;
    });
    const currencyInfo = resolveAlayhamSupplierCurrency(profile, products);
    return res.status(200).json({
      ok: true, data: products, count: products.length,
      supplierCurrency: currencyInfo.currency,
      currencySource: currencyInfo.source,
      currencyDetected: Boolean(currencyInfo.currency)
    });
  } catch (err) { return handleAlayhamError(res, err); }
});

// Compare the live supplier feed against the approved catalog allowlist.
// This is a read-only discovery operation: it never writes catalog files or Firestore.
app.get("/api/admin/alayhamcell/discover", requireAlayhamCatalogAdmin, async (_req, res) => {
  try {
    const [stored, supplierResponse] = await Promise.all([
      readCatalogFile("approved"),
      alayhamGet("/client/api/products")
    ]);
    const supplierProducts = Array.isArray(supplierResponse) ? supplierResponse
      : Array.isArray(supplierResponse?.products) ? supplierResponse.products
      : Array.isArray(supplierResponse?.data) ? supplierResponse.data
      : Array.isArray(supplierResponse?.items) ? supplierResponse.items : null;
    if (!supplierProducts) {
      return res.status(502).json({ ok: false, error: "استجابة المورد لا تحتوي على قائمة منتجات معروفة." });
    }
    if (supplierProducts.length > 10000 || stored.payload.products.length > 10000) {
      return res.status(502).json({ ok: false, error: "تجاوزت قائمة المنتجات الحد الآمن للمقارنة؛ لم يتم حفظ أو تعديل أي شيء." });
    }
    const data = findNewSupplierProducts(stored.payload.products, supplierProducts);
    const priceChanges = findSupplierPriceChanges(stored.payload.products, supplierProducts);
    return res.status(200).json({
      ok: true,
      data,
      priceChanges,
      approvedCount: stored.payload.products.length,
      supplierCount: supplierProducts.length,
      newCount: data.length,
      priceChangeCount: priceChanges.length,
      source: "live-supplier-vs-approved-allowlist",
      firestoreAccess: false,
      saved: false,
      published: false
    });
  } catch (err) {
    if (err && err.statusCode) return handleAlayhamError(res, err);
    console.warn("AlayhamCell new-product discovery failed:", err.code || err.name || "Error");
    return res.status(502).json({ ok: false, error: "تعذر مقارنة كتالوج المورد بالقائمة المعتمدة. لم يتم حفظ أو نشر أي منتج." });
  }
});

// Private GitHub-backed catalog drafts and approvals. No Firestore access is used.
const CATALOG_GITHUB_OWNER = "Tammamshalesh1";
const CATALOG_GITHUB_REPO = "Ibnalarabstore";
// Catalog JSON edits stay off Render's auto-deploy branch to avoid needless restarts.
const CATALOG_GITHUB_BRANCH = "catalog-data";
const CATALOG_GITHUB_DIR = "data/alayham-catalog";
const CATALOG_FILE_LIMIT = 900 * 1024; // GitHub Contents API returns file content reliably below 1 MB.
const catalogWriteLimits = new Map();

function catalogFilePath(kind) {
  return CATALOG_GITHUB_DIR + "/" + kind + "-products.json";
}
async function githubCatalogRequest(path, options = {}) {
  const token = String(process.env.GITHUB_CATALOG_TOKEN || "").trim();
  if (!token) {
    const error = new Error("لم يتم إعداد GITHUB_CATALOG_TOKEN على Render بعد.");
    error.statusCode = 503;
    error.code = "GITHUB_TOKEN_MISSING";
    throw error;
  }
  const method = String(options.method || "GET").toUpperCase();
  const retryableRead = method === "GET";
  const maxAttempts = retryableRead ? 3 : 1;
  const [filePath, queryString] = path.split("?", 2);
  const apiPath = filePath.split("/").map(encodeURIComponent).join("/") + (queryString ? "?" + queryString : "");
  let lastError;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetch("https://api.github.com/repos/" + CATALOG_GITHUB_OWNER + "/" + CATALOG_GITHUB_REPO + "/contents/" + apiPath, {
        ...options,
        signal: controller.signal,
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: "Bearer " + token,
          "X-GitHub-Api-Version": "2022-11-28",
          "Content-Type": "application/json",
          ...(options.headers || {})
        }
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        const error = new Error(response.status === 404
          ? "ملف القائمة غير موجود بعد."
          : "تعذر الوصول إلى ملف القائمة في GitHub (HTTP " + response.status + ").");
        error.statusCode = response.status;
        error.code = "GITHUB_HTTP_" + response.status;
        if (!retryableRead || ![408, 425, 429, 500, 502, 503, 504].includes(response.status) || attempt === maxAttempts) throw error;
        lastError = error;
      } else {
        return payload;
      }
    } catch (err) {
      lastError = err;
      const retryableNetworkError = err?.name === "AbortError" || err?.name === "TypeError";
      const retryableHttpError = [408, 425, 429, 500, 502, 503, 504].includes(Number(err?.statusCode));
      if (!retryableRead || (!retryableNetworkError && !retryableHttpError) || attempt === maxAttempts) throw err;
    } finally {
      clearTimeout(timeout);
    }
    await new Promise(resolve => setTimeout(resolve, 250 * attempt));
  }
  throw lastError || new Error("GitHub catalog read failed.");
}
async function readCatalogFile(kind) {
  const path = catalogFilePath(kind);
  try {
    const file = await githubCatalogRequest(path + "?ref=" + encodeURIComponent(CATALOG_GITHUB_BRANCH));
    const encoded = String(file.content || "").replace(/\s/g, "");
    const storedText = Buffer.from(encoded, "base64").toString("utf8");
    let payload = JSON.parse(storedText);
    if (payload?.storageFormat === "gzip-base64-v1") {
      if (typeof payload.compressedData !== "string" || payload.compressedData.length > CATALOG_FILE_LIMIT * 2) {
        throw new Error("Stored compressed catalog envelope is invalid.");
      }
      const expanded = zlib.gunzipSync(Buffer.from(payload.compressedData, "base64"), {
        maxOutputLength: 10 * 1024 * 1024
      }).toString("utf8");
      payload = JSON.parse(expanded);
    }
    if (!payload || payload.schemaVersion !== 1 || !Array.isArray(payload.products)) {
      throw new Error("Stored catalog JSON schema is invalid.");
    }
    return { payload, sha: file.sha };
  } catch (err) {
    if (err.statusCode === 404) return { payload: { schemaVersion: 1, provider: "alayhamcell", products: [] }, sha: null };
    throw err;
  }
}
async function writeCatalogFile(kind, payload, expectedSha = null) {
  const path = catalogFilePath(kind);
  const enforceExpectedSha = arguments.length >= 3;
  const current = await readCatalogFile(kind);
  if (enforceExpectedSha && current.sha !== expectedSha) {
    const error = new Error("تغير ملف الكتالوج أثناء العملية؛ أعد تحميل القائمة وحاول مجدداً.");
    error.statusCode = 409;
    throw error;
  }
  const plainContent = JSON.stringify(payload, null, 2) + "\n";
  let storedContent = plainContent;
  if (Buffer.byteLength(plainContent, "utf8") > CATALOG_FILE_LIMIT) {
    const compressedData = zlib.gzipSync(Buffer.from(plainContent, "utf8"), { level: 9 }).toString("base64");
    storedContent = JSON.stringify({
      schemaVersion: 1,
      provider: "alayhamcell",
      storageFormat: "gzip-base64-v1",
      compressedData
    }) + "\n";
  }
  if (Buffer.byteLength(storedContent, "utf8") > CATALOG_FILE_LIMIT) {
    const error = new Error("حجم ملف القائمة المضغوط تجاوز الحد الآمن؛ لم يتم نشر أي تغيير.");
    error.statusCode = 413;
    throw error;
  }
  const body = {
    message: "Replace AlayhamCell " + kind + " catalog",
    content: Buffer.from(storedContent, "utf8").toString("base64"),
    branch: CATALOG_GITHUB_BRANCH,
    ...(current.sha ? { sha: current.sha } : {})
  };
  await githubCatalogRequest(path, { method: "PUT", body: JSON.stringify(body) });
  return payload.products.length;
}
// Catalog payloads are validated by a pure, bounded schema module before GitHub writes.
async function handleCatalogFileRead(kind, req, res) {
  try {
    const result = await readCatalogFile(kind);
    let supplierCurrency = "";
    let currencyDetected = false;
    if (kind === "draft") {
      // A file read must not trigger a supplier API call. Prefer the fixed server
      // currency, then a single unambiguous currency already saved in this draft.
      const configuredCurrency = String(process.env.ALAYHAMCELL_CURRENCY || "").trim().toUpperCase();
      supplierCurrency = alayhamCurrency() || (savedCurrencies.length === 1 ? savedCurrencies[0] : "");
      currencyDetected = Boolean(supplierCurrency);
      var currencySource = ["TRY", "USD", "SYP"].includes(configuredCurrency) ? "render_env" : "server_default";
    }
    return res.status(200).json({
      ok: true, data: result.payload, count: result.payload.products.length,
      ...(kind === "draft" ? { supplierCurrency, currencyDetected, currencySource: currencySource || "unavailable" } : {})
    });
  } catch (err) {
    console.warn("Private catalog file read failed:", kind, err.statusCode || err.name);
    return res.status(err.statusCode || 502).json({ ok: false, error: err.message || "تعذر قراءة القائمة." });
  }
}
async function handleCatalogFileWrite(kind, req, res) {
  const now = Date.now(), uid = req.alayhamAdminUid;
  const rateKey = uid + ":" + kind;
  const last = catalogWriteLimits.get(rateKey) || 0;
  if (now - last < 2500) return res.status(429).json({ ok: false, error: "انتظر قليلاً قبل تحديث القائمة." });
  if (!validateCatalogPayload(kind, req.body)) {
    const issues = catalogValidationIssues(kind, req.body);
    console.warn("Private catalog payload rejected:", kind, issues);
    return res.status(400).json({ ok: false, error: "بيانات القائمة غير صالحة: " + issues.slice(0, 5).join("؛ ") });
  }
  catalogWriteLimits.set(rateKey, now);
  try {
    let payload = req.body;
    if (kind === "approved" && Array.isArray(payload.selectedCategories)) {
      const selectedCategorySet = new Set(payload.selectedCategories);
      const outsideSelectedCategories = payload.products.filter(item => !selectedCategorySet.has(String(item.category || "").trim()));
      const selectedCategoryProducts = payload.products.filter(item => selectedCategorySet.has(String(item.category || "").trim()));
      payload = {
        ...payload,
        products: [...outsideSelectedCategories, ...selectCheapestDuplicateProducts(selectedCategoryProducts)]
      };
      if (!validateCatalogPayload("approved", payload)) {
        return res.status(400).json({ ok: false, error: "تعذر التحقق من القائمة بعد إزالة النسخ الأغلى." });
      }
    }
    // Saving the approved file is a staging step only. Customer-visible cache
    // changes happen exclusively through the explicit /publish action.
    const count = await writeCatalogFile(kind, payload);
    return res.status(200).json({ ok: true, replaced: true, kind, count, published: false });
  } catch (err) {
    console.warn("Private catalog file replacement failed:", kind, err.statusCode || err.name);
    return res.status(err.statusCode || 502).json({ ok: false, error: err.message || "تعذر استبدال ملف القائمة." });
  }
}
for (const kind of ["draft", "approved"]) {
  app.get("/api/admin/alayhamcell/" + kind, requireAlayhamCatalogAdmin, (req, res) => handleCatalogFileRead(kind, req, res));
  app.put("/api/admin/alayhamcell/" + kind, requireAlayhamCatalogAdmin, (req, res) => handleCatalogFileWrite(kind, req, res));
}

// Incrementally merge administrator-approved review rows without uploading the
// entire (potentially compressed/large) customer catalog from the browser.
app.post("/api/admin/alayhamcell/approved/merge", requireAlayhamCatalogAdmin, async (req, res) => {
  const now = Date.now(), uid = req.alayhamAdminUid;
  const rateKey = uid + ":approved";
  const last = catalogWriteLimits.get(rateKey) || 0;
  if (now - last < 2500) return res.status(429).json({ ok: false, error: "انتظر قليلاً قبل تحديث القائمة." });
  const incoming = req.body?.products;
  if (!Array.isArray(incoming) || !incoming.length || incoming.length > 500) {
    return res.status(400).json({ ok: false, error: "قائمة المنتجات المحددة غير صالحة." });
  }
  catalogWriteLimits.set(rateKey, now);
  try {
    const stored = await readCatalogFile("approved");
    const selectedCategories = req.body?.selectedCategories;
    if (selectedCategories !== undefined && (!Array.isArray(selectedCategories) ||
        selectedCategories.length > 500 ||
        selectedCategories.some(category => typeof category !== "string" || !category.trim() || category.length > 120))) {
      return res.status(400).json({ ok: false, error: "قائمة الأقسام المختارة غير صالحة." });
    }
    const payload = {
      ...stored.payload,
      schemaVersion: 1,
      provider: "alayhamcell",
      pricing: stored.payload.pricing || { mode: "per_product" },
      selectedCategories: Array.isArray(selectedCategories)
        ? Array.from(new Set(selectedCategories.map(value => value.trim())))
        : (Array.isArray(stored.payload.selectedCategories) ? stored.payload.selectedCategories : []),
      updatedAt: new Date().toISOString()
    };
    const merged = [...payload.products];
    const indexById = new Map(merged.map((item, index) => [String(item.id), index]));
    const excluded = new Set(payload.excludedProductIds || []);
    for (const product of incoming) {
      const candidate = { ...payload, products: [product] };
      if (!validateCatalogPayload("approved", candidate)) {
        return res.status(400).json({ ok: false, error: "أحد المنتجات المحددة لا يطابق مخطط المنتجات المعتمدة." });
      }
      const id = String(product.id);
      const index = indexById.get(id);
      if (index === undefined) {
        indexById.set(id, merged.length);
        merged.push(product);
      } else {
        merged[index] = { ...merged[index], ...product };
      }
      excluded.delete(id);
    }
    const selectedCategorySet = new Set(payload.selectedCategories || []);
    const outsideSelectedCategories = merged.filter(item => !selectedCategorySet.has(String(item.category || "").trim()));
    const selectedCategoryProducts = merged.filter(item => selectedCategorySet.has(String(item.category || "").trim()));
    payload.products = [
      ...outsideSelectedCategories,
      ...selectCheapestDuplicateProducts(selectedCategoryProducts)
    ];
    payload.excludedProductIds = Array.from(excluded);
    if (!validateCatalogPayload("approved", payload)) {
      return res.status(413).json({ ok: false, error: "تعذر التحقق من كتالوج المنتجات بعد الدمج؛ لم يتم حفظ أي تغيير." });
    }
    buildApprovedCatalogSnapshot(payload);
    await writeCatalogFile("approved", payload, stored.sha);
    return res.status(200).json({ ok: true, merged: incoming.length, count: payload.products.length, published: false });
  } catch (err) {
    console.warn("Approved catalog incremental merge failed:", err.statusCode || err.name || "Error");
    return res.status(err.statusCode || 503).json({ ok: false, error: err.message || "تعذر دمج المنتجات المحددة." });
  }
});

// Remove selected services and/or complete categories from the approved catalog.
// Removed supplier IDs are deny-listed so the recurring discovery job cannot re-add them.
// Removing a category also removes it from the future synchronization scope.
app.post("/api/admin/alayhamcell/approved/remove", requireAlayhamCatalogAdmin, async (req, res) => {
  const now = Date.now(), uid = req.alayhamAdminUid;
  const rateKey = uid + ":approved";
  const last = catalogWriteLimits.get(rateKey) || 0;
  if (now - last < 2500) return res.status(429).json({ ok: false, error: "انتظر قليلاً قبل تحديث القائمة." });
  const productIds = req.body?.productIds;
  const categories = req.body?.categories;
  if (!Array.isArray(productIds) || !Array.isArray(categories) ||
      productIds.length > 500 || categories.length > 200 ||
      productIds.some(id => typeof id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(id.trim())) ||
      categories.some(category => typeof category !== "string" || !category.trim() || category.length > 120)) {
    return res.status(400).json({ ok: false, error: "قائمة الخدمات أو الأقسام المحددة غير صالحة." });
  }
  const ids = Array.from(new Set(productIds.map(id => id.trim())));
  const categoryNames = Array.from(new Set(categories.map(category => category.trim())));
  if (!ids.length && !categoryNames.length) {
    return res.status(400).json({ ok: false, error: "حدد خدمة واحدة أو قسماً واحداً على الأقل للإزالة." });
  }
  catalogWriteLimits.set(rateKey, now);
  try {
    const stored = await readCatalogFile("approved");
    const categorySet = new Set(categoryNames);
    const idSet = new Set(ids);
    const removedProducts = stored.payload.products.filter(item =>
      categorySet.has(String(item.category || "").trim()) ||
      idSet.has(String(item.id || "")) ||
      idSet.has(String(item.providerProductId || item.id || ""))
    );
    const removedSupplierIds = removedProducts.map(item => String(item.providerProductId || item.id || "").trim()).filter(Boolean);
    const nextProducts = stored.payload.products.filter(item => !removedProducts.includes(item));
    const previousScope = Array.isArray(stored.payload.selectedCategories) ? stored.payload.selectedCategories : [];
    const nextScope = previousScope.filter(category => !categorySet.has(String(category).trim()));
    const removedScopeCategories = previousScope.filter(category => categorySet.has(String(category).trim()));
    if (!removedProducts.length && !removedScopeCategories.length) {
      return res.status(404).json({ ok: false, error: "لم يتم العثور على الخدمات أو الأقسام المحددة في القائمة المعتمدة." });
    }
    const nextPayload = {
      ...stored.payload,
      selectedCategories: nextScope,
      excludedProductIds: Array.from(new Set([...(stored.payload.excludedProductIds || []), ...ids, ...removedSupplierIds])),
      updatedAt: new Date().toISOString(),
      products: nextProducts
    };
    const snapshot = buildApprovedCatalogSnapshot(nextPayload);
    await writeCatalogFile("approved", nextPayload, stored.sha);
    approvedCatalogCache.generation++;
    approvedCatalogCache.snapshot = snapshot;
    approvedCatalogCache.expiresAt = Date.now() + APPROVED_CATALOG_CACHE_MS;
    approvedCatalogCache.pending = null;
    return res.status(200).json({
      ok: true, removed: true, published: true,
      removedProducts: removedProducts.length,
      removedCategories: categoryNames.length,
      removedScopeCategories: removedScopeCategories.length,
      remainingProducts: nextProducts.length,
      revision: snapshot.revision,
      firestoreAccess: false,
      historicalOrdersChanged: false,
      otherProvidersChanged: false
    });
  } catch (err) {
    console.warn("Approved AlayhamCell selective removal failed:", err.statusCode || err.name || "Error");
    return res.status(err.statusCode || 503).json({
      ok: false,
      error: err.statusCode === 409 ? err.message : "تعذرت إزالة العناصر المحددة ونشر القائمة الجديدة."
    });
  }
});

// Explicit full reset of the AlayhamCell approved catalog and selected category scope.
// GitHub catalog and live cache only; draft review, orders, accounts, other providers and Firestore stay untouched.
app.delete("/api/admin/alayhamcell/approved", requireAlayhamCatalogAdmin, async (req, res) => {
  const now = Date.now(), uid = req.alayhamAdminUid;
  const rateKey = uid + ":approved";
  const last = catalogWriteLimits.get(rateKey) || 0;
  if (now - last < 2500) return res.status(429).json({ ok: false, error: "Please wait before changing the approved catalog again." });
  catalogWriteLimits.set(rateKey, now);
  try {
    const stored = await readCatalogFile("approved");
    const payload = { schemaVersion: 1, provider: "alayhamcell", pricing: stored.payload.pricing || { mode: "per_product" }, selectedCategories: [], excludedProductIds: [], updatedAt: new Date().toISOString(), products: [] };
    const snapshot = buildApprovedCatalogSnapshot(payload);
    const directServiceEntry = buildYaahlanServiceEntry(await getYaahlanCatalogSettings());
    snapshot.services.push(directServiceEntry);
    snapshot.revision = crypto.createHash("sha256").update(snapshot.revision + JSON.stringify(directServiceEntry.publicService)).digest("hex");
    await writeCatalogFile("approved", payload, stored.sha);
    approvedCatalogCache.generation++;
    approvedCatalogCache.snapshot = snapshot;
    approvedCatalogCache.expiresAt = Date.now() + APPROVED_CATALOG_CACHE_MS;
    approvedCatalogCache.pending = null;
    return res.status(200).json({ ok: true, reset: true, removedProducts: stored.payload.products.length, removedCategories: Array.isArray(stored.payload.selectedCategories) ? stored.payload.selectedCategories.length : 0, count: 0, published: true, firestoreAccess: false, historicalOrdersChanged: false, otherProvidersChanged: false });
  } catch (err) {
    console.warn("Approved AlayhamCell catalog reset failed:", err.statusCode || err.name || "Error");
    return res.status(err.statusCode || 503).json({ ok: false, error: err.message || "Could not reset the approved AlayhamCell catalog." });
  }
});
// Remove one explicitly selected service from the customer-approved catalog.
// This is GitHub-backed only: historical orders, customer accounts and Firestore are untouched.
app.delete("/api/admin/alayhamcell/approved/:productId", requireAlayhamCatalogAdmin, async (req, res) => {
  const now = Date.now(), uid = req.alayhamAdminUid;
  const rateKey = uid + ":approved";
  const last = catalogWriteLimits.get(rateKey) || 0;
  if (now - last < 2500) return res.status(429).json({ ok: false, error: "انتظر قليلاً قبل تحديث القائمة." });
  const productId = String(req.params.productId || "").trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(productId)) {
    return res.status(400).json({ ok: false, error: "معرّف الخدمة غير صالح." });
  }
  catalogWriteLimits.set(rateKey, now);
  try {
    const stored = await readCatalogFile("approved");
    const currentProducts = stored.payload.products;
    const nextProducts = currentProducts.filter(item =>
      String(item.id) !== productId && String(item.providerProductId || item.id) !== productId
    );
    if (nextProducts.length === currentProducts.length) {
      return res.status(404).json({ ok: false, error: "الخدمة غير موجودة في كتالوج العملاء المعتمد." });
    }
    if (!nextProducts.length) {
      return res.status(409).json({ ok: false, error: "لا يمكن إزالة آخر خدمة؛ يجب أن يبقى منتج واحد معتمد على الأقل." });
    }

    const nextPayload = {
      ...stored.payload,
      updatedAt: new Date().toISOString(),
      excludedProductIds: Array.from(new Set([...(stored.payload.excludedProductIds || []), productId])),
      products: nextProducts
    };
    // Validate/build the exact replacement before changing the durable GitHub file.
    const snapshot = buildApprovedCatalogSnapshot(nextPayload);
    if (snapshot.services.some(item =>
      item.privateService.supplierProductId === productId ||
      item.id === productId
    )) {
      return res.status(409).json({ ok: false, error: "تعذر التحقق من إزالة الخدمة من النسخة الجديدة." });
    }

    await writeCatalogFile("approved", nextPayload, stored.sha);
    // Publish the already-validated snapshot immediately; no Firestore access.
    approvedCatalogCache.generation++;
    approvedCatalogCache.snapshot = snapshot;
    approvedCatalogCache.expiresAt = Date.now() + APPROVED_CATALOG_CACHE_MS;
    approvedCatalogCache.pending = null;
    return res.status(200).json({
      ok: true, removed: true, published: true,
      removedProductId: productId, count: snapshot.services.length,
      revision: snapshot.revision, source: "approved-private-catalog",
      firestoreAccess: false, historicalOrdersChanged: false
    });
  } catch (err) {
    console.warn("Approved catalog service removal failed:", err.statusCode || err.name || "Error");
    return res.status(err.statusCode || 503).json({
      ok: false,
      error: err.statusCode === 409
        ? err.message
        : "تعذر إزالة الخدمة ونشر القائمة الجديدة. لم يتم تعديل Firestore."
    });
  }
});

// Explicit publish action: refreshes the public in-memory snapshot from the approved
// private GitHub file. This route is allowlist-authenticated and never touches Firestore.
app.post("/api/admin/alayhamcell/publish", requireAlayhamCatalogAdmin, async (_req, res) => {
  try {
    // Read and validate the replacement before updating the live cache.
    // An empty approved file is an intentional reset; read failures still leave
    // the last-known-good snapshot untouched.
    const stored = await readCatalogFile("approved");
    const deduplicatedProducts = selectBestUnitPriceDuplicateProducts(stored.payload.products);
    const payload = deduplicatedProducts.length === stored.payload.products.length ? stored.payload : { ...stored.payload, products: deduplicatedProducts, updatedAt: new Date().toISOString() };
    if (deduplicatedProducts.length !== stored.payload.products.length) {
      if (!validateCatalogPayload("approved", payload)) throw new Error("Deduplicated approved catalog failed validation.");
      await writeCatalogFile("approved", payload, stored.sha);
    }
    const snapshot = applyApprovedCatalogPriceReadiness(buildApprovedCatalogSnapshot(payload));
    approvedCatalogCache.generation++;
    approvedCatalogCache.snapshot = snapshot;
    approvedCatalogCache.expiresAt = Date.now() + APPROVED_CATALOG_CACHE_MS;
    approvedCatalogCache.pending = null;
    return res.status(200).json({
      ok: true, published: true, count: snapshot.services.length, removedDuplicates: stored.payload.products.length - deduplicatedProducts.length,
      revision: snapshot.revision, source: "approved-private-catalog", firestoreAccess: false
    });
  } catch (err) {
    console.warn("Approved customer catalog publish failed:", err.statusCode || err.name || "Error");
    return res.status(503).json({ ok: false, error: "تعذر تحديث كتالوج العملاء من ملف GitHub المعتمد. بقيت آخر نسخة صالحة متاحة إن وجدت." });
  }
});

app.get("/api/alayhamcell/profile", requireStoreAdmin, async (_req, res) => {
  try {
    const data = await alayhamGet("/client/api/profile");
    return res.status(200).json({ ok: true, data, currency: alayhamCurrency() || data?.currency || data?.currency_code || "" });
  } catch (err) { return handleAlayhamError(res, err); }
});

app.get("/api/alayhamcell/products", requireStoreAdmin, async (_req, res) => {
  try {
    const data = await alayhamGet("/client/api/products");
    // Prefer an explicit server-side override; otherwise detect the supplier account currency.
    // Product-level currency fields remain authoritative in the admin UI when present.
    const profile = await alayhamGet("/client/api/profile").catch(() => null);
    const currency = alayhamCurrency() || extractAlayhamSupplierCurrency(profile);
    const products = Array.isArray(data) ? data : Array.isArray(data?.products) ? data.products : Array.isArray(data?.data) ? data.data : Array.isArray(data?.items) ? data.items : [];
    return res.status(200).json({ ok: true, data: products, currency });
  } catch (err) { return handleAlayhamError(res, err); }
});

app.get("/api/alayhamcell/content/:categoryId", requireStoreAdmin, async (req, res) => {
  const categoryId = String(req.params.categoryId || "");
  if (!/^\d{1,12}$/.test(categoryId)) return res.status(400).json({ ok: false, error: "Invalid category ID." });
  try {
    const data = await alayhamGet("/client/api/content/" + encodeURIComponent(categoryId));
    return res.status(200).json({ ok: true, data, currency: alayhamCurrency() });
  } catch (err) { return handleAlayhamError(res, err); }
});

const backupDownloadSessions = new Map();
app.get("/backup-download/:key/:filename", (req, res) => {
  const session = backupDownloadSessions.get(req.params.key);
  const file = session && session.files.get(req.params.filename);
  if (!file || session.expiresAt < Date.now()) {
    if (session && session.expiresAt < Date.now()) backupDownloadSessions.delete(req.params.key);
    return res.status(404).send("رابط النسخة الاحتياطية غير صالح أو انتهت صلاحيته.");
  }
  res.setHeader("Content-Type", "application/gzip");
  res.setHeader("Content-Disposition", 'attachment; filename="' + file.filename + '"');
  res.setHeader("Cache-Control", "no-store");
  return res.status(200).send(file.buffer);
});

async function requireAdminChat(ctx) {
  // Administrative bot commands are private-chat only; never trust membership
  // in a shared Telegram group as administrator authorization.
  if (ctx.chat?.type !== "private" || !chatId || String(ctx.chat?.id) !== String(chatId)) {
    await ctx.reply("هذا الأمر متاح لحساب الإدارة فقط.");
    return false;
  }
  return true;
}

function backupSafeValue(value) {
  if (value && typeof value.toDate === "function") return value.toDate().toISOString();
  if (Array.isArray(value)) return value.map(backupSafeValue);
  if (value && typeof value === "object") {
    const out = {};
    for (const [key, child] of Object.entries(value)) out[key] = backupSafeValue(child);
    return out;
  }
  return value;
}

async function collectCollection(collectionRef, includeSubcollections = false) {
  const snapshot = await collectionRef.get();
  const records = [];
  for (const doc of snapshot.docs) {
    const record = { id: doc.id, data: backupSafeValue(doc.data()) };
    if (includeSubcollections) {
      record.subcollections = {};
      for (const sub of await doc.ref.listCollections()) {
        record.subcollections[sub.id] = await collectCollection(sub, true);
      }
    }
    records.push(record);
  }
  return records;
}

async function collectAuthUsers() {
  const users = [];
  let pageToken;
  do {
    const page = await admin.auth().listUsers(1000, pageToken);
    for (const user of page.users) {
      users.push({
        uid: user.uid, email: user.email || null, emailVerified: user.emailVerified,
        displayName: user.displayName || null, disabled: user.disabled,
        phoneNumber: user.phoneNumber || null, photoURL: user.photoURL || null,
        providerData: user.providerData, customClaims: user.customClaims || {},
        metadata: {
          creationTime: user.metadata.creationTime || null,
          lastSignInTime: user.metadata.lastSignInTime || null,
          lastRefreshTime: user.metadata.lastRefreshTime || null
        }
      });
    }
    pageToken = page.pageToken;
  } while (pageToken);
  return users;
}

async function createStoreBackup() {
  const collectionNames = [
    "users", "orders", "phoneTopupQueue", "phoneTopupProofs", "depositRequests", "wallets", "walletTransactions",
    "settings", "adminSettings", "counters", "counterMetadata", "announcements",
    "adminInbox", "publicStats", "depositLocks", "supplierOrderLocks",
    "system", "telegramBotState"
  ];
  const files = [];
  const collectionCounts = {};
  const MAX_PART_BYTES = 40 * 1024 * 1024;

  function addCompressedJson(filename, value) {
    const buffer = zlib.gzipSync(Buffer.from(JSON.stringify(value)), { level: 6 });
    if (buffer.length > MAX_PART_BYTES) {
      if (Array.isArray(value) && value.length > 1) {
        const midpoint = Math.ceil(value.length / 2);
        return [
          addCompressedJson(filename.replace(/\.json\.gz$/, "-a.json.gz"), value.slice(0, midpoint)),
          addCompressedJson(filename.replace(/\.json\.gz$/, "-b.json.gz"), value.slice(midpoint))
        ].flat();
      }
      throw new Error("Backup part exceeds Telegram safe upload size: " + filename);
    }
    files.push({ filename, buffer });
    return [filename];
  }

  for (const name of collectionNames) {
    const records = await collectCollection(db.collection(name), name === "users");
    collectionCounts[name] = records.length;
    console.log("Backup collection exported: " + name + " documents=" + records.length);
    const chunkSize = 25;
    for (let i = 0; i < records.length || (i === 0 && records.length === 0); i += chunkSize) {
      const chunk = records.slice(i, i + chunkSize);
      const part = String(Math.floor(i / chunkSize) + 1).padStart(3, "0");
      addCompressedJson("ibnalarabstore-" + name + "-" + part + ".json.gz", {
        format: "ibnalarabstore-backup-part-v1",
        collection: name,
        part: Number(part),
        records: chunk
      });
      if (records.length === 0) break;
    }
  }

  const authUsers = await collectAuthUsers();
  for (let i = 0; i < authUsers.length || (i === 0 && authUsers.length === 0); i += 100) {
    const chunk = authUsers.slice(i, i + 100);
    const part = String(Math.floor(i / 100) + 1).padStart(3, "0");
    addCompressedJson("ibnalarabstore-auth-" + part + ".json.gz", {
      format: "ibnalarabstore-auth-part-v1",
      records: chunk
    });
    if (authUsers.length === 0) break;
  }

  const manifest = {
    format: "ibnalarabstore-backup-manifest-v1",
    createdAt: new Date().toISOString(),
    projectId: admin.app().options.projectId || null,
    firestoreCollectionCounts: collectionCounts,
    firebaseAuthUserCount: authUsers.length,
    files: files.map(file => ({ filename: file.filename, bytes: file.buffer.length })),
    notes: [
      "Each JSON.GZ file is an independent compressed JSON backup part.",
      "Firebase Auth password hashes are not exportable through listUsers.",
      "Firestore timestamps are represented as ISO-8601 strings.",
      "Restore requires importing Firestore documents and subcollections; Auth users require separate recreation."
    ]
  };
  addCompressedJson("ibnalarabstore-backup-manifest.json.gz", manifest);
  return { files, authCount: authUsers.length, collectionCounts };
}

async function sendBackupDownloadLinks(ctx, backup) {
  const key = crypto.randomBytes(24).toString("hex");
  const expiresAt = Date.now() + 30 * 60 * 1000;
  const files = new Map(backup.files.map(file => [file.filename, file]));
  backupDownloadSessions.set(key, { files, expiresAt });
  const expiryTimer = setTimeout(() => backupDownloadSessions.delete(key), 30 * 60 * 1000);
  if (expiryTimer.unref) expiryTimer.unref();

  const baseUrl = (process.env.RENDER_EXTERNAL_URL || "https://ibnalarabstore-telegram.onrender.com").replace(/\/$/, "");
  const batches = [];
  for (let i = 0; i < backup.files.length; i += 5) batches.push(backup.files.slice(i, i + 5));
  for (let batchIndex = 0; batchIndex < batches.length; batchIndex++) {
    const lines = batches[batchIndex].map((file, offset) => {
      const index = batchIndex * 5 + offset + 1;
      const url = baseUrl + "/backup-download/" + key + "/" + encodeURIComponent(file.filename);
      return index + ". " + file.filename + "\n" + url;
    });
    await bot.telegram.sendMessage(ctx.chat.id, "روابط تنزيل النسخة الاحتياطية (الملفات " +
      (batchIndex * 5 + 1) + "–" + Math.min((batchIndex + 1) * 5, backup.files.length) +
      " من " + backup.files.length + "):\n\n" + lines.join("\n\n"), { disable_web_page_preview: true });
  }
  return expiresAt;
}

let facebookPostInFlight = false;
let facebookAutoPublisherTimer = null;
const facebookAutoProcessedSlots = new Set();
const facebookAutoCooldownNotifiedSlots = new Set();

async function notifyFacebookAutoPublisher(message) {
  try {
    await bot.telegram.sendMessage(chatId, message);
  } catch (err) {
    console.warn("Facebook scheduler could not notify the administrator:", err.code || err.message);
  }
}

async function runFacebookAutoPublisherTick() {
  if (process.env.FACEBOOK_AUTO_PUBLISH_ENABLED !== "true") return;
  const slot = getCurrentScheduleSlot(new Date());
  if (!slot || facebookAutoProcessedSlots.has(slot.key) || facebookPostInFlight) return;
  // Scheduled generation uses only the AI conversation context. It never reads
  // Facebook Page history or compares content against published Page posts.
  facebookPostInFlight = true;
  let diagnosticStage = "configuration";
  try {
    const config = getFacebookConfig();
    if (!config.pageId || !config.pageAccessToken) throw new Error("Facebook Page credentials are not configured.");

    diagnosticStage = "ai_content_generation";
    const message = await generateUniqueFacebookPost({ dateKey: slot.dateKey, slotIndex: slot.slotIndex });

    diagnosticStage = "facebook_publish";
    const result = await publishFacebookPagePost({ message });
    facebookAutoProcessedSlots.add(slot.key);
    if (facebookAutoProcessedSlots.size > 100) facebookAutoProcessedSlots.delete(facebookAutoProcessedSlots.values().next().value);
    console.log("Facebook scheduled post published:", { slot: slot.key, postId: result.id });
    await notifyFacebookAutoPublisher(
      "✅ تم نشر منشور فيسبوك المجدول بنجاح.\n" +
      "الموعد: " + String(slot.hour).padStart(2, "0") + ":" + String(slot.minute).padStart(2, "0") + " بتوقيت تركيا\n" +
      "الرابط: https://www.facebook.com/" + encodeURIComponent(result.id)
    );
  } catch (err) {
    // Fail closed for this slot. A network failure during Meta publish can be
    // ambiguous, so retrying could create a duplicate. A later slot remains eligible.
    facebookAutoProcessedSlots.add(slot.key);
    if (facebookAutoProcessedSlots.size > 100) facebookAutoProcessedSlots.delete(facebookAutoProcessedSlots.values().next().value);
    console.error("FACEBOOK_AUTO_PUBLISH_FAILURE", JSON.stringify({
      slot: slot.key,
      stage: diagnosticStage,
      code: redactDiagnosticText(err.code || err.name || "UNKNOWN", 80),
      operation: redactDiagnosticText(err.facebookOperation || diagnosticStage, 80),
      httpStatus: Number.isFinite(Number(err.httpStatus || err.facebookHttpStatus)) ? Number(err.httpStatus || err.facebookHttpStatus) : null,
      facebookCode: err.facebookCode ?? null,
      facebookSubcode: err.facebookSubcode ?? null,
      facebookType: redactDiagnosticText(err.facebookType || "", 100) || null,
      message: redactDiagnosticText(err.facebookMessage || err.message || "Unknown error", 400),
      manusDiagnostics: err.diagnostics && typeof err.diagnostics === "object" ? err.diagnostics : null,
      stack: redactDiagnosticText(err.stack || "", 1200)
    }));
    try {
      const failureNotice = diagnosticStage === "ai_content_generation"
        ? "⚠️ لم يكتمل توليد منشور فيسبوك من Manus خلال مهلة الانتظار الموسّعة. لم أرسل مهمة إنشاء ثانية لنفس الموعد حتى لا تتكرر المهمة أو تُحتسب مرتين؛ سيستمر الجدول تلقائياً في الموعد التالي."
        : "⚠️ تعذّر نشر منشور فيسبوك. المرحلة: " + diagnosticStage + ". راجع سجل Render قبل أي إعادة محاولة لتجنب نشر نسخة مكررة.";
      await notifyFacebookAutoPublisher(failureNotice);
    } catch (notifyError) {
      console.warn("Could not notify administrator about Facebook auto-publishing failure:", notifyError.code || notifyError.message);
    }
  } finally {
    facebookPostInFlight = false;
  }
}

function startFacebookAutoPublisher() {
  if (process.env.FACEBOOK_AUTO_PUBLISH_ENABLED !== "true") {
    console.log("Facebook automatic publishing is disabled; set FACEBOOK_AUTO_PUBLISH_ENABLED=true only after administrator approval.");
    return;
  }
  if (!bot || !chatId) {
    console.warn("Facebook automatic publishing was not started because Telegram administrator notification is not configured.");
    return;
  }
  if (facebookAutoPublisherTimer) return;
  console.log("Facebook automatic publishing enabled: every " + SCHEDULE_INTERVAL_MINUTES + " minutes (continuous cadence).");
  facebookAutoPublisherTimer = setInterval(() => {
    runFacebookAutoPublisherTick().catch(err => console.error("Facebook scheduler tick failed:", err.code || err.message));
  }, 60 * 1000);
  if (typeof facebookAutoPublisherTimer.unref === "function") facebookAutoPublisherTimer.unref();
  runFacebookAutoPublisherTick().catch(err => console.error("Initial Facebook scheduler tick failed:", err.code || err.message));
}

if (bot) {
  bot.command("storeaudit", async (ctx) => {
    if (!(await requireAdminChat(ctx))) return;
    if (process.env.ALLOW_HEAVY_ADMIN_READS !== "true") return ctx.reply("تم إيقاف الجرد الشامل افتراضياً لحماية حصة Firestore. لا تفعّله إلا عند الحاجة وبعد مراجعة الحصة.");
    if (!db) return ctx.reply("Firebase غير متصل.");
    try {
      const lines = ["📋 جرد قاعدة بيانات ابن العرب ستور"];
      for (const name of ["users","orders","depositRequests","wallets","walletTransactions","settings","announcements","adminInbox","publicStats","depositLocks","telegramBotState"]) {
        const snap = await db.collection(name).get();
        lines.push(name + ": " + snap.size);
      }
      const authUsers = await collectAuthUsers();
      lines.push("Firebase Auth users: " + authUsers.length);
      lines.push("لم يتم تعديل أو حذف أي بيانات.");
      await ctx.reply(lines.join("\n"));
    } catch (err) {
      console.error("Store audit failed:", err.stack || err.message);
      await ctx.reply("فشل الجرد: " + String(err.code || err.message).slice(0, 300));
    }
  });

  bot.command("storeusers", async (ctx) => {
    if (!(await requireAdminChat(ctx))) return;
    if (process.env.ALLOW_HEAVY_ADMIN_READS !== "true") return ctx.reply("فحص جميع المستخدمين معطل افتراضياً لحماية الحصة. استخدمه فقط بعد تفعيل ALLOW_HEAVY_ADMIN_READS مؤقتاً.");
    if (!db) return ctx.reply("Firebase غير متصل.");
    try {
      const [userSnapshot, authUsers] = await Promise.all([
        db.collection("users").get(),
        collectAuthUsers()
      ]);
      const authByUid = new Map(authUsers.map(user => [user.uid, user]));
      const maskEmail = (email) => {
        if (!email || typeof email !== "string") return "غير متوفر";
        const at = email.indexOf("@");
        if (at < 1) return "***";
        return email.slice(0, 1) + "***" + email.slice(at);
      };
      const compact = (value) => {
        let rendered;
        try { rendered = typeof value === "string" ? value : JSON.stringify(value); }
        catch (_) { rendered = String(value); }
        return String(rendered ?? "غير موجود").slice(0, 180);
      };
      const lines = [
        "👥 فحص حسابات المستخدمين — قراءة فقط",
        "Firestore users: " + userSnapshot.size,
        "Firebase Auth users: " + authUsers.length,
        ""
      ];
      let index = 0;
      for (const doc of userSnapshot.docs) {
        index++;
        const data = doc.data();
        const uid = data.uid || data.authUid || data.userId || doc.id;
        const auth = authByUid.get(uid) || authByUid.get(doc.id);
        lines.push("مستخدم Firestore #" + index);
        lines.push("Document ID: " + doc.id);
        lines.push("UID المرتبط: " + (auth ? auth.uid : String(uid)));
        lines.push("حقول المستند: " + Object.keys(data).join(", ").slice(0, 500));
        for (const key of Object.keys(data).filter(key => /^(role|isAdmin|admin|isOwner|owner|accountType|permissions|uid|authUid|userId|email|username|displayName|accountNumber)$/i.test(key))) {
          const value = /email/i.test(key) ? maskEmail(data[key]) : compact(data[key]);
          lines.push(key + ": " + value);
        }
        lines.push("Auth email: " + maskEmail(auth && auth.email));
        lines.push("Auth displayName: " + (auth && auth.displayName ? auth.displayName : "غير متوفر"));
        lines.push("Auth disabled: " + (auth ? String(auth.disabled) : "لا يوجد تطابق"));
        lines.push("");
      }
      lines.push("لم يتم تعديل أو حذف أي بيانات.");
      const message = lines.join("\n");
      for (let i = 0; i < message.length; i += 3500) {
        await ctx.reply(message.slice(i, i + 3500));
      }
    } catch (err) {
      console.error("Store users inspection failed:", err.stack || err.message);
      await ctx.reply("فشل فحص المستخدمين: " + String(err.code || err.message).slice(0, 250));
    }
  });

  bot.command("storebackup", async (ctx) => {
    if (!(await requireAdminChat(ctx))) return;
    if (process.env.ALLOW_HEAVY_ADMIN_READS !== "true") return ctx.reply("النسخ الاحتياطي الشامل معطل افتراضياً لأنه يقرأ جميع المجموعات وقد يستهلك الحصة. فعّل ALLOW_HEAVY_ADMIN_READS مؤقتاً فقط عند التخطيط لنسخة احتياطية.");
    if (!db) return ctx.reply("Firebase غير متصل.");
    await ctx.reply("بدأ إنشاء النسخة الاحتياطية المجزأة. سأرسل الملفات واحداً تلو الآخر مع إعادة المحاولة عند انقطاع الاتصال. لا يتم تعديل أو حذف أي بيانات.");
    try {
      const backup = await createStoreBackup();
      const total = backup.files.length;
      await ctx.reply("اكتمل تجهيز " + total + " ملفاً مضغوطاً. بدلاً من رفع المرفقات عبر تيليجرام (الذي قطع الاتصال)، سأرسل روابط تنزيل مباشرة وآمنة صالحة لمدة 30 دقيقة.");
      const expiresAt = await sendBackupDownloadLinks(ctx, backup);
      console.log("STORE_BACKUP_DOWNLOAD_LINKS_SENT: files=" + total + "; expiresAt=" + new Date(expiresAt).toISOString() + "; authUsers=" + backup.authCount + "; collectionCounts=" + JSON.stringify(backup.collectionCounts));
      await ctx.reply("تم إنشاء روابط تنزيل جميع ملفات النسخة الاحتياطية وعددها " + total + ". افتح كل رابط واحفظ الملف على هاتفك خلال 30 دقيقة. لا تحذف أي بيانات حتى نتأكد من اكتمال تنزيل الملفات كلها. ملاحظة: Firebase لا يتيح تصدير كلمات مرور المستخدمين بهذه الطريقة.");
    } catch (err) {
      console.error("Store backup failed:", err.stack || err.message);
      await ctx.reply("تعذر إكمال إرسال النسخة الاحتياطية: " + String(err.code || err.message).slice(0, 250) + ". قد تكون بعض الأجزاء وصلت؛ لا تحذف أي بيانات وسنستكمل الأجزاء الناقصة بعد فحص السجلات.");
    }
  });

  bot.command("fbautostatus", async (ctx) => {
    if (!(await requireAdminChat(ctx))) return;
    const enabled = process.env.FACEBOOK_AUTO_PUBLISH_ENABLED === "true";
    await ctx.reply(
      "النشر التلقائي: " + (enabled ? "مفعّل في إعدادات الخادم" : "متوقف وآمن افتراضياً") +
      "\nالفاصل الثابت بين المنشورات: ساعتان و39 دقيقة" +
      "\nالمعدل التقريبي: 9 منشورات خلال 24 ساعة" +
      "\nتوليد المحتوى: " + (process.env.MANUS_API_KEY ? "Manus AI فقط" : "غير جاهز؛ يلزم MANUS_API_KEY") + "\nمنع التكرار: سياق محادثة التوليد نفسه، دون قراءة منشورات الصفحة." +
      "\nهذا الأمر للعرض فقط ولا يغيّر إعدادات النشر."
    );
  });

  bot.command("fbautopreview", async (ctx) => {
    if (!(await requireAdminChat(ctx))) return;
    try {
      const next = getNextScheduleSlot(new Date());
      const post = await generateUniqueFacebookPost({ dateKey: next.dateKey, slotIndex: next.slotIndex });
      await ctx.reply(
        "معاينة منشور مولّد بالذكاء الاصطناعي (لن يتم نشره):\n" +
        "التاريخ: " + next.dateKey + " | الوقت: " + String(next.hour).padStart(2, "0") + ":" + String(next.minute).padStart(2, "0") + " بتوقيت تركيا\n\n" + post,
        { disable_web_page_preview: true }
      );
    } catch (err) {
      const diagnostics = err.diagnostics || {};
      console.error("Facebook AI preview failed:", JSON.stringify({
        code: err.code || "UNKNOWN",
        operation: err.facebookOperation || "content_generation",
        httpStatus: diagnostics.httpStatus ?? err.facebookHttpStatus ?? err.httpStatus ?? null,
        manusErrorCode: diagnostics.manusErrorCode ?? null,
        taskStatus: diagnostics.taskStatus ?? null,
        hasStructuredOutput: typeof diagnostics.hasStructuredOutput === "boolean" ? diagnostics.hasStructuredOutput : null,
        extractionReason: diagnostics.extractionReason ?? null,
        facebookCode: err.facebookCode || null,
        facebookSubcode: err.facebookSubcode || null,
        facebookType: err.facebookType || null,
        message: redactDiagnosticText(diagnostics.safeMessage || err.facebookMessage || err.message, 300)
      }));
      await ctx.reply("تعذّر توليد المعاينة عبر Manus AI. تأكد من إعداد MANUS_API_KEY في Render ثم راجع سجل Render. لم يتم نشر أي منشور.");
    }
  });

  bot.command("fbstatus", async (ctx) => {
    if (!(await requireAdminChat(ctx))) return;
    const config = getFacebookConfig();
    if (!config.pageId || !config.pageAccessToken) {
      return ctx.reply("ربط فيسبوك غير مكتمل. يلزم ضبط FACEBOOK_PAGE_ID وFACEBOOK_PAGE_ACCESS_TOKEN في Render. لم يتم إجراء أي اتصال أو نشر.");
    }
    return ctx.reply("إعدادات فيسبوك موجودة في الخادم. للتحقق من الصفحة أرسل /fbcheck. لم يتم نشر أي منشور.");
  });

  bot.command("fbtokenexchange", async (ctx) => {
    if (!(await requireAdminChat(ctx))) return;
    const shortLivedUserToken = String(ctx.message?.text || "").trim().split(/[ \t]+/).slice(1).join("");
    // Remove the incoming command immediately so the short-lived token is not
    // retained in the administrator's Telegram chat history.
    await ctx.deleteMessage().catch(() => {});
    if (!shortLivedUserToken) {
      return ctx.reply("أرسل رمز المستخدم المؤقت بعد الأمر هكذا: /fbtokenexchange ثم مسافة ثم الرمز. استخدم المحادثة الخاصة مع البوت فقط.");
    }
    try {
      const result = await exchangeFacebookPageToken({ userAccessToken: shortLivedUserToken });
      const expiryNotice = result.pageTokenExpiresAt || result.dataAccessExpiresAt
        ? "تنبيه: بيانات Meta تشير إلى انتهاء/انتهاء صلاحية الوصول في " + new Date(Math.max(result.pageTokenExpiresAt, result.dataAccessExpiresAt) * 1000).toISOString() + "."
        : "تحقق Meta من الرمز وأفاد بأنه لا يملك تاريخ انتهاء محدداً حالياً؛ لكنه قد يُلغى لاحقاً عند سحب الصلاحيات أو تغيير أمان الحساب.";
      const reply = await ctx.reply(
        "تم التحقق بنجاح من صفحة " + result.pageName + " (" + result.pageId + ").\n" +
        "انسخ رمز الصفحة التالي إلى متغير FACEBOOK_PAGE_ACCESS_TOKEN في Render. لن يتم تغيير أي إعداد تلقائياً.\n\n" +
        "<code>" + result.pageAccessToken + "</code>\n\n" +
        expiryNotice + "\nسيُحذف هذا الرد تلقائياً بعد 3 دقائق. لا تشارك الرمز مع أي شخص.",
        { parse_mode: "HTML" }
      );
      const cleanup = setTimeout(() => {
        ctx.telegram.deleteMessage(ctx.chat.id, reply.message_id).catch(() => {});
      }, 3 * 60 * 1000);
      if (typeof cleanup.unref === "function") cleanup.unref();
    } catch (err) {
      const missing = Array.isArray(err.missingPermissions) ? " الصلاحيات الناقصة: " + err.missingPermissions.join(", ") + "." : "";
      console.warn("Facebook Page token exchange failed:", {
        code: err.code || "UNKNOWN",
        operation: err.operation || null,
        httpStatus: err.httpStatus || null,
        facebookCode: err.facebookCode || null,
        facebookSubcode: err.facebookSubcode || null
      });
      await ctx.reply("لم يكتمل تحويل الرمز أو التحقق من الصفحة. السبب: " + (err.code || "UNKNOWN") + "." + missing + " لم يتم تغيير رمز Render الحالي ولم يتم نشر أي منشور.");
    }
  });

  bot.command("fbcheck", async (ctx) => {
    if (!(await requireAdminChat(ctx))) return;
    try {
      const page = await checkFacebookPage();
      const latestPost = await getLatestFacebookPagePost();
      const historyStatus = latestPost ? "تمت قراءة أحدث منشور بنجاح." : "لم يظهر أي منشور سابق في سجل الصفحة.";
      await ctx.reply(
        "اتصال Meta ناجح، وهوية الصفحة صحيحة.\nالصفحة المرتبطة: " + page.name +
        "\nمعرّف الصفحة: " + page.id + "\n" + historyStatus +
        "\nهذا الفحص للقراءة فقط ولا يثبت صلاحية النشر pages_manage_posts؛ لا يمكن تأكيد صلاحية الكتابة دون تنفيذ نشر فعلي بموافقتك.\nلم يتم نشر أي منشور."
      );
    } catch (err) {
      console.warn("Facebook Page read-only preflight failed:", JSON.stringify({
        code: err.code || "UNKNOWN",
        operation: err.facebookOperation || "preflight",
        httpStatus: err.facebookHttpStatus || null,
        facebookCode: err.facebookCode || null,
        facebookSubcode: err.facebookSubcode || null,
        facebookType: err.facebookType || null,
        message: redactDiagnosticText(err.facebookMessage || err.message, 300)
      }));
      const message = err.code === "FACEBOOK_NOT_CONFIGURED"
        ? "إعدادات الربط غير مكتملة. أضف بيانات الصفحة إلى Render."
        : "تعذر التحقق من الصفحة أو قراءة سجل منشوراتها. راجع صلاحيات pages_show_list وpages_read_engagement ورمز وصول الصفحة.";
      await ctx.reply(message);
    }
  });


  const pendingTelegramScreenshotChats = new Set();
  const pendingFacebookPhotoAlbums = new Map();
  const pendingFacebookVideos = new Map();
  const pendingFacebookPhotos = new Map();
  const FACEBOOK_TELEGRAM_MAX_MEDIA_BYTES = 20 * 1024 * 1024;

  async function downloadTelegramMedia(ctx, fileId, expectedKind) {
    let stage = "validate_file_id";
    try {
      if (typeof fileId !== "string" || !fileId.trim()) {
        throw new Error("لم يصل معرف الملف من رسالة تلغرام. أعد إرسال الفيديو كفيديو أو ملف MP4.");
      }

      stage = "telegram_get_file";
      const telegramFile = await ctx.telegram.getFile(fileId);
      if (!telegramFile || typeof telegramFile.file_path !== "string" || !telegramFile.file_path.trim()) {
        throw new Error("تلغرام لم يُرجع مسار الملف للتنزيل.");
      }

      stage = "telegram_file_link";
      const fileLink = await ctx.telegram.getFileLink(telegramFile);
      const fileUrl = fileLink instanceof URL ? fileLink : new URL(String(fileLink || ""));
      if (!["https:", "http:"].includes(fileUrl.protocol)) {
        throw new Error("رابط تنزيل الملف من تلغرام غير صالح.");
      }

      stage = "download_file";
      const response = await fetch(fileUrl);
      if (!response.ok) throw new Error("تعذر تنزيل الملف من تلغرام (HTTP " + response.status + ").");
      const declaredLength = Number(response.headers.get("content-length") || 0);
      if (declaredLength > FACEBOOK_TELEGRAM_MAX_MEDIA_BYTES) throw new Error("حجم الملف يتجاوز حد 20 ميغابايت المدعوم حالياً.");

      stage = "read_file";
      const arrayBuffer = await response.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);
      if (!buffer.length || buffer.length > FACEBOOK_TELEGRAM_MAX_MEDIA_BYTES) throw new Error("حجم الملف غير صالح أو يتجاوز 20 ميغابايت.");

      const pathName = fileUrl.pathname.toLowerCase();
      const contentType = String(response.headers.get("content-type") || "").split(";")[0].toLowerCase();
      if (expectedKind === "photo") {
        const type = contentType.startsWith("image/") ? contentType : (pathName.endsWith(".png") ? "image/png" : "image/jpeg");
        if (!["image/jpeg", "image/png", "image/gif", "image/bmp", "image/tiff"].includes(type)) throw new Error("صيغة الصورة غير مدعومة.");
        return { buffer, contentType: type, filename: pathName.split("/").pop() || (type === "image/png" ? "photo.png" : "photo.jpg") };
      }
      const type = contentType.startsWith("video/") ? contentType : "video/mp4";
      if (!["video/mp4", "video/quicktime", "video/x-m4v"].includes(type)) throw new Error("صيغة الفيديو غير مدعومة حالياً. أرسل MP4 أو MOV.");
      return { buffer, contentType: type, filename: pathName.split("/").pop() || "telegram-video.mp4" };
    } catch (err) {
      if (err && typeof err === "object") err.telegramMediaStage = stage;
      throw err;
    }
  }

  async function publishIncomingFacebookPhotos(ctx, entries) {
    if (!(await requireAdminChat(ctx))) return;
    if (facebookPostInFlight) return ctx.reply("يوجد نشر آخر قيد التنفيذ. أعد إرسال الصور بعد انتهائه.");
    facebookPostInFlight = true;
    try {
      const photos = [];
      let caption = "";
      for (const entry of entries) {
        const sizes = entry.message.photo || [];
        const largest = sizes[sizes.length - 1];
        if (!largest?.file_id) continue;
        photos.push(await downloadTelegramMedia(entry.ctx, largest.file_id, "photo"));
        if (!caption && entry.message.caption) caption = String(entry.message.caption).slice(0, 5000);
      }
      if (!photos.length) return ctx.reply("لم أتمكن من قراءة الصور المرسلة.");
      const requestId = crypto.randomUUID();
      const timer = setTimeout(() => pendingFacebookPhotos.delete(requestId), 10 * 60 * 1000);
      pendingFacebookPhotos.set(requestId, { photos, message: caption, timer });
      const keyboard = photos.length === 1
        ? [[
            { text: "📖 نشر كقصة", callback_data: "fbphoto:story:" + requestId },
            { text: "🖼️ نشر كمنشور", callback_data: "fbphoto:post:" + requestId }
          ]]
        : [[{ text: "🖼️ نشر ألبوم كمنشور", callback_data: "fbphoto:post:" + requestId }]];
      await ctx.reply(photos.length === 1
        ? "وصلت الصورة. اختر طريقة النشر على صفحة ابن العرب ستور:"
        : "وصل الألبوم (" + photos.length + " صور). اختر طريقة النشر:", {
        reply_markup: { inline_keyboard: keyboard }
      });
    } catch (err) {
      console.warn("Telegram photo preparation failed:", err.code || err.name || err.message);
      await ctx.reply("تعذر تجهيز الصور للنشر: " + String(err.message || "خطأ غير معروف").slice(0, 250));
    } finally {
      facebookPostInFlight = false;
    }
  }

  bot.action(/^fbphoto:(story|post):([a-f0-9-]+)$/, async (ctx) => {
    if (!(await requireAdminChat(ctx))) return;
    const [, mode, requestId] = ctx.match;
    const pending = pendingFacebookPhotos.get(requestId);
    if (!pending) return ctx.answerCbQuery("انتهت صلاحية طلب الصورة. أعد إرسالها.");
    if (facebookPostInFlight) return ctx.answerCbQuery("يوجد نشر آخر قيد التنفيذ.");
    if (mode === "story" && pending.photos.length !== 1) return ctx.answerCbQuery("القصة متاحة للصورة المفردة فقط.");
    clearTimeout(pending.timer);
    pendingFacebookPhotos.delete(requestId);
    facebookPostInFlight = true;
    try {
      await ctx.answerCbQuery("بدأ النشر...");
      await ctx.editMessageText(mode === "story"
        ? "⏳ جارٍ رفع الصورة ونشرها كقصة على Facebook..."
        : "⏳ جارٍ نشر الصورة على صفحة ابن العرب ستور...");
      if (mode === "story") {
        const result = await publishFacebookPagePhotoStory(pending.photos[0]);
        await ctx.telegram.sendMessage(ctx.chat.id,
          "✅ تم نشر قصة الصورة على صفحة ابن العرب ستور.\\nhttps://www.facebook.com/" + encodeURIComponent(result.id));
      } else {
        const result = await publishFacebookPagePhotos({ photos: pending.photos, message: pending.message });
        await ctx.telegram.sendMessage(ctx.chat.id,
          "✅ تم نشر " + pending.photos.length + " صورة على صفحة ابن العرب ستور.\\nhttps://www.facebook.com/" + encodeURIComponent(result.id));
      }
    } catch (err) {
      console.warn("Telegram Facebook photo publishing failed:", mode, err.code || err.name || err.message);
      await ctx.telegram.sendMessage(ctx.chat.id,
        "تعذر نشر الصورة: " + String(err.message || "خطأ غير معروف").slice(0, 250));
    } finally {
      facebookPostInFlight = false;
    }
  });

  bot.on("photo", async (ctx) => {
    if (!(await requireAdminChat(ctx))) return;

    // Send a photo with caption /screen to create a short-lived, one-time review link.
    // Normal photo messages keep their existing Facebook publishing behavior.
    const screenshotCommand = String(ctx.message.caption || "").trim();
    const isScreenshotRequest = pendingTelegramScreenshotChats.has(String(ctx.chat.id)) ||
      /^\/(?:screen|screenshot)(?:@\w+)?(?:\s|$)/i.test(screenshotCommand);
    if (isScreenshotRequest) {
      pendingTelegramScreenshotChats.delete(String(ctx.chat.id));
      try {
        const sizes = Array.isArray(ctx.message.photo) ? ctx.message.photo : [];
        const largest = sizes[sizes.length - 1];
        if (!largest?.file_id) return ctx.reply("لم أتمكن من قراءة لقطة الشاشة. أعد إرسالها مع كتابة /screen في الوصف.");
        const media = await downloadTelegramMedia(ctx, largest.file_id, "photo");
        if (!["image/jpeg", "image/png", "image/webp"].includes(media.contentType) || media.buffer.length > 10 * 1024 * 1024) {
          return ctx.reply("الصورة يجب أن تكون JPEG أو PNG أو WEBP وبحجم لا يتجاوز 10 ميغابايت.");
        }
        const screenshotToken = crypto.randomBytes(32).toString("base64url");
        const timer = setTimeout(() => pendingTelegramScreenshots.delete(screenshotToken), 10 * 60 * 1000);
        pendingTelegramScreenshots.set(screenshotToken, { buffer: media.buffer, contentType: media.contentType, timer });
        const baseUrl = String(process.env.RENDER_EXTERNAL_URL || "https://ibnalarabstore-telegram.onrender.com").replace(/\/+$/, "");
        return ctx.reply(
          "وصلت لقطة الشاشة. هذا رابط مؤقت خاص، صالح لمدة 10 دقائق ويمكن فتحه أكثر من مرة أثناء المراجعة:\n" +
          baseUrl + "/api/telegram/screenshot-view/" + screenshotToken
        );
      } catch (err) {
        console.warn("Telegram screenshot intake failed:", err.code || err.name || "Error");
        return ctx.reply("تعذر تجهيز رابط لقطة الشاشة. أعد المحاولة بصورة أصغر.");
      }
    }

    const groupId = String(ctx.message.media_group_id || "");
    if (!groupId) return publishIncomingFacebookPhotos(ctx, [{ ctx, message: ctx.message }]);
    let album = pendingFacebookPhotoAlbums.get(groupId);
    if (!album) {
      album = { ctx, entries: [], timer: null };
      pendingFacebookPhotoAlbums.set(groupId, album);
    }
    album.entries.push({ ctx, message: ctx.message });
    if (album.timer) clearTimeout(album.timer);
    album.timer = setTimeout(() => {
      pendingFacebookPhotoAlbums.delete(groupId);
      publishIncomingFacebookPhotos(album.ctx, album.entries).catch(err => console.warn("Photo album publish failed:", err.code || err.message));
    }, 1200);
  });

  async function handleIncomingFacebookVideo(ctx, fileId, caption) {
    if (!(await requireAdminChat(ctx))) return;
    if (facebookPostInFlight) return ctx.reply("يوجد نشر آخر قيد التنفيذ. أعد إرسال الفيديو بعد انتهائه.");
    try {
      const durationSeconds = Number(ctx.message.video?.duration || ctx.message.document?.duration || 0);
      const video = await downloadTelegramMedia(ctx, fileId, "video");
      const requestId = crypto.randomUUID();
      const timer = setTimeout(() => pendingFacebookVideos.delete(requestId), 10 * 60 * 1000);
      pendingFacebookVideos.set(requestId, {
        buffer: video.buffer,
        filename: video.filename,
        durationSeconds,
        message: String(caption || "").slice(0, 5000),
        timer
      });
      await ctx.reply("وصل الفيديو. اختر طريقة النشر على صفحة ابن العرب ستور:", {
        reply_markup: {
          inline_keyboard: [[
            { text: "📖 نشر كقصة", callback_data: "fbvideo:story:" + requestId },
            { text: "🎬 نشر كـ Reel", callback_data: "fbvideo:reel:" + requestId },
            { text: "📹 فيديو عادي", callback_data: "fbvideo:post:" + requestId }
          ]]
        }
      });
    } catch (err) {
      console.warn("Telegram video preparation failed:", JSON.stringify({
        stage: err.telegramMediaStage || "queue_or_reply",
        code: err.code || null,
        name: err.name || "Error",
        message: String(err.message || "Unknown error").slice(0, 300),
        stack: String(err.stack || "").split("\\n").slice(0, 4).join(" | ")
      }));
      await ctx.reply("تعذر تجهيز الفيديو للنشر: " + String(err.message || "خطأ غير معروف").slice(0, 250));
    }
  }

  bot.action(/^fbvideo:(story|reel|post):([a-f0-9-]+)$/, async (ctx) => {
    if (!(await requireAdminChat(ctx))) return;
    const [, mode, requestId] = ctx.match;
    const pending = pendingFacebookVideos.get(requestId);
    if (mode === "story" && (!Number.isFinite(Number(pending?.durationSeconds)) || Number(pending.durationSeconds) <= 0 || Number(pending.durationSeconds) > 60)) {
      await ctx.answerCbQuery("قصة الفيديو يجب ألا تتجاوز 60 ثانية.");
      return;
    }
    if (!pending) {
      await ctx.answerCbQuery("انتهت صلاحية طلب الفيديو. أعد إرسال الفيديو.");
      return;
    }
    if (facebookPostInFlight) {
      await ctx.answerCbQuery("يوجد نشر آخر قيد التنفيذ.");
      return;
    }
    clearTimeout(pending.timer);
    pendingFacebookVideos.delete(requestId);
    facebookPostInFlight = true;

    // A Reel can take longer than the Telegram webhook's 90-second request window:
    // FFmpeg normalization may take up to 120s, followed by Meta upload/processing.
    // Acknowledge the callback now and continue the work outside the webhook request.
    try {
      await ctx.answerCbQuery("بدأ النشر...");
      await ctx.editMessageText(mode === "story"
        ? "⏳ بدأ تجهيز الفيديو ورفعه كقصة. سأرسل النتيجة عند الانتهاء..."
        : mode === "reel"
          ? "⏳ بدأ تجهيز الفيديو تلقائياً بصيغة Reel. سأرسل النتيجة عند الانتهاء..."
          : "⏳ بدأ رفع الفيديو العادي إلى صفحة ابن العرب ستور. سأرسل النتيجة عند الانتهاء...");
    } catch (err) {
      facebookPostInFlight = false;
      console.warn("Telegram Facebook video acknowledgement failed:", err.code || err.message || "UNKNOWN");
      return;
    }

    setImmediate(async () => {
      try {
        let publishPayload = pending;
        if (mode === "reel" || mode === "story") {
          await ctx.telegram.sendMessage(ctx.chat.id, "⏳ جارٍ تصحيح الفيديو تلقائياً بصيغة Reel متوافقة...");
          const normalized = await normalizeFacebookReelVideo(pending.buffer, pending.filename);
          publishPayload = { ...pending, buffer: normalized.buffer, filename: normalized.filename };
          console.log("FACEBOOK_REEL_VIDEO_NORMALIZED", JSON.stringify({
            originalBytes: pending.buffer.length,
            normalizedBytes: normalized.buffer.length,
            output: normalized.filename,
            width: 720,
            height: 1280,
            fps: 30
          }));
          await ctx.telegram.sendMessage(ctx.chat.id, "⏳ اكتمل تصحيح الفيديو. جارٍ رفعه والتحقق من النشر على Facebook...");
        }
        const result = mode === "story"
          ? await publishFacebookPageVideoStory({ ...publishPayload, durationSeconds: pending.durationSeconds })
          : mode === "reel"
            ? await publishFacebookPageReel(publishPayload)
            : await publishFacebookPageVideo(publishPayload);
        const link = mode === "reel"
          ? "https://www.facebook.com/reel/" + encodeURIComponent(result.id)
          : "https://www.facebook.com/" + encodeURIComponent(result.id);
        await ctx.telegram.sendMessage(ctx.chat.id, mode === "story"
          ? "✅ تم نشر قصة الفيديو على صفحة ابن العرب ستور.\n" + link
          : mode === "reel"
            ? "✅ تم نشر الـReel وتأكد فيسبوك من اكتمال المعالجة والنشر على صفحة ابن العرب ستور.\n" + link
            : "✅ تم إرسال الفيديو العادي للنشر على صفحة ابن العرب ستور.\n" + link);
      } catch (err) {
        console.warn("Telegram Facebook video publishing failed:", mode, JSON.stringify({
          code: err.code || err.name || "UNKNOWN",
          facebookCode: err.facebookCode ?? null,
          facebookHttpStatus: err.facebookHttpStatus ?? null,
          videoStatus: err.facebookVideoStatus ?? null,
          uploadingStatus: err.facebookUploadingStatus ?? null,
          processingStatus: err.facebookProcessingStatus ?? null,
          processingProgress: err.facebookProcessingProgress ?? null,
          publishingStatus: err.facebookPublishingStatus ?? null,
          processingError: err.facebookProcessingError ?? err.facebookMessage ?? null,
          statusSnapshot: err.facebookStatusSnapshot ?? null,
          videoId: err.facebookVideoId ?? null
        }));
        const diagnostic = err.facebookProcessingError || err.facebookMessage || (err.facebookCode ? "Meta code: " + err.facebookCode : "");
        await ctx.telegram.sendMessage(ctx.chat.id,
          "تعذر نشر الفيديو: " + String(err.message || "خطأ غير معروف").slice(0, 250) +
          (diagnostic ? "\nتفاصيل فيسبوك: " + String(diagnostic).slice(0, 250) : "")
        ).catch(sendErr => console.warn("Could not send Facebook publishing error to Telegram:", sendErr.code || sendErr.message));
      } finally {
        facebookPostInFlight = false;
      }
    });
  });

  bot.on("video", async (ctx) => handleIncomingFacebookVideo(ctx, ctx.message.video?.file_id, ctx.message.caption));
  bot.on("document", async (ctx) => {
    const doc = ctx.message.document;
    if (String(doc?.mime_type || "").startsWith("video/")) {
      return handleIncomingFacebookVideo(ctx, doc.file_id, ctx.message.caption);
    }
  });

  bot.command("fbpost", async (ctx) => {
    if (!(await requireAdminChat(ctx))) return;
    const message = extractFacebookPostMessage(ctx.message?.text);
    if (!message) return ctx.reply("اكتب نص المنشور بعد الأمر هكذا:\n/fbpost مزايا ابن العرب ستور...");
    if (facebookPostInFlight) {
      return ctx.reply("يوجد طلب نشر قيد المعالجة حالياً. انتظر حتى ينتهي قبل إرسال طلب آخر.");
    }

    facebookPostInFlight = true;
    try {
      const cooldownMs = getFacebookPostCooldownMs(process.env.FACEBOOK_POST_COOLDOWN_MS);
      // Read the latest published Page post from Meta on every attempt. This
      // survives Render restarts and also accounts for posts made outside this bot.
      const latestPost = await getLatestFacebookPagePost();
      if (latestPost) {
        const remainingMs = cooldownMs - (Date.now() - latestPost.timestamp);
        if (remainingMs > 0) {
          return ctx.reply("لحماية الصفحة من النشر المتكرر، انتظر " + Math.ceil(remainingMs / 60000) + " دقيقة قبل نشر منشور آخر.");
        }
      }

      const result = await publishFacebookPagePost({ message });
      await ctx.reply("تم نشر المنشور بنجاح على صفحة فيسبوك.\nمعرّف المنشور: " + result.id + "\nhttps://www.facebook.com/" + encodeURIComponent(result.id));
    } catch (err) {
      console.warn("Facebook Page publishing failed:", err.code || err.facebookCode || err.name);
      const messageText = err.code === "FACEBOOK_NOT_CONFIGURED"
        ? "ربط فيسبوك غير مكتمل. أضف بيانات الصفحة إلى Render أولاً."
        : err.code === "FACEBOOK_POST_TOO_LONG" || err.code === "FACEBOOK_INVALID_LINK" || err.code === "FACEBOOK_EMPTY_POST"
          ? err.message
          : "تعذر التحقق من سجل منشورات الصفحة أو النشر. لم نتابع النشر لحماية الصفحة. تحقق من صلاحيات pages_read_engagement وpages_manage_posts ورمز وصول الصفحة.";
      await ctx.reply(messageText);
    } finally {
      facebookPostInFlight = false;
    }
  });

  bot.hears("📸 إرسال لقطة شاشة للمراجعة", async (ctx) => {
    if (!(await requireAdminChat(ctx))) return;
    pendingTelegramScreenshotChats.add(String(ctx.chat.id));
    await ctx.reply("تمام. أرسل الآن لقطة الشاشة كصورة، بدون كتابة أي أمر.\nاضغط «❌ إلغاء» إذا أردت التراجع.");
  });
  bot.hears("❌ إلغاء", async (ctx) => {
    if (!(await requireAdminChat(ctx))) return;
    pendingTelegramScreenshotChats.delete(String(ctx.chat.id));
    await ctx.reply("تم إلغاء استقبال لقطة الشاشة.");
  });

  bot.start(async (ctx) => {
    await ctx.reply("أهلاً بك في بوت إشعارات ابن العرب ستور.");
    const isAdmin = ctx.chat?.type === "private" && chatId && String(ctx.chat.id) === String(chatId);
    const extra = isAdmin ? {
      reply_markup: {
        keyboard: [
          [{ text: "📸 إرسال لقطة شاشة للمراجعة" }],
          [{ text: "❌ إلغاء" }]
        ],
        resize_keyboard: true,
        is_persistent: true
      }
    } : {};
    await ctx.reply("رقم المحادثة الخاص بك (Chat ID): " + ctx.chat.id + "\nأضِفه في إعدادات الخدمة ضمن TELEGRAM_CHAT_ID لتصلك إشعارات الإيداع وطلبات الشحن.", extra);
  });
  bot.command("id", async (ctx) => ctx.reply("Chat ID: " + ctx.chat.id));
  bot.help(async (ctx) => ctx.reply("أرسل /id لمعرفة رقم المحادثة. هذا البوت مخصص لإشعارات إدارة ابن العرب ستور."));
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"]/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]));
}
function formatMoney(amount, currency) {
  const n = Number(amount);
  return (Number.isFinite(n) ? n.toLocaleString("en-US", { maximumFractionDigits: 2 }) : "—") + " " + escapeHtml(currency || "");
}
async function convertWalletCurrencyAmount(amount, from, to, rates) {
  const perUsd = { USD: 1, TRY: rates?.usdToTry, SYP: rates?.usdToSyp };
  if (!Number.isFinite(Number(amount)) || Number(amount) <= 0 ||
      !Number.isFinite(Number(perUsd[from])) || !Number.isFinite(Number(perUsd[to])) ||
      Number(perUsd[from]) <= 0 || Number(perUsd[to]) <= 0) return null;
  const { decimalMultiply, decimalDivideToNumberAtLeast, decimalCeilToNumber } = await decimalMathPromise;
  const numerator = decimalMultiply(amount, perUsd[to]);
  const converted = decimalDivideToNumberAtLeast(numerator, perUsd[from]);
  return Number.isFinite(converted) && converted > 0 ? decimalCeilToNumber(converted, 2) : null;
}
async function sendAdminMessage(message) {
  if (!chatId || !bot) throw new Error("Telegram token or chat ID is not configured.");
  await bot.telegram.sendMessage(chatId, message, { parse_mode: "HTML", disable_web_page_preview: true });
}

async function sendEventNotification(eventId, message) {
  if (!db) throw new Error("Firebase Admin is unavailable.");
  if (!bot || !chatId) throw new Error("Telegram bot or administrator chat ID is not configured.");
  const eventRef = db.collection("telegramNotificationEvents").doc(eventId);
  try {
    // A single create-only write deduplicates a successfully claimed event.
    // If Telegram rejects the message, remove the claim so a client retry can deliver it.
    await eventRef.create({
      kind: eventId.split("_", 1)[0],
      status: "claimed",
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    });
  } catch (err) {
    if (err.code === 6 || String(err.code || "").toLowerCase().includes("already-exists")) return false;
    throw err;
  }
  try {
    await sendAdminMessage(message);
    return true;
  } catch (err) {
    try { await eventRef.delete(); }
    catch (cleanupError) {
      console.error("Could not release failed Telegram notification claim:", cleanupError.code || cleanupError.message);
    }
    throw err;
  }
}
async function sendGameMonitorReportDocument(reportId, gameName, reportBuffer, summary) {
  if (!db) throw new Error("Firebase Admin is unavailable.");
  if (!bot || !chatId) throw new Error("Telegram bot or administrator chat ID is not configured.");
  if (!Buffer.isBuffer(reportBuffer) || reportBuffer.length < 1 || reportBuffer.length > 8 * 1024 * 1024) {
    throw new Error("Game-monitor report document is outside the allowed size.");
  }
  const digest = crypto.createHash("sha256").update(String(reportId)).digest("hex");
  const eventRef = db.collection("telegramNotificationEvents").doc("game_monitor_" + digest);
  try {
    await eventRef.create({
      kind: "game_monitor",
      status: "claimed",
      reportId: String(reportId),
      gameName: String(gameName).slice(0, 100),
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    });
  } catch (error) {
    if (error.code === 6 || String(error.code || "").toLowerCase().includes("already-exists")) {
      const existing = await eventRef.get();
      if (existing.exists && existing.get("status") === "sent") {
        return { delivered: true, duplicate: true };
      }
      if (existing.exists && existing.get("status") === "delivery_unknown") {
        return { delivered: false, duplicate: true, deliveryUnknown: true };
      }
      if (existing.exists && existing.get("status") === "claimed") {
        const createdAt = existing.get("createdAt")?.toMillis?.() || 0;
        if (createdAt > 0 && Date.now() - createdAt > 10 * 60 * 1000) {
          await eventRef.update({
            status: "delivery_unknown",
            lastErrorCode: "stale_delivery_claim",
            deliveryAttemptAt: admin.firestore.FieldValue.serverTimestamp()
          });
          return { delivered: false, duplicate: true, deliveryUnknown: true };
        }
      }
      return { delivered: false, duplicate: true, pending: true };
    }
    throw error;
  }

  try {
    const fileName = "yaahlan-game-monitor-" + digest.slice(0, 12) + ".txt";
    const message = await bot.telegram.sendDocument(
      chatId,
      Input.fromBuffer(reportBuffer, fileName),
      { caption: String(summary || "تقرير مراقبة لعبة").slice(0, 900) }
    );
    await eventRef.update({
      status: "sent",
      telegramMessageId: Number(message?.message_id || 0),
      sentAt: admin.firestore.FieldValue.serverTimestamp()
    });
    return { delivered: true, duplicate: false };
  } catch (error) {
    try {
      await eventRef.update({
        status: "delivery_unknown",
        lastErrorCode: String(error.code || error.name || "TelegramError").slice(0, 80),
        deliveryAttemptAt: admin.firestore.FieldValue.serverTimestamp()
      });
    } catch (statusError) {
      console.error("Could not persist game-monitor delivery state:", statusError.code || statusError.message);
    }
    // Keep the idempotency claim: a timeout may happen after Telegram accepted the document.
    // Retrying automatically here could send the same 24-hour report twice.
    return { delivered: false, duplicate: false, deliveryUnknown: true };
  }
}

async function getCustomerAccountNumber(data) {
  if (data.accountNumber !== undefined && data.accountNumber !== null && data.accountNumber !== "") {
    return String(data.accountNumber);
  }
  const uid = String(data.userId || data.uid || "");
  if (!uid || !db) return "غير متوفر";
  try {
    const userDoc = await db.collection("users").doc(uid).get();
    if (userDoc.exists) {
      const accountNumber = userDoc.get("accountNumber");
      if (accountNumber !== undefined && accountNumber !== null && accountNumber !== "") {
        return String(accountNumber);
      }
    }
    const matchingUsers = await db.collection("users").where("uid", "==", uid).limit(1).get();
    if (!matchingUsers.empty) {
      const accountNumber = matchingUsers.docs[0].get("accountNumber");
      if (accountNumber !== undefined && accountNumber !== null && accountNumber !== "") {
        return String(accountNumber);
      }
    }
  } catch (err) {
    console.error("Customer account number lookup failed:", err.code || err.message);
  }
  return "غير متوفر";
}

async function makeMessage(data, documentId, kind) {
  const id = escapeHtml(data.displayId || documentId);
  const accountNumber = escapeHtml(await getCustomerAccountNumber(data));
  if (kind === "deposit") {
    return [
      "💰 <b>طلب إيداع جديد</b>",
      "رقم الطلب: <code>" + id + "</code>",
      "المبلغ: <b>" + formatMoney(data.amount, data.currency) + "</b>",
      "الطريقة: " + escapeHtml(data.method || "—"),
      "مرجع التحويل: " + escapeHtml(data.reference || "—"),
      "رقم العميل: <code>" + accountNumber + "</code>"
    ].join("\n");
  }
  return [
    "📦 <b>طلب شحن جديد</b>",
    "رقم الطلب: <code>" + id + "</code>",
    "الخدمة: " + escapeHtml(data.serviceName || "—"),
    "المبلغ: <b>" + formatMoney(data.amount, data.currency) + "</b>",
    "الكمية: " + escapeHtml(data.quantity ?? "—"),
    "الوجهة / الحساب: " + escapeHtml(data.target || "—"),
    "رقم العميل: <code>" + accountNumber + "</code>",
    "العميل: " + escapeHtml(data.customerName || data.customerEmail || "—")
  ].join("\n");
}

const collections = [
  { name: "depositRequests", kind: "deposit" },
  { name: "orders", kind: "order" }
];
let polling = false;
let pollTimer;
let notificationCursorsReady = false;

async function initializeCursor(collectionName) {
  const stateRef = db.collection("telegramBotState").doc(collectionName);
  const state = await stateRef.get();
  if (!state.exists) {
    await stateRef.create({
      lastCreatedAt: admin.firestore.Timestamp.fromMillis(0),
      lastDocumentId: "",
      initializedAt: admin.firestore.FieldValue.serverTimestamp()
    });
    console.log("Initialized notification cursor from the beginning for " + collectionName + ".");
  }
}

async function notifyDocument(doc, kind) {
  const data = doc.data();
  if (data.telegramNotifiedAt) return false;
  const message = await makeMessage(data, doc.id, kind);
  const receiptMatch = kind === "deposit" && typeof data.receiptImageDataUrl === "string" ? data.receiptImageDataUrl.match(/^data:image\/webp;base64,([A-Za-z0-9+/=]+)$/) : null;
  if (receiptMatch && bot && chatId) await bot.telegram.sendPhoto(chatId, { source: Buffer.from(receiptMatch[1], "base64") }, { caption: message, parse_mode: "HTML" });
  else await sendAdminMessage(message);
  await doc.ref.update({ telegramNotifiedAt: admin.firestore.FieldValue.serverTimestamp() });
  console.log("Telegram notification sent: collection=" + doc.ref.parent.id + ", document=" + doc.id);
  return true;
}

async function processPendingDeposits() {
  const snapshot = await db.collection("depositRequests").where("status", "==", "pending").get();
  let sent = 0;
  for (const doc of snapshot.docs) {
    if (doc.data().telegramNotifiedAt) continue;
    await notifyDocument(doc, "deposit");
    sent++;
  }
  console.log("Pending deposit scan complete: found=" + snapshot.size + ", sent=" + sent);
}

async function processCollection(collectionName, kind) {
  const stateRef = db.collection("telegramBotState").doc(collectionName);
  const stateSnap = await stateRef.get();
  if (!stateSnap.exists) throw new Error("Missing notification cursor for " + collectionName);
  const state = stateSnap.data();
  const cursorTime = state.lastCreatedAt;
  const cursorId = state.lastDocumentId || "";

  let query = db.collection(collectionName)
    .orderBy("createdAt", "asc")
    .orderBy(admin.firestore.FieldPath.documentId(), "asc")
    .limit(100);
  if (cursorTime) {
    if (cursorId) query = query.startAfter(cursorTime, db.collection(collectionName).doc(cursorId));
    else query = query.startAfter(cursorTime);
  }
  const snapshot = await query.get();
  let sent = 0;

  for (const doc of snapshot.docs) {
    const data = doc.data();
    if (!data.telegramNotifiedAt) {
      await notifyDocument(doc, kind);
      sent++;
    }
    await stateRef.set({
      lastCreatedAt: data.createdAt || admin.firestore.Timestamp.now(),
      lastDocumentId: doc.id,
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    }, { merge: true });
  }
  if (snapshot.size) console.log("Collection scan complete: collection=" + collectionName + ", fetched=" + snapshot.size + ", sent=" + sent);
}

async function pollNewRequests() {
  if (polling || !chatId || !db || !bot) return;
  polling = true;
  try {
    // Use the incremental per-collection cursor only. Avoid rescanning the entire
    // pending-deposits collection on every cycle, which multiplies Firestore reads.
    for (const item of collections) await processCollection(item.name, item.kind);
  } catch (err) {
    console.error("Notification polling failed:", err.stack || err.message);
  } finally {
    polling = false;
  }
}

if (bot) {
  bot.catch(err => console.error("Telegram bot error:", err.message));
  // A deterministic secret keeps overlapping Render instances on the same webhook URL.
  const webhookSecret = crypto.createHash("sha256").update(token).digest("hex");
  const webhookPath = "/telegram-webhook/" + webhookSecret;
  app.use(bot.webhookCallback(webhookPath, { secretToken: webhookSecret }));
}

/*
 * Automatic AlayhamCell catalog synchronization.
 * Refreshes supplier metadata, storefront categories (derived from name/category),
 * and image URLs on a recurring schedule. Existing customer sale prices are never
 * overwritten; only supplierPrice is refreshed for existing services.
 * No supplier order endpoint is called.
 */
// Approved supplier price monitor: filtered supplier requests only, GitHub catalog writes only.
// It never scans Firestore and never calls the supplier purchase endpoint.
const { planApprovedCatalogAvailabilityUpdate } = require("./catalog-availability-monitor");
const requestedAlayhamPriceMonitorInterval = Number(process.env.ALAYHAMCELL_PRICE_MONITOR_INTERVAL_MS || 60000);
const ALAYHAM_PRICE_MONITOR_INTERVAL_MS = Number.isFinite(requestedAlayhamPriceMonitorInterval) && requestedAlayhamPriceMonitorInterval > 0
  ? Math.max(30000, Math.min(5 * 60 * 1000, requestedAlayhamPriceMonitorInterval)) : 60000;
let approvedPriceMonitorTimer = null;
let approvedPriceMonitorInitialTimer = null;
let approvedPriceMonitorRunning = false;
let approvedAvailabilityMonitorTimer = null;
let approvedAvailabilityMonitorInitialTimer = null;
let approvedAvailabilityMonitorRunning = false;

function extractAlayhamProductRows(response) {
  return Array.isArray(response) ? response
    : Array.isArray(response?.products) ? response.products
    : Array.isArray(response?.data) ? response.data
    : Array.isArray(response?.items) ? response.items
    : Array.isArray(response?.data?.products) ? response.data.products
    : null;
}

async function fetchApprovedSupplierProducts(ids) {
  const result = [];
  for (let offset = 0; offset < ids.length; offset += 80) {
    const chunk = ids.slice(offset, offset + 80);
    const query = encodeURIComponent(chunk.join(","));
    const response = await alayhamGet("/client/api/products?products_id=" + query);
    const rows = extractAlayhamProductRows(response);
    if (!rows) throw new Error("AlayhamCell returned an unrecognized filtered-products response.");
    result.push(...rows);
  }
  return result;
}

function cacheApprovedCatalogPayload(payload) {
  const snapshot = applyApprovedCatalogPriceReadiness(buildApprovedCatalogSnapshot(payload));
  approvedCatalogCache.generation++;
  approvedCatalogCache.snapshot = snapshot;
  approvedCatalogCache.expiresAt = Date.now() + APPROVED_CATALOG_CACHE_MS;
  approvedCatalogCache.pending = null;
}

function escapeTelegramHtml(value) {
  return String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

async function notifyApprovedPriceChanges(plan, finalPayload) {
  const lines = [];
  if (plan.changes.length) {
    lines.push("<b>تحديث أسعار خدمات AlayhamCell</b>");
    lines.push("تم رصد تغييرات في أسعار المورد:");
    for (const item of plan.changes.slice(0, 25)) {
      lines.push(
        "• <b>" + escapeTelegramHtml(item.name) + "</b>",
        "معرّف الخدمة لدى المورد: <code>" + escapeTelegramHtml(item.id) + "</code>",
        "السعر السابق: " + item.oldSupplierPrice + " TRY",
        "السعر الحالي: " + item.newSupplierPrice + " TRY"
      );
    }
    if (plan.changes.length > 25) lines.push("ويوجد " + (plan.changes.length - 25) + " تغييرات إضافية.");
  }
  if (plan.recovered.length) {
    lines.push("<b>تمت إعادة إتاحة خدمات بعد التحقق من السعر:</b>");
    for (const item of plan.recovered.slice(0, 25)) lines.push("• " + escapeTelegramHtml(item.name) + " — معرّف المورد: <code>" + escapeTelegramHtml(item.id) + "</code>");
  }
  const pendingIds = new Set(finalPayload.products.filter(item => item.pricePending === true).map(item => String(item.providerProductId || item.id)));
  const pendingAlerts = plan.newlyPending.filter(item => pendingIds.has(String(item.id)));
  if (pendingAlerts.length) {
    lines.push("<b>تنبيه: خدمات معلّقة مؤقتاً</b>");
    for (const item of pendingAlerts.slice(0, 25)) {
      const reason = item.reason === "supplier_unavailable" ? "المزود يعرضها غير متاحة"
        : item.reason === "invalid_supplier_price" ? "السعر الوارد غير صالح"
        : item.reason === "missing_from_supplier_feed" ? "لم تظهر في رد المزود؛ أوقفناها احتياطياً"
        : "بانتظار التحقق من السعر";
      lines.push("• " + escapeTelegramHtml(item.name) + " — معرّف المورد: <code>" + escapeTelegramHtml(item.id) + "</code> — " + reason);
    }
  }
  if (!lines.length) return;
  try {
    await sendAdminMessage(lines.join("\n"));
  } catch (err) {
    console.warn("Telegram supplier price notification failed:", err.code || err.message || "Error");
  }
}


let alayhamCatalogDiscoveryTimer = null;
let alayhamCatalogDiscoveryInitialTimer = null;
let alayhamCatalogDiscoveryRunning = false;
let alayhamFullProductCatalogCache = { products: null, fetchedAt: 0 };

function normalizeAlayhamDraftProduct(item) {
  const id = supplierProductId(item);
  const supplierPrice = item?.price ?? item?.supplierPrice ?? item?.supplier_price;
  const name = String(item?.name ?? item?.title ?? item?.product_name ?? "").trim();
  if (!id || !name || supplierPrice === undefined || supplierPrice === null || String(supplierPrice).trim() === "") return null;
  const rawImage = String(item?.imageUrl ?? item?.image_url ?? item?.image ?? item?.photo_url ?? "");
  const baseRaw = item?.base_price ?? item?.basePrice;
  const basePrice = baseRaw === undefined || baseRaw === null || baseRaw === "" ? null : Number(baseRaw);
  return {
    id,
    providerProductId: id,
    name: name.slice(0, 180),
    nameAr: String(item?.nameAr ?? item?.name_ar ?? "").slice(0, 180),
    category: String(item?.category_name ?? item?.categor_name ?? item?.category ?? item?.categoryName ?? "بدون قسم").slice(0, 120) || "بدون قسم",
    imageUrl: /^https:\/\//i.test(rawImage) ? rawImage.slice(0, 2048) : "",
    supplierPrice,
    ...(Number.isFinite(basePrice) && basePrice >= 0 && basePrice <= 100000000 ? { basePrice } : {}),
    currency: "TRY",
    available: normalizeSupplierAvailability(item) === true,
    productType: String(item?.product_type ?? item?.productType ?? "").slice(0, 40),
    parentId: String(item?.parent_id ?? item?.parentId ?? "").slice(0, 120),
    params: item?.params ?? null,
    qtyValues: item?.qty_values ?? item?.qtyValues ?? null
  };
}

async function discoverAndQueueNewAlayhamProducts() {
  if (alayhamCatalogDiscoveryRunning || !process.env.ALAYHAMCELL_API_TOKEN) return;
  alayhamCatalogDiscoveryRunning = true;
  try {
    const approved = await readCatalogFile("approved");
    const selectedCategories = Array.isArray(approved.payload.selectedCategories)
      ? approved.payload.selectedCategories.map(value => String(value).trim()).filter(Boolean) : [];
    // No category allowlist means no automatic catalog scan or publication.
    if (!selectedCategories.length) return;

    const supplierResponse = await alayhamGet("/client/api/products");
    const allSupplierProducts = extractAlayhamProductRows(supplierResponse);
    if (!allSupplierProducts || allSupplierProducts.length > 10000) {
      throw new Error("Supplier catalog response was invalid or exceeded the safety limit.");
    }
    // Share the full read-only snapshot with the price monitor; only IDs in
    // selected categories are evaluated or changed by that monitor.
    alayhamFullProductCatalogCache = { products: allSupplierProducts, fetchedAt: Date.now() };
    const supplierProducts = filterProductsToCategories(allSupplierProducts, selectedCategories);

    const excludedIds = new Set(approved.payload.excludedProductIds || []);
    const candidates = findNewSupplierProducts(approved.payload.products, supplierProducts)
      .filter(item => !excludedIds.has(supplierProductId(item)));
    const additions = [];
    if (candidates.length) {
      const { calculateCatalogPrice } = await pricingCorePromise;
      for (const source of candidates) {
        const product = normalizeAlayhamDraftProduct(source);
        if (!product || product.available !== true ||
            !["package", "amount", "specificpackage"].includes(String(product.productType).toLowerCase())) continue;
        let customerPrice;
        try {
          customerPrice = calculateCatalogPrice(product.supplierPrice, 0);
        } catch (_) {
          continue;
        }
        const approvedProduct = {
          ...product,
          customerPrice,
          profitPercent: 0,
          available: true,
          pricePending: false
        };
        const candidatePayload = {
          ...approved.payload,
          schemaVersion: 1,
          provider: "alayhamcell",
          pricing: approved.payload.pricing || { mode: "per_product" },
          selectedCategories,
          updatedAt: new Date().toISOString(),
          products: [approvedProduct]
        };
        if (validateCatalogPayload("approved", candidatePayload)) additions.push(approvedProduct);
      }
    }

    // Compare only inside the selected categories. If a newly discovered
    // equivalent service is cheaper, replace the old source ID with the winner;
    // otherwise keep the already-approved cheaper row.
    const selectedSet = new Set(selectedCategories);
    const outsideSelected = approved.payload.products.filter(item => !selectedSet.has(String(item.category || "").trim()));
    const currentSelected = approved.payload.products.filter(item => selectedSet.has(String(item.category || "").trim()));
    const winners = selectCheapestDuplicateProducts([...currentSelected, ...additions]);
    const nextProducts = [...outsideSelected, ...winners];
    const nextIds = new Set(nextProducts.map(item => String(item.providerProductId || item.id)));
    const oldIds = new Set(approved.payload.products.map(item => String(item.providerProductId || item.id)));
    const publishedCount = [...nextIds].filter(id => !oldIds.has(id)).length;
    const replacedCount = [...oldIds].filter(id => !nextIds.has(id)).length;
    if (!publishedCount && !replacedCount && nextProducts.length === approved.payload.products.length) return;

    const payload = {
      ...approved.payload,
      schemaVersion: 1,
      provider: "alayhamcell",
      pricing: approved.payload.pricing || { mode: "per_product" },
      selectedCategories,
      updatedAt: new Date().toISOString(),
      products: nextProducts
    };
    if (!validateCatalogPayload("approved", payload)) {
      throw new Error("Selected-category supplier products did not pass approved-catalog validation; no products were published.");
    }

    await writeCatalogFile("approved", payload, approved.sha);
    cacheApprovedCatalogPayload(payload);
    console.info("ALAYHAM_SELECTED_CATEGORY_CATALOG_AUTO_PUBLISHED", JSON.stringify({
      selectedCategoryCount: selectedCategories.length,
      selectedSupplierRows: supplierProducts.length,
      discovered: candidates.length,
      publishedOrReplaced: publishedCount + replacedCount,
      published: publishedCount,
      replacedByCheaperDuplicate: replacedCount,
      customerPricing: "per-user-user-management-markup",
      firestoreAccess: false,
      purchaseApiChanged: false
    }));
  } catch (err) {
    console.warn("AlayhamCell automatic catalog publication failed:", err.statusCode || err.code || err.name || "Error");
  } finally {
    alayhamCatalogDiscoveryRunning = false;
  }
}

async function monitorApprovedAlayhamPrices() {
  if (approvedPriceMonitorRunning || !process.env.ALAYHAMCELL_API_TOKEN) return;
  approvedPriceMonitorRunning = true;
  let pendingWasPersisted = false;
  let plan = null;
  try {
    const stored = await readCatalogFile("approved");
    const selectedCategories = new Set((Array.isArray(stored.payload.selectedCategories) ? stored.payload.selectedCategories : []).map(value => String(value).trim()));
    const ids = stored.payload.products
      .filter(item => selectedCategories.has(String(item.category || "").trim()))
      .map(item => String(item.providerProductId || item.id || "").trim()).filter(Boolean);
    if (!ids.length) return;
    const cachedFullCatalog = alayhamFullProductCatalogCache.products &&
      Date.now() - alayhamFullProductCatalogCache.fetchedAt <= 5 * 60 * 1000
      ? alayhamFullProductCatalogCache.products : null;
    const allLiveProducts = cachedFullCatalog || await fetchApprovedSupplierProducts(ids);
    const selectedLiveProducts = cachedFullCatalog
      ? filterProductsToCategories(allLiveProducts, Array.from(selectedCategories))
      : allLiveProducts;
    const returnedIds = new Set(selectedLiveProducts.map(supplierProductId).filter(Boolean));
    const matchedCount = ids.filter(id => returnedIds.has(id)).length;
    if (matchedCount < Math.ceil(ids.length * 0.8)) {
      throw new Error("AlayhamCell filtered product feed was unexpectedly incomplete; no catalog changes were applied.");
    }

    // Evaluate only services in the selected categories. Keep every product
    // outside that scope byte-for-byte unchanged in both pending and final writes.
    const selectedApproved = stored.payload.products.filter(item => selectedCategories.has(String(item.category || "").trim()));
    const outsideSelected = stored.payload.products.filter(item => !selectedCategories.has(String(item.category || "").trim()));
    const scopedPayload = { ...stored.payload, products: selectedApproved };
    const { calculateCatalogPrice } = await pricingCorePromise;
    plan = planApprovedCatalogPriceUpdate(scopedPayload, selectedLiveProducts, calculateCatalogPrice);
    if (!plan.pendingChanged && !plan.finalChanged) return;
    const mergeScoped = scoped => ({
      ...stored.payload,
      updatedAt: scoped.updatedAt || new Date().toISOString(),
      products: [...outsideSelected, ...scoped.products]
    });
    const pendingFullPayload = mergeScoped(plan.pendingPayload);
    const finalFullPayload = mergeScoped(plan.finalPayload);

    if (plan.pendingChanged) {
      for (const item of plan.newlyPending) approvedCatalogPricePendingIds.add(String(item.id));
      await writeCatalogFile("approved", pendingFullPayload, stored.sha);
      pendingWasPersisted = true;
      cacheApprovedCatalogPayload(pendingFullPayload);
    }

    let expectedSha = stored.sha;
    if (pendingWasPersisted) {
      const pendingStored = await readCatalogFile("approved");
      expectedSha = pendingStored.sha;
    }

    if (plan.finalChanged) {
      await writeCatalogFile("approved", finalFullPayload, expectedSha);
      for (const item of finalFullPayload.products) {
        if (item.pricePending !== true) approvedCatalogPricePendingIds.delete(String(item.providerProductId || item.id));
      }
      cacheApprovedCatalogPayload(finalFullPayload);
    } else if (pendingWasPersisted) {
      cacheApprovedCatalogPayload(pendingFullPayload);
    }

    await notifyApprovedPriceChanges(plan, plan.finalChanged ? finalFullPayload : pendingFullPayload);
    console.log("ALAYHAM_APPROVED_PRICE_MONITOR", JSON.stringify({
      checked: ids.length,
      supplierRows: selectedLiveProducts.length,
      changed: plan.changes.length,
      recovered: plan.recovered.length,
      newlyPending: plan.newlyPending.length,
      remainingPending: (plan.finalChanged ? finalFullPayload : pendingFullPayload).products.filter(item => item.pricePending === true).length,
      firestoreAccess: false
    }));
  } catch (err) {
    console.warn("AlayhamCell approved price monitor failed:", err.statusCode || err.code || err.name || "Error");
    if (plan && plan.newlyPending.length) {
      const stillPending = plan.pendingPayload.products.filter(item => item.pricePending === true);
      if (stillPending.length) {
        try {
          await sendAdminMessage(
            "<b>تنبيه مهم: تم تعليق " + plan.newlyPending.length +
            " خدمة بانتظار اكتمال تحديث السعر.</b> تعذّر إكمال حفظ الأسعار الجديدة الآن؛ ستعيد المراقبة المحاولة تلقائياً."
          );
        } catch (notifyError) {
          console.warn("Telegram pending-price warning failed:", notifyError.code || notifyError.message || "Error");
        }
      }
    }
  } finally {
    approvedPriceMonitorRunning = false;
  }
}

async function monitorApprovedAlayhamAvailability() {
  if (approvedAvailabilityMonitorRunning || !process.env.ALAYHAMCELL_API_TOKEN) return;
  approvedAvailabilityMonitorRunning = true;
  try {
    const stored = await readCatalogFile("approved");
    const ids = stored.payload.products
      .map(item => String(item.providerProductId || item.id || "").trim())
      .filter(Boolean);
    if (!ids.length) return;

    // Only explicit supplier availability values are actionable. Missing rows,
    // unknown values, duplicate IDs and partial responses never disable a service.
    const cachedFullCatalog = alayhamFullProductCatalogCache.products &&
      Date.now() - alayhamFullProductCatalogCache.fetchedAt <= 5 * 60 * 1000
      ? alayhamFullProductCatalogCache.products : null;
    const liveProducts = cachedFullCatalog || extractAlayhamProductRows(await alayhamGet("/client/api/products"));
    if (!Array.isArray(liveProducts) || liveProducts.length > 10000) {
      throw new Error("AlayhamCell full product feed was invalid or exceeded the safety limit.");
    }
    if (!cachedFullCatalog) alayhamFullProductCatalogCache = { products: liveProducts, fetchedAt: Date.now() };
    const plan = planApprovedCatalogAvailabilityUpdate(stored.payload, liveProducts);
    if (!plan.changed) {
      console.log("ALAYHAM_APPROVED_AVAILABILITY_MONITOR", JSON.stringify({
        checked: ids.length, supplierRows: liveProducts.length, changed: 0
      }));
      return;
    }
    await writeCatalogFile("approved", plan.payload, stored.sha);
    cacheApprovedCatalogPayload(plan.payload);

    const lines = [];
    if (plan.unavailable.length) {
      lines.push("<b>خدمات توقفت لدى المورد</b>");
      for (const item of plan.unavailable.slice(0, 25)) {
        lines.push("• " + escapeTelegramHtml(item.name) + " — معرّف المورد: <code>" + escapeTelegramHtml(item.id) + "</code>");
      }
      if (plan.unavailable.length > 25) lines.push("ويوجد " + (plan.unavailable.length - 25) + " خدمات إضافية.");
    }
    if (plan.recovered.length) {
      lines.push("<b>خدمات عادت متاحة لدى المورد</b>");
      for (const item of plan.recovered.slice(0, 25)) {
        lines.push("• " + escapeTelegramHtml(item.name) + " — معرّف المورد: <code>" + escapeTelegramHtml(item.id) + "</code>");
      }
      if (plan.recovered.length > 25) lines.push("ويوجد " + (plan.recovered.length - 25) + " خدمات إضافية.");
    }
    if (lines.length) {
      try { await sendAdminMessage(lines.join("\n")); }
      catch (notifyError) { console.warn("Telegram availability notification failed:", notifyError.code || notifyError.name || "Error"); }
    }
    console.log("ALAYHAM_APPROVED_AVAILABILITY_MONITOR", JSON.stringify({
      checked: ids.length, supplierRows: liveProducts.length,
      unavailable: plan.unavailable.length, recovered: plan.recovered.length
    }));
  } catch (err) {
    console.warn("AlayhamCell approved availability monitor failed:", err.statusCode || err.code || err.name || "Error");
  } finally {
    approvedAvailabilityMonitorRunning = false;
  }
}

function startApprovedAlayhamPriceMonitor() {
  if (!process.env.ALAYHAMCELL_API_TOKEN) {
    console.log("Approved AlayhamCell price monitor is disabled: supplier token is missing.");
    return;
  }
  const publicUrl = String(process.env.RENDER_EXTERNAL_URL || "").replace(/\/$/, "");
  if (publicUrl !== "https://ibnalarabstore-telegram.onrender.com") {
    console.log("Approved AlayhamCell price monitor skipped on non-production Render instance.");
    return;
  }
  if (approvedPriceMonitorTimer) return;
  console.log("Approved AlayhamCell per-service price monitor enabled; interval=" + ALAYHAM_PRICE_MONITOR_INTERVAL_MS + "ms; filtered IDs only; Firestore access disabled.");
  approvedPriceMonitorInitialTimer = setTimeout(() => {
    monitorApprovedAlayhamPrices().catch(err => console.warn("Initial approved price monitor failed:", err.code || err.name));
  }, 20000);
  approvedPriceMonitorTimer = setInterval(() => {
    monitorApprovedAlayhamPrices().catch(err => console.warn("Scheduled approved price monitor failed:", err.code || err.name));
  }, ALAYHAM_PRICE_MONITOR_INTERVAL_MS);
  // Newly listed, available supplier products are auto-published to the approved catalog.
  // Customer-visible sale prices still come exclusively from per-user markup settings.
  alayhamCatalogDiscoveryInitialTimer = setTimeout(() => {
    discoverAndQueueNewAlayhamProducts().catch(err => console.warn("Initial new-product discovery failed:", err.code || err.name));
  }, 30000);
  alayhamCatalogDiscoveryTimer = setInterval(() => {
    discoverAndQueueNewAlayhamProducts().catch(err => console.warn("Scheduled new-product discovery failed:", err.code || err.name));
  }, 5 * 60 * 1000);
  if (typeof approvedPriceMonitorInitialTimer.unref === "function") approvedPriceMonitorInitialTimer.unref();
  if (typeof approvedPriceMonitorTimer.unref === "function") approvedPriceMonitorTimer.unref();
  approvedAvailabilityMonitorInitialTimer = setTimeout(() => {
    monitorApprovedAlayhamAvailability().catch(err => console.warn("Initial approved availability monitor failed:", err.code || err.name));
  }, 25000);
  approvedAvailabilityMonitorTimer = setInterval(() => {
    monitorApprovedAlayhamAvailability().catch(err => console.warn("Scheduled approved availability monitor failed:", err.code || err.name));
  }, ALAYHAM_PRICE_MONITOR_INTERVAL_MS);
  if (typeof approvedAvailabilityMonitorInitialTimer.unref === "function") approvedAvailabilityMonitorInitialTimer.unref();
  if (typeof approvedAvailabilityMonitorTimer.unref === "function") approvedAvailabilityMonitorTimer.unref();
  if (typeof alayhamCatalogDiscoveryInitialTimer.unref === "function") alayhamCatalogDiscoveryInitialTimer.unref();
  if (typeof alayhamCatalogDiscoveryTimer.unref === "function") alayhamCatalogDiscoveryTimer.unref();
}

// The legacy Firestore catalog sync has been removed. Approved JSON price monitoring is separate.
// Final Express error boundary for synchronous/forwarded route failures.
app.use((err, req, res, next) => {
  console.error("EXPRESS_UNHANDLED_ERROR", JSON.stringify({
    method: req.method,
    route: String(req.route?.path ? req.baseUrl + req.route.path : req.baseUrl + "/:unmatched").slice(0, 180),
    name: redactDiagnosticText(err?.name || "Error", 80),
    message: redactDiagnosticText(err?.message || "Unhandled server error", 1000),
    stack: redactDiagnosticText(err?.stack, 2500)
  }));
  if (res.headersSent) return next(err);
  return res.status(500).json({ ok: false, error: "حدث خطأ داخلي. تم تسجيل رقم التشخيص على الخادم." });
});

// Node's default fatal handling remains intact; this monitor only observes uncaught exceptions.
process.on("uncaughtExceptionMonitor", (err, origin) => {
  console.error("PROCESS_UNCAUGHT_EXCEPTION", JSON.stringify({
    origin: redactDiagnosticText(origin, 80),
    name: redactDiagnosticText(err?.name || "Error", 80),
    message: redactDiagnosticText(err?.message || "Uncaught exception", 1000),
    stack: redactDiagnosticText(err?.stack, 2500)
  }));
});

const port = Number(process.env.PORT || 10000);
const createYaahlanPhoneOrder = createYaahlanPhoneOrderHandler({
  db, admin, pricingCorePromise, decimalMathPromise, planWalletReservation,
  convertWalletCurrencyAmount, sendEventNotification, escapeHtml
});
registerYaahlanPhoneAgentRoutes(app, {
  db, admin, planOrderSettlement, istanbulDayKey, requireStoreCustomer, requireStoreAdmin, sendEventNotification,
  sendGameMonitorReportDocument,
  enqueueYaahlanPushInTransaction: yaahlanPushOutbox.enqueueInTransaction
});

const server = app.listen(port, "0.0.0.0", () => console.log("Health server listening on " + port));
startAlayhamOrderReconciliation();
startApprovedAlayhamPriceMonitor();

async function verifyFirebaseAuthReadAccess() {
  try {
    const result = await admin.auth().listUsers(1);
    console.log("FIREBASE_AUTH_READ_CHECK_OK: listUsers succeeded; returned=" + result.users.length + "; pageToken=" + Boolean(result.pageToken));
    return true;
  } catch (err) {
    console.error("FIREBASE_AUTH_READ_CHECK_FAILED: " + (err.code || err.name || "Error") + ": " + err.message);
    return false;
  }
}

async function start() {
  if (!bot) {
    console.warn("TELEGRAM_BOT_TOKEN is not configured; health endpoint is active but Telegram is disabled.");
    return;
  }
  const configuredUrl = process.env.RENDER_EXTERNAL_URL || "";
  const publicUrl = configuredUrl.endsWith("/") ? configuredUrl.slice(0, -1) : configuredUrl;
  const webhookSecret = crypto.createHash("sha256").update(token).digest("hex");
  const webhookPath = "/telegram-webhook/" + webhookSecret;
  const webhookUrl = publicUrl + webhookPath;
  const productionPublicUrl = "https://ibnalarabstore-telegram.onrender.com";

  // Render pull-request preview services inherit the production Telegram token.
  // They must never claim the bot webhook. Restore/retain the production URL and
  // leave the preview HTTP server available for authenticated API testing only.
  if (publicUrl !== productionPublicUrl) {
    const productionWebhookUrl = productionPublicUrl + webhookPath;
    while (true) {
      try {
        const currentWebhook = await bot.telegram.getWebhookInfo();
        if (currentWebhook.url !== productionWebhookUrl) {
          await bot.telegram.setWebhook(productionWebhookUrl, {
            secret_token: webhookSecret,
            allowed_updates: ["message", "callback_query"]
          });
        }
        const verifiedWebhook = await bot.telegram.getWebhookInfo();
        if (verifiedWebhook.url !== productionWebhookUrl) {
          throw new Error("Production Telegram webhook URL verification failed.");
        }
        console.warn("Non-production Render instance detected; Telegram webhook remains on the production service.");
        break;
      } catch (err) {
        console.error("Non-production instance could not verify the production Telegram webhook; retrying:", err.code || err.message);
        await new Promise(resolve => setTimeout(resolve, 30000));
      }
    }
    return;
  }

  // Telegram's API can be temporarily unreachable from the hosting network.
  // Keep the health server alive and retry instead of crashing the whole service.
  while (true) {
    try {
      await bot.telegram.setWebhook(webhookUrl, {
        secret_token: webhookSecret,
        allowed_updates: ["message", "callback_query"]
      });
      const webhookInfo = await bot.telegram.getWebhookInfo();
      if (webhookInfo.url !== webhookUrl) {
        throw new Error("Telegram webhook URL verification failed.");
      }
      console.log("Telegram webhook registered and verified: " + publicUrl + webhookPath);
      break;
    } catch (err) {
      console.error(
        "Telegram webhook registration failed; retrying in 30 seconds:",
        err.code || err.message || "Unknown Telegram API error"
      );
      await new Promise(resolve => setTimeout(resolve, 30000));
    }
  }
  console.log("Telegram bot started in webhook mode (long polling disabled).");
  // Start the Meta-backed scheduler only on the production webhook owner; it remains disabled by default.
  startFacebookAutoPublisher();
  startFacebookImagePublisher({ bot, chatId });
  if (!db) {
    console.warn("FIREBASE_SERVICE_ACCOUNT is missing or invalid; Firestore notifications are disabled.");
    return;
  }
  if (process.env.YAAHLAN_PUSH_OUTBOX_ENABLED === "true") {
    yaahlanPushOutbox.start({ intervalMs: 60_000 });
    console.log("Yaahlan durable push outbox worker enabled (bounded batch, 60-second interval).");
  } else {
    console.log("Yaahlan durable push outbox worker remains disabled; set YAAHLAN_PUSH_OUTBOX_ENABLED=true after verification.");
  }
  if (FIRESTORE_BACKGROUND_POLLING_PAUSED) {
    console.warn("Firestore background notification polling is paused to protect project quota; Telegram webhook remains active.");
    return;
  }
  await verifyFirebaseAuthReadAccess();
  if (!chatId) {
    console.warn("TELEGRAM_CHAT_ID is missing; configure the administrator chat ID.");
    return;
  }
  console.log("Notification watcher starting. Collections: depositRequests, orders. Poll interval: " + pollIntervalMs + "ms.");

  // Firestore quota exhaustion must not take down the Telegram webhook or health server.
  // Cursor initialization and polling are retried on the normal, rate-limited interval.
  try {
    await Promise.all(collections.map(item => initializeCursor(item.name)));
    notificationCursorsReady = true;
    await pollNewRequests();
  } catch (err) {
    console.error("Notification watcher initial setup failed; service remains online and will retry:", err.code || err.message);
  }
  pollTimer = setInterval(async () => {
    if (polling) return;
    try {
      // Re-check/create cursor documents on every scheduled retry. If quota
      // exhaustion blocked startup initialization, the watcher can recover
      // automatically once Firestore permits reads and writes again.
      if (!notificationCursorsReady) {
        await Promise.all(collections.map(item => initializeCursor(item.name)));
        notificationCursorsReady = true;
      }
      await pollNewRequests();
    } catch (err) {
      console.error("Notification watcher retry failed; will retry later:", err.code || err.message);
    }
  }, pollIntervalMs);
}

start().catch(err => {
  console.error("Startup failed:", err.stack || err);
  process.exit(1);
});

async function shutdown(signal) {
  console.log("Received " + signal + ", shutting down.");
  if (pollTimer) clearInterval(pollTimer);
  if (alayhamOrderCheckTimer) clearInterval(alayhamOrderCheckTimer);
  if (approvedPriceMonitorTimer) clearInterval(approvedPriceMonitorTimer);
  if (approvedPriceMonitorInitialTimer) clearTimeout(approvedPriceMonitorInitialTimer);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 8000).unref();
}
process.once("SIGINT", () => shutdown("SIGINT"));
process.once("SIGTERM", () => shutdown("SIGTERM"));
