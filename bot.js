const { Telegraf } = require("telegraf");
const express = require("express");
const crypto = require("crypto");
const { validateCatalogPayload, catalogValidationIssues } = require("./catalog-validation");
const { buildApprovedCatalogSnapshot } = require("./approved-catalog");
const { findNewSupplierProducts, findSupplierPriceChanges } = require("./catalog-discovery");
const { planApprovedCatalogPriceUpdate, supplierProductId } = require("./catalog-price-monitor");
const { checkPrivateCatalogRead } = require("./github-catalog-read-check.cjs");
const { extractAlayhamBalance } = require("./alayham-balance.cjs");
const pricingCorePromise = import("./shared/pricing-core.mjs");
const { planWalletReservation, planSupplierStatusTransition, normalizeSupplierResponseStatus, extractSupplierOrderId, extractSupplierResponseDetails, extractSupplierReplay, classifySupplierRejectionMessage, shouldDispatchSupplierOrder, resolveSupplierPlayerId, isSupplierPlayerIdParam, buildSupplierStatusLookup, buildAlayhamOrderPath, classifyAlayhamApiErrorCode, istanbulDayKey } = require("./order-lifecycle.cjs");
const zlib = require("zlib");
const { Input } = require("telegraf");
const admin = require("firebase-admin");
const { DEFAULT_WALLET_DEPOSIT_RATES, normalizeWalletDepositRates, reviewWalletDeposit } = require("./wallet-deposit.cjs");
const { getFacebookConfig, checkFacebookPage, getLatestFacebookPagePost, getFacebookPostCooldownMs, extractFacebookPostMessage, publishFacebookPagePost } = require("./facebook-page.cjs");
const { exchangeFacebookPageToken } = require("./facebook-token-exchange.cjs");
const { SCHEDULE_INTERVAL_MINUTES, getCurrentScheduleSlot, getNextScheduleSlot, generateUniqueFacebookPost } = require("./facebook-auto-publisher.cjs");

const token = process.env.TELEGRAM_BOT_TOKEN;
const chatId = process.env.TELEGRAM_CHAT_ID;
const serviceAccountText = process.env.FIREBASE_SERVICE_ACCOUNT;
const TARGET_FIREBASE_PROJECT_ID = "ibnalarabstore-d92cf";
const CATALOG_OPERATIONS_PAUSED = true;
// Explicit, disabled-by-default mode: serve and purchase only from the approved private GitHub catalog.
const APPROVED_CATALOG_MODE_ENABLED = process.env.APPROVED_CATALOG_MODE_ENABLED === "true";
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
const bot = token ? new Telegraf(token) : null;
const app = express();
app.use(express.json({ limit: "1mb" }));

// Send browser push notifications from the existing Render service. This uses
// the already-configured Firebase Admin service account; no Firestore listener
// or collection-wide token scan is required.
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
          body: String(payload.body || "لديك إشعار جديد").slice(0, 500),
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
    line: Number.isSafeInteger(body.line) ? body.line : null,
    column: Number.isSafeInteger(body.column) ? body.column : null,
    occurredAt: redactDiagnosticText(body.occurredAt, 48),
    receivedAt: new Date().toISOString()
  }));
  return res.status(202).json({ ok: true });
});

app.get("/", (_req, res) => res.status(200).send("Ibn Al Arab Store Telegram notifier is running."));
app.get("/health", (_req, res) => res.status(200).json({ ok: true, service: "ibnalarabstore-telegram", firebase: Boolean(db), catalogOperationsPaused: CATALOG_OPERATIONS_PAUSED, firestoreBackgroundPollingPaused: FIRESTORE_BACKGROUND_POLLING_PAUSED, alayhamOrderReconciliationEnabled: process.env.ALAYHAM_ORDER_RECONCILIATION_ENABLED === "true", telegram: Boolean(bot && chatId), alayhamcell: Boolean(process.env.ALAYHAMCELL_API_TOKEN) }));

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
    return res.status(400).json({ ok: false, error: "Invalid supplier order ID." });
  }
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
const storeAdminReadLimits = new Map();

// Public catalog is published as versioned Firestore chunks. Customers read the
// small manifest plus bounded chunks, never the 6k+ source service documents.
// The last good in-process snapshot is retained if Firestore temporarily exhausts quota.
const publicServicesCache = { expiresAt: 0, data: null, pending: null };
const PUBLIC_SERVICES_CACHE_MS = 60 * 60 * 1000;
const approvedCatalogCache = { expiresAt: 0, snapshot: null, pending: null, generation: 0 };
const approvedCatalogPricePendingIds = new Set();
const APPROVED_CATALOG_CACHE_MS = 60 * 1000;
const PUBLIC_CATALOG_CHUNK_SIZE = 200;
const PUBLIC_SERVICE_FIELDS = [
  // Keep only the provider flags and customer input schema required by the
  // checkout UI. Supplier product IDs, supplier cost, private credentials,
  // supplier status details and internal diagnostics remain server-side.
  "name", "category", "storeCategory", "description", "imageUrl", "catalogVisible",
  "packageQuantity", "price", "currency", "enabled", "allowCustomAmount",
  "minimumOrderAmount", "serviceFee", "estimatedTime", "refundPolicy",
  "provider", "supplierParams", "supplierQtyValues",
  "supplierAvailable", "supplierUnavailable", "supplierOrderable"
];
function toPublicService(id, source) {
  const safe = { id };
  for (const field of PUBLIC_SERVICE_FIELDS) if (source[field] !== undefined) safe[field] = source[field];
  return safe;
}
async function publishPublicServicesCatalog(serviceEntries) {
  const services = serviceEntries.map(([id, source]) => toPublicService(id, source));
  const version = Date.now().toString(36) + "-" + crypto.randomBytes(4).toString("hex");
  const chunks = [];
  for (let i = 0; i < services.length; i += PUBLIC_CATALOG_CHUNK_SIZE) {
    chunks.push(services.slice(i, i + PUBLIC_CATALOG_CHUNK_SIZE));
  }
  const chunkCollection = db.collection("publicStoreCatalogChunks");
  for (let i = 0; i < chunks.length; i += 150) {
    const batch = db.batch();
    for (let j = i; j < Math.min(i + 150, chunks.length); j++) {
      batch.set(chunkCollection.doc(version + "-" + String(j).padStart(4, "0")), {
        version, index: j, services: chunks[j]
      });
    }
    await batch.commit();
  }
  const metaRef = db.collection("system").doc("publicStoreCatalog");
  const previous = await metaRef.get();
  await metaRef.set({
    version, chunkCount: chunks.length, serviceCount: services.length,
    publishedAt: admin.firestore.FieldValue.serverTimestamp()
  });
  publicServicesCache.data = services;
  publicServicesCache.expiresAt = Date.now() + PUBLIC_SERVICES_CACHE_MS;
  if (previous.exists && previous.get("version") && previous.get("version") !== version) {
    const old = await chunkCollection.where("version", "==", previous.get("version")).get().catch(() => null);
    if (old && !old.empty) {
      for (let i = 0; i < old.docs.length; i += 400) {
        const batch = db.batch();
        old.docs.slice(i, i + 400).forEach(doc => batch.delete(doc.ref));
        await batch.commit().catch(err => console.warn("Old public catalog cache cleanup deferred:", err.code || err.message));
      }
    }
  }
  return services.length;
}
async function readPublishedPublicServicesCatalog() {
  const meta = await db.collection("system").doc("publicStoreCatalog").get();
  if (!meta.exists || !meta.get("version") || !Number(meta.get("chunkCount"))) return null;
  const version = String(meta.get("version"));
  const count = Number(meta.get("chunkCount"));
  const refs = Array.from({ length: count }, (_, i) =>
    db.collection("publicStoreCatalogChunks").doc(version + "-" + String(i).padStart(4, "0")));
  const snaps = await db.getAll(...refs);
  if (snaps.some(snap => !snap.exists || snap.get("version") !== version || !Array.isArray(snap.get("services")))) {
    throw new Error("Published public catalog cache is incomplete.");
  }
  return snaps.flatMap(snap => snap.get("services"));
}
function applyApprovedCatalogPriceReadiness(snapshot) {
  for (const entry of snapshot.services) {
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
  if (!approvedCatalogCache.pending) {
    const generation = approvedCatalogCache.generation;
    approvedCatalogCache.pending = (async () => {
      const stored = await readCatalogFile("approved");
      const snapshot = applyApprovedCatalogPriceReadiness(buildApprovedCatalogSnapshot(stored.payload));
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
    return await pending;
  } catch (err) {
    if (allowStale && approvedCatalogCache.snapshot && approvedCatalogCache.snapshot.services.length) return applyApprovedCatalogPriceReadiness(approvedCatalogCache.snapshot);
    throw err;
  } finally {
    if (approvedCatalogCache.pending === pending) approvedCatalogCache.pending = null;
  }
}

app.get("/api/store/services", async (_req, res) => {
  res.setHeader("Access-Control-Allow-Origin", STORE_ORIGIN);
  res.setHeader("Vary", "Origin");
  res.setHeader("Cache-Control", APPROVED_CATALOG_MODE_ENABLED ? "public, max-age=60, stale-while-revalidate=300" : CATALOG_OPERATIONS_PAUSED ? "no-store" : "public, max-age=300, stale-while-revalidate=3600");
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  if (APPROVED_CATALOG_MODE_ENABLED) {
    // This path is GitHub-backed and read-only: it never queries or writes Firestore services.
    try {
      const snapshot = await getApprovedCatalogSnapshot({ allowStale: true });
      if (!snapshot.services.length) return res.status(503).json({ ok: false, paused: true, error: "لا توجد منتجات معتمدة ومفعّلة للنشر حالياً." });
      return res.status(200).json({
        ok: true, data: snapshot.services.map(item => item.publicService),
        catalogRevision: snapshot.revision, source: "approved-private-catalog"
      });
    } catch (err) {
      console.error("Approved private catalog read failed:", err.statusCode || err.name || "Error");
      return res.status(503).json({ ok: false, error: "تعذر تحميل الكتالوج المعتمد من المصدر الخاص. لم يتم الوصول إلى Firestore." });
    }
  }
  if (CATALOG_OPERATIONS_PAUSED) {
    // Preserve any in-memory snapshot and never access Firestore in paused mode.
    if (Array.isArray(publicServicesCache.data) && publicServicesCache.data.length > 0) {
      return res.status(200).json({ ok: true, data: publicServicesCache.data, cached: true, stale: true, paused: true });
    }
    return res.status(503).json({ ok: false, paused: true, error: "تحديث كتالوج الخدمات متوقف مؤقتاً." });
  }
  if (!db) return res.status(503).json({ ok: false, error: "كتالوج الخدمات غير متاح مؤقتاً." });
  if (publicServicesCache.data && Date.now() < publicServicesCache.expiresAt) {
    return res.status(200).json({ ok: true, data: publicServicesCache.data, cached: true });
  }
  if (!publicServicesCache.pending) {
    publicServicesCache.pending = (async () => {
      const published = await readPublishedPublicServicesCatalog();
      if (published) return published;
      // One-time bootstrap only, used before the first successful catalog publish.
      const snapshot = await db.collection("services").get();
      const services = snapshot.docs.map(item => toPublicService(item.id, item.data()));
      await publishPublicServicesCatalog(snapshot.docs.map(item => [item.id, item.data()]));
      return services;
    })();
  }
  const pending = publicServicesCache.pending;
  try {
    const data = await pending;
    publicServicesCache.data = data;
    publicServicesCache.expiresAt = Date.now() + PUBLIC_SERVICES_CACHE_MS;
    return res.status(200).json({ ok: true, data, cached: true });
  } catch (err) {
    console.error("Public storefront catalog read failed:", err.code || err.message);
    if (publicServicesCache.data) {
      return res.status(200).json({ ok: true, data: publicServicesCache.data, cached: true, stale: true });
    }
    return res.status(503).json({ ok: false, error: "تعذر تحديث الكتالوج حالياً؛ ستبقى الخدمات المحفوظة متاحة عند استعادة الاتصال." });
  } finally {
    if (publicServicesCache.pending === pending) publicServicesCache.pending = null;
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
    if (!userDoc.exists || !["admin", "Admin"].includes(userDoc.get("role"))) {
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
    if (!profile.exists || !["admin", "Admin"].includes(String(profile.get("role") || ""))) {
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

app.use("/api/admin/deposits", walletAdminCors);
app.post("/api/admin/deposits/review", async (req, res) => {
  const adminUid = await authenticateWalletAdmin(req, res);
  if (!adminUid) return;
  try {
    const result = await reviewWalletDeposit({
      db,
      admin,
      requestId: req.body?.requestId,
      decision: req.body?.decision,
      adminUid
    });
    return res.status(200).json(result);
  } catch (err) {
    const code = String(err.code || err.name || "Error").toLowerCase();
    const status = Number(err.statusCode) || (code === "8" || code.includes("resource-exhausted") ? 503 : 500);
    console.error("Wallet deposit review failed:", code);
    return res.status(status).json({
      ok: false,
      error: err.statusCode ? err.message : code.includes("resource-exhausted") ? "بلغ المشروع حد استخدام Firebase مؤقتاً. لم يتم اعتماد الإيداع." : "تعذرت مراجعة طلب الإيداع."
    });
  }
});

app.use("/api/admin/services", (req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", STORE_ORIGIN);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  if (!["GET", "POST"].includes(req.method)) return res.status(405).json({ ok: false, error: "Method not allowed." });
  // Hard stop BEFORE requireStoreAdmin: paused legacy deletion endpoints must
  // not even read the administrator profile or execute Firestore count queries.
  const isDeletionRoute = req.path.startsWith("/deletion/");
  const isImportRoute = req.path.startsWith("/import/");
  if ((isDeletionRoute && (CATALOG_OPERATIONS_PAUSED || process.env.ALLOW_IRREVERSIBLE_SERVICE_DELETE !== "true")) ||
      (isImportRoute && CATALOG_OPERATIONS_PAUSED)) {
    return res.status(423).json({
      ok: false, paused: true,
      error: isDeletionRoute
        ? "الحذف المباشر معطّل افتراضياً. يتطلب فتحاً مؤقتاً وصريحاً عبر ALLOW_IRREVERSIBLE_SERVICE_DELETE بعد مراجعة مستقلة؛ لم يتم الوصول إلى Firestore."
        : "عمليات الاستيراد متوقفة للحماية؛ لم يتم الوصول إلى Firestore ولم يتم تنفيذ أي تعديل."
    });
  }
  next();
});

// Admin-only, bounded service listing. No realtime listener and no full collection scan.
app.get("/api/admin/services/list", requireStoreAdmin, async (req, res) => {
  if (!db) return res.status(503).json({ ok: false, error: "Firebase Admin is unavailable." });
  if (!ensureTargetFirebaseProject(res)) return;
  const requestedLimit = Number(req.query.limit || 50);
  const pageSize = Number.isSafeInteger(requestedLimit) ? Math.min(100, Math.max(1, requestedLimit)) : 50;
  const cursor = String(req.query.cursor || "").trim();
  if (cursor && (cursor.length > 150 || /[\\/]/.test(cursor))) {
    return res.status(400).json({ ok: false, error: "Invalid service page cursor." });
  }
  try {
    let query = db.collection("services")
      .orderBy(admin.firestore.FieldPath.documentId(), "asc")
      .limit(pageSize);
    if (cursor) query = query.startAfter(db.collection("services").doc(cursor));
    const snapshot = await query.get();
    const data = snapshot.docs.map(item => ({ id: item.id, ...item.data() }));
    const nextCursor = snapshot.size === pageSize ? snapshot.docs[snapshot.docs.length - 1].id : null;
    return res.status(200).json({ ok: true, data, nextCursor, pageSize, returned: data.length });
  } catch (err) {
    console.error("Admin service page read failed:", err.code || err.message);
    return res.status(503).json({ ok: false, error: "تعذر تحميل صفحة الخدمات. لم يتم تنفيذ أي تعديل." });
  }
});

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
        currency: String(order.currency),
        description: "خصم مبلغ الشحن",
        relatedOrderId: orderId,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        createdBy: "alayhamcell-auto"
      });
      const previousStats = statsSnap?.exists ? statsSnap.data() : {};
      const sameDay = previousStats.dateKey === istanbulDayKey();
      tx.set(statsRef, {
        dateKey: istanbulDayKey(),
        deposits: sameDay ? Number(previousStats.deposits || 0) : 0,
        shipments: (sameDay ? Number(previousStats.shipments || 0) : 0) + 1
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

async function dispatchAlayhamOrder(orderId, orderUuid, productId, supplierQty, target, params, requiredSupplierCost) {
  const execute = async () => {
    // Serialize checks and purchases in this Render process so two simultaneous
    // requests cannot both spend the same observed supplier balance.
    if (process.env.ALAYHAMCELL_API_TOKEN) {
      try {
        const profile = await alayhamGet("/client/api/profile");
        const availableBalance = extractAlayhamBalance(profile);
        if (availableBalance === null) {
          const error = new Error("Supplier balance field was missing or unreadable.");
          error.code = "ALAYHAM_BALANCE_UNAVAILABLE";
          throw error;
        }
        const accountCurrency = extractAlayhamSupplierCurrency(profile) ||
          normalizeAlayhamCurrency(process.env.ALAYHAMCELL_CURRENCY) || "TRY";
        if (accountCurrency !== "TRY") {
          const error = new Error("Supplier account currency is not TRY.");
          error.code = "ALAYHAM_BALANCE_CURRENCY_UNSUPPORTED";
          throw error;
        }
        if (!Number.isFinite(requiredSupplierCost) || requiredSupplierCost <= 0 ||
            availableBalance + 0.000001 < requiredSupplierCost) {
          const error = new Error("Supplier account balance is insufficient for this order.");
          error.code = "ALAYHAM_SUPPLIER_BALANCE_LOW";
          error.availableBalance = availableBalance;
          throw error;
        }
      } catch (balanceError) {
        console.warn("ALAYHAMCELL_ORDER_BLOCKED_BEFORE_DISPATCH", {
          orderId,
          reason: safeAlayhamDiagnostic(balanceError.code || balanceError.name || "BALANCE_CHECK_FAILED"),
          requiredSupplierCost: Number.isFinite(requiredSupplierCost) ? requiredSupplierCost : null,
          availableBalance: Number.isFinite(balanceError.availableBalance) ? balanceError.availableBalance : null
        });
        const genericCustomerDetail = "تعذر إتمام الطلب حالياً.";
        const applied = await applyAlayhamOrderStatus(orderId, "reject", genericCustomerDetail, "");
        return { ...applied, status: applied.status || "rejected", supplierStatus: "reject", blocked: true };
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
    if (!adminSnap.exists || String(adminSnap.get("role") || "").toLowerCase() !== "admin") {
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

app.post("/api/notifications/order-status", async (req, res) => {
  try {
    const decoded = await verifyNotificationEventToken(req);
    const adminSnap = await db.collection("users").doc(decoded.uid).get();
    if (!adminSnap.exists || !["admin", "Admin"].includes(String(adminSnap.get("role") || ""))) {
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
    if (!adminSnap.exists || !["admin", "Admin"].includes(String(adminSnap.get("role") || ""))) {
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
    if (!APPROVED_CATALOG_MODE_ENABLED) {
      return res.status(503).json({ ok: false, error: "تسعير خدمات المورد للمستخدم يتطلب تفعيل الكتالوج المعتمد على الخادم." });
    }
    const snapshot = await getApprovedCatalogSnapshot({ allowStale: true });
    const { calculateServicePackagePrice } = await pricingCorePromise;
    const prices = {};
    const unavailableServiceIds = [];
    for (const entry of snapshot.services) {
      if (entry.privateService.provider !== "alayhamcell") continue;
      if (entry.privateService.pricePending === true || approvedCatalogPricePendingIds.has(String(entry.privateService.supplierProductId || ""))) {
        unavailableServiceIds.push(entry.id);
        continue;
      }
      try {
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
  const orderRef = db.collection("orders").doc(requestId);
  let approvedCatalogEntry = null;
  let approvedCatalogRevision = null;
  let approvedCatalogLookupError = null;
  if (APPROVED_CATALOG_MODE_ENABLED) {
    try {
      const snapshot = await getApprovedCatalogSnapshot();
      approvedCatalogEntry = snapshot.services.find(item => item.id === serviceId) || null;
      approvedCatalogRevision = snapshot.revision;
    } catch (err) {
      // Keep the transaction's idempotency check first: a retry of an existing
      // order must still return its stored result even if GitHub is temporarily down.
      approvedCatalogLookupError = err;
      console.warn("Approved catalog order lookup failed:", err.statusCode || err.name || "Error");
    }
  }
  try {
    const prepared = await db.runTransaction(async tx => {
      const existingSnap = await tx.get(orderRef);
      if (existingSnap.exists) {
        const existing = existingSnap.data();
        if (String(existing.userId) !== uid) throw new Error("هذا المعرّف مرتبط بحساب آخر.");
        return { existing: true, status: existing.status, supplierStatus: existing.supplierStatus || "unknown" };
      }
      if (APPROVED_CATALOG_MODE_ENABLED && approvedCatalogLookupError) {
        throw new Error("تعذر التحقق من القائمة المعتمدة. لم يتم إنشاء الطلب أو حجز أي مبلغ.");
      }
      if (APPROVED_CATALOG_MODE_ENABLED && !approvedCatalogEntry) {
        throw new Error("المنتج غير موجود ضمن القائمة المعتمدة أو لم يعد متاحاً.");
      }
      const serviceRef = db.collection("services").doc(serviceId);
      const userRef = db.collection("users").doc(uid);
      const walletRef = db.collection("wallets").doc(uid);
      const counterRef = db.collection("counters").doc("orders");
      const serviceRead = approvedCatalogEntry ? Promise.resolve(null) : tx.get(serviceRef);
      const [serviceSnap, userSnap, walletSnap, counterSnap] = await Promise.all([
        serviceRead, tx.get(userRef), tx.get(walletRef), tx.get(counterRef)
      ]);
      if ((!approvedCatalogEntry && !serviceSnap.exists) || !userSnap.exists || !walletSnap.exists) throw new Error("بيانات الخدمة أو العميل أو المحفظة غير مكتملة.");
      const service = approvedCatalogEntry ? approvedCatalogEntry.privateService : serviceSnap.data();
      const user = userSnap.data(), wallet = walletSnap.data();
      if (approvedCatalogEntry && (service.pricePending === true || approvedCatalogPricePendingIds.has(String(service.supplierProductId || "")))) {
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
      if (isCustomAmount) {
        if (!Number.isFinite(requestedAmount) || requestedAmount <= 0 || requestedAmount > 100000000 ||
            requestedAmount < Number(service.minimumOrderAmount ?? 1)) throw new Error("المبلغ المطلوب غير صالح أو أقل من الحد الأدنى.");
      } else if (!Number.isSafeInteger(customerQty) || customerQty < 1 || customerQty > 100000000) {
        throw new Error("الكمية المطلوبة غير صالحة.");
      }
      const qtyOptions = service.supplierQtyValues;
      const supplierQty = customerQty;
      const supplierUnitPrice = Number(service.supplierPrice);
      if (!Number.isFinite(supplierUnitPrice) || supplierUnitPrice <= 0) {
        throw new Error("بيانات تكلفة الخدمة لدى المورد غير مكتملة.");
      }
      const supplierCost = Math.round(supplierUnitPrice * supplierQty * 1000000) / 1000000;
      if (!Number.isFinite(supplierCost) || supplierCost <= 0 || supplierCost > 100000000000) {
        throw new Error("تعذر التحقق من تكلفة الخدمة لدى المورد.");
      }
      if (Array.isArray(qtyOptions) && !qtyOptions.map(Number).includes(supplierQty)) throw new Error("الكمية أو المبلغ غير موجود ضمن خيارات المنتج.");
      if (qtyOptions && typeof qtyOptions === "object" && !Array.isArray(qtyOptions)) {
        const min = Number(qtyOptions.min ?? 1), max = Number(qtyOptions.max ?? min);
        if (!Number.isFinite(min) || !Number.isFinite(max) || supplierQty < min || supplierQty > max ||
            (!isCustomAmount && (!Number.isSafeInteger(min) || !Number.isSafeInteger(max)))) throw new Error("الكمية أو المبلغ خارج حدود المنتج.");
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

      const { calculateOrderPricing } = await pricingCorePromise;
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
      if (approvedCatalogEntry && salePrice + 0.000001 < Number(service.supplierPrice)) {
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
        if (currentAvailable + 0.000001 < total) {
          const ratesSnap = await tx.get(db.collection("settings").doc("exchangeRates"));
          rates = ratesSnap.exists ? ratesSnap.data() : null;
          if (!rates || Number(rates.usdToTry) <= 0 || Number(rates.usdToSyp) <= 0 ||
              !Number.isFinite(Number(rates.usdToTry)) || !Number.isFinite(Number(rates.usdToSyp))) {
            throw new Error("رصيدك بالعملة المطلوبة غير كافٍ، وأسعار الصرف غير مضبوطة للدفع بعملة أخرى.");
          }
          const alternatives = ["USD", "TRY", "SYP"].filter(code => code !== currency)
            .map(code => ({ code, amount: convertWalletCurrencyAmount(total, currency, code, rates) }))
            .filter(item => item.amount !== null &&
              Number(wallet.balances?.[item.code] || 0) - Number(wallet.reservedBalances?.[item.code] || 0) + 0.000001 >= item.amount);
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
          const converted = convertWalletCurrencyAmount(total, currency, limitCurrency, rates);
          if (converted === null) throw new Error("تعذر تحويل الطلب إلى عملة الحد الائتماني.");
          paymentCurrency = limitCurrency;
          paymentTotal = converted;
        }
      }
      const reservation = planWalletReservation(wallet, paymentCurrency, paymentTotal);
      const reservedBalances = reservation.reservedBalances;
      const paymentFactor = paymentTotal / total;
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
        unitPrice: unitPrice * paymentFactor, serviceFee: serviceFee * paymentFactor,
        amount: paymentTotal, reservedAmount: paymentTotal,
        serviceAmount: total, serviceCurrency: currency, exchangeRate: paymentFactor,
        reservationStatus: "held",
        fulfillment: "api", currency: paymentCurrency, status: "processing",
        supplierStatus: "dispatching", supplierOrderUuid: requestId,
        supplierProductId: productId, supplierProductType: productType,
        ...(approvedCatalogRevision ? { catalogRevision: approvedCatalogRevision, catalogSource: "approved-private-catalog" } : {}),
        supplierParams: safeParams, createdAt: orderCreatedAt,
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });
      return { existing: false, productId, supplierQty, supplierCost, target: targetLabel, quantity: customerQty, createdAt: orderCreatedAt.toDate().toISOString(), safeParams, displayId, serviceName: String(service.name || ""), customerName: String(user.displayName || user.customerName || user.email || uid), amount: paymentTotal, currency: paymentCurrency };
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
    const result = await dispatchAlayhamOrder(requestId, requestId, prepared.productId, prepared.supplierQty, prepared.target, prepared.safeParams, prepared.supplierCost);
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
    try { data = JSON.parse(bodyText); }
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

function handleAlayhamError(res, err) {
  const status = Number(err.statusCode) || (err.name === "AbortError" ? 504 : 502);
  console.error("AlayhamCell read request failed:", status, err.name || "Error");
  return res.status(status).json({
    ok: false,
    error: err.name === "AbortError" ? "انتهت مهلة الاتصال بمورّد AlayhamCell." : String(err.message || "تعذر الاتصال بمورّد AlayhamCell.").slice(0, 180)
  });
}

// Quota-safe supplier catalog access: explicit server-side UID allowlist; no Firestore profile reads.
const alayhamCatalogAdminUids = new Set(String(process.env.ALAYHAMCELL_ADMIN_UIDS || "").split(",").map(value => value.trim()).filter(Boolean));
const alayhamCatalogReadLimits = new Map();

async function requireAlayhamCatalogAdmin(req, res, next) {
  try {
    if (!alayhamCatalogAdminUids.size) return res.status(503).json({ ok: false, error: "قائمة مديري كتالوج المورد غير مضبوطة على الخادم." });
    const match = String(req.headers.authorization || "").match(/^Bearer\s+(.+)$/i);
    if (!match) return res.status(401).json({ ok: false, error: "سجّل الدخول أولاً." });
    const decoded = await admin.auth().verifyIdToken(match[1], true);
    if (!alayhamCatalogAdminUids.has(decoded.uid)) return res.status(403).json({ ok: false, error: "ليس لديك تصريح لقراءة كتالوج المورد." });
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
    throw error;
  }
  const [filePath, queryString] = path.split("?", 2);
  const apiPath = filePath.split("/").map(encodeURIComponent).join("/") + (queryString ? "?" + queryString : "");
  const response = await fetch("https://api.github.com/repos/" + CATALOG_GITHUB_OWNER + "/" + CATALOG_GITHUB_REPO + "/contents/" + apiPath, {
    ...options,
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
    const error = new Error(response.status === 404 ? "ملف القائمة غير موجود بعد." : "تعذر الوصول إلى ملف القائمة في GitHub (HTTP " + response.status + ").");
    error.statusCode = response.status === 404 ? 404 : response.status === 409 || response.status === 422 ? 409 : 502;
    throw error;
  }
  return payload;
}
async function readCatalogFile(kind) {
  const path = catalogFilePath(kind);
  try {
    const file = await githubCatalogRequest(path + "?ref=" + encodeURIComponent(CATALOG_GITHUB_BRANCH));
    const decoded = Buffer.from(String(file.content || "").replace(/\s/g, ""), "base64").toString("utf8");
    const payload = JSON.parse(decoded);
    if (!payload || payload.schemaVersion !== 1 || !Array.isArray(payload.products)) throw new Error("Stored catalog JSON schema is invalid.");
    return { payload, sha: file.sha };
  } catch (err) {
    if (err.statusCode === 404) return { payload: { schemaVersion: 1, provider: "alayhamcell", products: [] }, sha: null };
    throw err;
  }
}
async function writeCatalogFile(kind, payload, expectedSha = null) {
  const path = catalogFilePath(kind);
  const current = await readCatalogFile(kind);
  if (expectedSha !== null && current.sha !== expectedSha) {
    const error = new Error("تغير ملف الكتالوج أثناء العملية؛ أعد تحميل القائمة وحاول مجدداً.");
    error.statusCode = 409;
    throw error;
  }
  const content = JSON.stringify(payload, null, 2) + "\n";
  if (Buffer.byteLength(content, "utf8") > CATALOG_FILE_LIMIT) {
    const error = new Error("حجم ملف القائمة تجاوز الحد الآمن.");
    error.statusCode = 413;
    throw error;
  }
  const body = {
    message: "Replace AlayhamCell " + kind + " catalog",
    content: Buffer.from(content, "utf8").toString("base64"),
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
  const last = catalogWriteLimits.get(uid) || 0;
  if (now - last < 2500) return res.status(429).json({ ok: false, error: "انتظر قليلاً قبل تحديث القائمة." });
  if (!validateCatalogPayload(kind, req.body)) {
    const issues = catalogValidationIssues(kind, req.body);
    console.warn("Private catalog payload rejected:", kind, issues);
    return res.status(400).json({ ok: false, error: "بيانات القائمة غير صالحة: " + issues.slice(0, 5).join("؛ ") });
  }
  catalogWriteLimits.set(uid, now);
  try {
    const count = await writeCatalogFile(kind, req.body);
    if (kind === "approved") {
      // Invalidate the process-local snapshot only after GitHub confirms the write.
      approvedCatalogCache.generation++;
      approvedCatalogCache.snapshot = null;
      approvedCatalogCache.expiresAt = 0;
      approvedCatalogCache.pending = null;
    }
    return res.status(200).json({ ok: true, replaced: true, kind, count });
  } catch (err) {
    console.warn("Private catalog file replacement failed:", kind, err.statusCode || err.name);
    return res.status(err.statusCode || 502).json({ ok: false, error: err.message || "تعذر استبدال ملف القائمة." });
  }
}
for (const kind of ["draft", "approved"]) {
  app.get("/api/admin/alayhamcell/" + kind, requireAlayhamCatalogAdmin, (req, res) => handleCatalogFileRead(kind, req, res));
  app.put("/api/admin/alayhamcell/" + kind, requireAlayhamCatalogAdmin, (req, res) => handleCatalogFileWrite(kind, req, res));
}

// Remove one explicitly selected service from the customer-approved catalog.
// This is GitHub-backed only: historical orders, customer accounts and Firestore are untouched.
app.delete("/api/admin/alayhamcell/approved/:productId", requireAlayhamCatalogAdmin, async (req, res) => {
  const now = Date.now(), uid = req.alayhamAdminUid;
  const last = catalogWriteLimits.get(uid) || 0;
  if (now - last < 2500) return res.status(429).json({ ok: false, error: "انتظر قليلاً قبل تحديث القائمة." });
  const productId = String(req.params.productId || "").trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(productId)) {
    return res.status(400).json({ ok: false, error: "معرّف الخدمة غير صالح." });
  }
  catalogWriteLimits.set(uid, now);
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
  if (!APPROVED_CATALOG_MODE_ENABLED) {
    return res.status(503).json({ ok: false, error: "نشر كتالوج العملاء غير مفعّل على الخادم حالياً." });
  }
  try {
    // Read and validate the replacement before touching the last-known-good cache.
    // A GitHub outage or an empty file must never hide a catalog already being served.
    const stored = await readCatalogFile("approved");
    const snapshot = buildApprovedCatalogSnapshot(stored.payload);
    if (!snapshot.services.length) {
      return res.status(409).json({ ok: false, error: "لا توجد منتجات معتمدة في الملف الخاص للنشر." });
    }
    approvedCatalogCache.generation++;
    approvedCatalogCache.snapshot = snapshot;
    approvedCatalogCache.expiresAt = Date.now() + APPROVED_CATALOG_CACHE_MS;
    approvedCatalogCache.pending = null;
    return res.status(200).json({
      ok: true, published: true, count: snapshot.services.length,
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

function ensureTargetFirebaseProject(res) {
  if (firebaseProjectId !== TARGET_FIREBASE_PROJECT_ID) {
    console.error("Refusing services operation for unexpected Firebase project:", firebaseProjectId || "unknown");
    res.status(409).json({ ok: false, error: "Project identity check failed; no services were changed." });
    return false;
  }
  return true;
}

const SERVICES_DELETION_CONFIRMATION = "DELETE_ALL_SERVICES_ROOT_DOCUMENTS_ONLY";
const PROTECTED_COLLECTIONS_FOR_AUDIT = [
  "orders", "users", "wallets", "depositRequests", "walletTransactions",
  "supplierCatalogStaging", "settings", "adminSettings", "announcements",
  "publicStats", "counters", "counterMetadata"
];

app.get("/api/admin/services/deletion/count", requireStoreAdmin, async (_req, res) => {
  if (!db) return res.status(503).json({ ok: false, error: "Firebase Admin is unavailable." });
  if (!ensureTargetFirebaseProject(res)) return;
  try {
    const serviceCount = (await db.collection("services").count().get()).data().count;
    const protectedCounts = {};
    for (const collectionName of PROTECTED_COLLECTIONS_FOR_AUDIT) {
      protectedCounts[collectionName] = (await db.collection(collectionName).count().get()).data().count;
    }
    return res.status(200).json({
      ok: true, readOnly: true, projectId: firebaseProjectId,
      servicesCount: serviceCount, protectedCounts
    });
  } catch (err) {
    console.error("Services-only read count failed:", err.code || err.message);
    return res.status(503).json({ ok: false, error: "تعذر إجراء العدّ للقراءة فقط؛ لم يتم تعديل أي بيانات." });
  }
});

app.post("/api/admin/services/deletion/direct", requireStoreAdmin, async (req, res) => {
  if (!db) return res.status(503).json({ ok: false, error: "Firebase Admin is unavailable." });
  if (!ensureTargetFirebaseProject(res)) return;
  const expectedCount = Number(req.body?.expectedCount);
  if (req.body?.projectId !== TARGET_FIREBASE_PROJECT_ID ||
      req.body?.confirmation !== SERVICES_DELETION_CONFIRMATION ||
      !Number.isSafeInteger(expectedCount) || expectedCount < 0) {
    return res.status(400).json({ ok: false, error: "Exact project, service count, and services-only confirmation are required." });
  }
  let deletedServices = 0;
  try {
    const servicesRef = db.collection("services");
    const actualCount = (await servicesRef.count().get()).data().count;
    if (actualCount !== expectedCount) {
      return res.status(409).json({
        ok: false, deletedServices: 0, expectedCount, actualCount,
        error: "عدد الخدمات تغيّر منذ الفحص؛ لم يبدأ الحذف. أعد العدّ وافحص الحصة مجدداً."
      });
    }

    while (true) {
      const snapshot = await servicesRef.limit(400).get();
      if (snapshot.empty) break;
      if (deletedServices + snapshot.size > expectedCount) {
        return res.status(409).json({
          ok: false, deletedServices, expectedCount,
          error: "تجاوز عدد المستندات المتوقع أثناء التنفيذ؛ أوقفنا الحذف قبل الدفعة التالية."
        });
      }
      const batch = db.batch();
      for (const serviceDoc of snapshot.docs) batch.delete(serviceDoc.ref);
      await batch.commit();
      deletedServices += snapshot.size;
    }

    const remainingServices = (await servicesRef.count().get()).data().count;
    if (remainingServices !== 0 || deletedServices !== expectedCount) {
      return res.status(409).json({
        ok: false, deletedServices, remainingServices, expectedCount,
        error: "اختلفت نتيجة الحذف عن العدد المتوقع؛ راجع الحالة قبل إعادة المحاولة."
      });
    }
    publicServicesCache.data = [];
    publicServicesCache.expiresAt = Date.now() + PUBLIC_SERVICES_CACHE_MS;
    publicServicesCache.pending = null;
    console.log("SERVICES_ROOT_DOCUMENTS_DELETED " + JSON.stringify({ projectId: firebaseProjectId, deletedServices, subcollectionsInspected: false, otherCollectionsChanged: false }));
    return res.status(200).json({
      ok: true, projectId: firebaseProjectId, deletedServices,
      remainingServices, subcollectionsInspected: false, otherCollectionsChanged: false
    });
  } catch (err) {
    console.error("Direct services-only deletion failed:", err.code || err.message);
    return res.status(503).json({
      ok: false, error: "توقف التنفيذ بسبب خطأ. لم يتم لمس أي مجموعة أخرى؛ تحقّق من عدد الخدمات قبل أي إعادة محاولة.",
      deletedServices
    });
  }
});


/*
 * Two-phase, recoverable deletion of the active storefront services only.
 * Phase 1 backs up every service document and refuses documents with subcollections.
 * Phase 2 requires a separate explicit confirmation and the prepared backup ID.
 * Never touches orders, users, wallets, deposits, ledger records, categories,
 * supplierCatalogStaging, or the supplier credentials.
 */
app.post("/api/admin/services/deletion/prepare", requireStoreAdmin, async (req, res) => {
  if (CATALOG_OPERATIONS_PAUSED) return res.status(423).json({ ok: false, error: "المسار القديم غير متاح أثناء الإيقاف؛ لم يتم إنشاء نسخة احتياطية أو تغيير بيانات." });
  if (req.body?.confirmation !== "PREPARE_SERVICES_ONLY_DELETION") {
    return res.status(400).json({ ok: false, error: "Explicit preparation confirmation is required." });
  }
  if (!db) return res.status(503).json({ ok: false, error: "Firebase Admin is unavailable." });
  try {
    const snapshot = await db.collection("services").get();
    const nested = [];
    for (const serviceDoc of snapshot.docs) {
      const childCollections = await serviceDoc.ref.listCollections();
      if (childCollections.length) {
        nested.push({ id: serviceDoc.id, collections: childCollections.map(item => item.id) });
        if (nested.length >= 20) break;
      }
    }
    if (nested.length) {
      return res.status(409).json({
        ok: false,
        error: "لم يبدأ الحذف: توجد مجموعات فرعية داخل بعض مستندات الخدمات. يجب فحصها وحفظها أولاً.",
        affected: nested
      });
    }

    const backupId = crypto.randomUUID();
    const backupRef = db.collection("serviceDeletionBackups").doc(backupId);
    await backupRef.create({
      status: "preparing",
      scope: "services-only",
      itemCount: snapshot.size,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      createdBy: req.storeAdminUid || "admin"
    });

    for (let offset = 0; offset < snapshot.docs.length; offset += 400) {
      const batch = db.batch();
      for (const serviceDoc of snapshot.docs.slice(offset, offset + 400)) {
        const itemId = Buffer.from(serviceDoc.id, "utf8").toString("base64url");
        batch.create(backupRef.collection("items").doc(itemId), {
          sourceId: serviceDoc.id,
          sourceUpdateTime: serviceDoc.updateTime.toDate().toISOString(),
          data: serviceDoc.data()
        });
      }
      await batch.commit();
    }

    const backedUp = await backupRef.collection("items").count().get();
    const backedUpCount = backedUp.data().count;
    if (backedUpCount !== snapshot.size) {
      await backupRef.update({ status: "incomplete", backedUpCount });
      return res.status(500).json({ ok: false, backupId, itemCount: snapshot.size, backedUpCount, error: "النسخة الاحتياطية غير مكتملة؛ لم يُحذف أي مستند." });
    }

    await backupRef.update({
      status: "prepared",
      backedUpCount,
      preparedAt: admin.firestore.FieldValue.serverTimestamp()
    });
    return res.status(200).json({
      ok: true,
      status: "prepared",
      backupId,
      backedUpCount,
      message: "اكتملت النسخة الاحتياطية. لم يتم حذف أي خدمة."
    });
  } catch (err) {
    console.error("Services-only deletion preparation failed:", err.stack || err.message);
    return res.status(500).json({ ok: false, error: "تعذر تجهيز النسخة الاحتياطية. لم يبدأ حذف الخدمات." });
  }
});

app.post("/api/admin/services/deletion/execute", requireStoreAdmin, async (req, res) => {
  if (CATALOG_OPERATIONS_PAUSED) return res.status(423).json({ ok: false, error: "المسار القديم غير متاح أثناء الإيقاف؛ استخدم مسار الحذف المباشر المقيّد فقط." });
  const backupId = String(req.body?.backupId || "");
  if (!/^[0-9a-f-]{36}$/i.test(backupId) ||
      req.body?.confirmation !== "DELETE_SERVICES_ONLY_KEEP_ALL_OTHER_DATA") {
    return res.status(400).json({ ok: false, error: "Backup ID and exact services-only deletion confirmation are required." });
  }
  if (!db) return res.status(503).json({ ok: false, error: "Firebase Admin is unavailable." });
  try {
    const backupRef = db.collection("serviceDeletionBackups").doc(backupId);
    const backup = await backupRef.get();
    if (!backup.exists || backup.get("scope") !== "services-only" ||
        !["prepared", "deleting"].includes(backup.get("status"))) {
      return res.status(409).json({ ok: false, error: "النسخة الاحتياطية غير موجودة أو غير جاهزة للتنفيذ." });
    }

    const backupItems = await backupRef.collection("items").get();
    const expectedCount = Number(backup.get("itemCount"));
    if (backupItems.size !== expectedCount || backup.get("backedUpCount") !== expectedCount) {
      return res.status(409).json({ ok: false, error: "فشل التحقق من اكتمال النسخة الاحتياطية؛ لم يُحذف شيء." });
    }
    const backupById = new Map(backupItems.docs.map(item => {
      const value = item.data();
      return [String(value.sourceId), value];
    }));
    const current = await db.collection("services").get();
    const unexpected = [];
    const changed = [];
    const nested = [];
    for (const serviceDoc of current.docs) {
      const saved = backupById.get(serviceDoc.id);
      if (!saved) {
        unexpected.push(serviceDoc.id);
        continue;
      }
      if (serviceDoc.updateTime.toDate().toISOString() !== saved.sourceUpdateTime) changed.push(serviceDoc.id);
      const childCollections = await serviceDoc.ref.listCollections();
      if (childCollections.length) nested.push({ id: serviceDoc.id, collections: childCollections.map(item => item.id) });
    }
    if (unexpected.length || changed.length || nested.length) {
      return res.status(409).json({
        ok: false,
        error: "تغيرت الخدمات بعد النسخة الاحتياطية أو ظهرت مجموعات فرعية؛ أوقفنا الحذف لحماية البيانات.",
        unexpected: unexpected.slice(0, 20),
        changed: changed.slice(0, 20),
        nested: nested.slice(0, 20)
      });
    }

    await backupRef.update({ status: "deleting", deletionStartedAt: admin.firestore.FieldValue.serverTimestamp() });
    for (let offset = 0; offset < current.docs.length; offset += 400) {
      const batch = db.batch();
      for (const serviceDoc of current.docs.slice(offset, offset + 400)) batch.delete(serviceDoc.ref);
      await batch.commit();
    }

    const remaining = await db.collection("services").limit(1).get();
    if (!remaining.empty) {
      return res.status(500).json({
        ok: false, backupId, status: "deleting",
        error: "بقيت خدمات أو أُضيفت خدمات أثناء التنفيذ. النسخة الاحتياطية محفوظة؛ أعد التحقق قبل المتابعة."
      });
    }

    const catalogVersion = "empty-" + Date.now().toString(36);
    await db.collection("system").doc("publicStoreCatalog").set({
      version: catalogVersion,
      chunkCount: 0,
      serviceCount: 0,
      publishedAt: admin.firestore.FieldValue.serverTimestamp()
    });
    publicServicesCache.data = [];
    publicServicesCache.expiresAt = Date.now() + PUBLIC_SERVICES_CACHE_MS;
    publicServicesCache.pending = null;

    await backupRef.update({
      status: "completed",
      deletedCount: current.size,
      completedAt: admin.firestore.FieldValue.serverTimestamp()
    });
    return res.status(200).json({
      ok: true,
      status: "completed",
      backupId,
      deletedServices: current.size,
      remainingServices: 0,
      message: "حُذفت مستندات الخدمات فقط، وتم تفريغ بيان الكتالوج العام. بقيت النسخة الاحتياطية محفوظة."
    });
  } catch (err) {
    console.error("Services-only deletion execution failed:", err.stack || err.message);
    return res.status(500).json({ ok: false, backupId, error: "تعذر إكمال حذف الخدمات. النسخة الاحتياطية لم تُحذف؛ افحص الحالة قبل إعادة المحاولة." });
  }
});

/*
 * Read-only AlayhamCell catalog audit.
 * Returns product-type counts and a few supplier-field samples for safe mapping.
 * Never creates services, sends supplier orders, or changes customer balances.
 */
app.get("/api/alayhamcell/catalog-audit", (req, res, next) => {
  if (CATALOG_OPERATIONS_PAUSED) return res.status(423).json({ ok: false, paused: true, error: "تدقيق كتالوج المورد متوقف لحماية حصة Firestore؛ لم يتم تنفيذ أي قراءة." });
  next();
}, requireStoreAdmin, async (_req, res) => {
  if (!db) return res.status(503).json({ ok: false, error: "Firebase Admin is unavailable." });
  try {
    const snapshot = await db.collection("supplierCatalogStaging")
      .where("provider", "==", "alayhamcell").get();
    const byType = new Map();
    let available = 0, missingPrice = 0, withParams = 0, withQtyValues = 0, withParent = 0;
    const samplesPerType = 3;
    for (const doc of snapshot.docs) {
      const item = doc.data();
      const type = String(item.productType || "unknown");
      const row = byType.get(type) || { total: 0, available: 0, missingPrice: 0, withParams: 0, withQtyValues: 0, withParent: 0, samples: [] };
      row.total++;
      if (item.available === true) { row.available++; available++; }
      const price = Number(item.supplierPrice);
      if (item.supplierPrice === null || item.supplierPrice === undefined || item.supplierPrice === "" || !Number.isFinite(price) || price <= 0) { row.missingPrice++; missingPrice++; }
      if (item.params !== null && item.params !== undefined && item.params !== "" && (typeof item.params !== "object" || Object.keys(item.params).length > 0)) { row.withParams++; withParams++; }
      if (item.qtyValues !== null && item.qtyValues !== undefined && item.qtyValues !== "" && (!Array.isArray(item.qtyValues) || item.qtyValues.length > 0)) { row.withQtyValues++; withQtyValues++; }
      if (item.parentId !== null && item.parentId !== undefined && String(item.parentId).trim()) { row.withParent++; withParent++; }
      if (row.samples.length < samplesPerType) {
        row.samples.push({
          providerProductId: String(item.providerProductId || doc.id),
          name: String(item.name || "").slice(0, 120),
          categoryName: String(item.categoryName || "").slice(0, 100),
          supplierPrice: item.supplierPrice ?? null,
          supplierCurrency: item.supplierCurrency || null,
          available: item.available === true,
          parentId: item.parentId ?? null,
          params: item.params ?? null,
          qtyValues: item.qtyValues ?? null
        });
      }
      byType.set(type, row);
    }
    return res.status(200).json({
      ok: true,
      readOnly: true,
      total: snapshot.size,
      available,
      unavailable: snapshot.size - available,
      missingPrice,
      withParams,
      withQtyValues,
      withParent,
      types: Array.from(byType.entries()).map(([productType, value]) => ({ productType, ...value })).sort((a, b) => b.total - a.total)
    });
  } catch (err) {
    console.error("AlayhamCell catalog audit failed:", err.stack || err.message);
    return res.status(500).json({ ok: false, error: "تعذر تدقيق بنية كتالوج AlayhamCell." });
  }
});

/*
 * Replace the entire previous store catalog with the AlayhamCell staging catalog.
 * This intentionally deletes all active service documents and every staging
 * catalog document not owned by AlayhamCell. Orders, wallets, deposits, users,
 * and ledger records are never touched.
 */
app.post("/api/alayhamcell/replace-catalog", requireStoreAdmin, async (req, res) => {
  if (CATALOG_OPERATIONS_PAUSED) {
    return res.status(423).json({ ok: false, error: "استيراد واستبدال الكتالوج متوقفان." });
  }
  if (req.body?.confirmation !== "REPLACE_ALL_OLD_CATALOGS_AND_SERVICES") {
    return res.status(400).json({ ok: false, error: "Explicit full catalog replacement confirmation is required." });
  }
  if (!db) return res.status(503).json({ ok: false, error: "Firebase Admin is unavailable." });
  try {
    const stagingRef = db.collection("supplierCatalogStaging");
    const newCatalog = await stagingRef.where("provider", "==", "alayhamcell").limit(1).get();
    if (newCatalog.empty) {
      return res.status(409).json({ ok: false, error: "AlayhamCell catalog is empty; no old services or catalogs were deleted." });
    }

    let deletedStaging = 0;
    while (true) {
      const snapshot = await stagingRef.get();
      const oldDocs = snapshot.docs.filter(item => item.get("provider") !== "alayhamcell");
      for (let offset = 0; offset < oldDocs.length; offset += 400) {
        const batch = db.batch();
        const chunk = oldDocs.slice(offset, offset + 400);
        for (const item of chunk) batch.delete(item.ref);
        await batch.commit();
        deletedStaging += chunk.length;
      }
      break;
    }

    let deletedServices = 0;
    const servicesRef = db.collection("services");
    while (true) {
      const snapshot = await servicesRef.limit(400).get();
      if (snapshot.empty) break;
      const batch = db.batch();
      for (const item of snapshot.docs) batch.delete(item.ref);
      await batch.commit();
      deletedServices += snapshot.size;
    }

    const [remainingStaging, remainingServices] = await Promise.all([
      stagingRef.get(),
      servicesRef.limit(1).get()
    ]);
    const nonAlayhamRemaining = remainingStaging.docs.filter(item => item.get("provider") !== "alayhamcell");
    if (nonAlayhamRemaining.length || !remainingServices.empty) {
      throw new Error("Catalog replacement verification failed.");
    }
    console.log("FULL_CATALOG_REPLACEMENT_COMPLETE: deletedServices=" + deletedServices + "; deletedStaging=" + deletedStaging + "; kept=alayhamcell");
    return res.status(200).json({
      ok: true,
      deletedServices,
      deletedStaging,
      remainingAlayhamcell: remainingStaging.size,
      remainingServices: 0,
      keptProvider: "alayhamcell"
    });
  } catch (err) {
    console.error("Full catalog replacement failed:", err.stack || err.message);
    return res.status(500).json({ ok: false, error: "تعذر إكمال استبدال الخدمات والكتالوجات. لم يتم لمس الطلبات أو المحافظ أو الإيداعات أو العملاء." });
  }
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
    "users", "services", "orders", "depositRequests", "wallets",
    "walletTransactions", "settings", "adminSettings", "counters",
    "counterMetadata", "announcements", "adminInbox", "publicStats",
    "depositLocks", "supplierOrderLocks", "supplierCatalogStaging",
    "publicStoreCatalogChunks", "system", "telegramBotState"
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
      stack: redactDiagnosticText(err.stack || "", 1200)
    }));
    try {
      await notifyFacebookAutoPublisher("⚠️ تعذّر إنشاء أو نشر المنشور في هذه الفترة. المرحلة: " + diagnosticStage + ". راجع سجل Render. لم تتم إعادة المحاولة في نفس الموعد لتجنب التكرار.");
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
      for (const name of ["users","services","orders","depositRequests","wallets","walletTransactions","settings","announcements","adminInbox","publicStats","depositLocks","telegramBotState"]) {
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

  bot.command("clearsamacardstaging", async (ctx) => {
    if (!(await requireAdminChat(ctx))) return;
    if (CATALOG_OPERATIONS_PAUSED) return ctx.reply("حذف بيانات المورد متوقف أثناء وضع الحماية. لم يتم الاتصال بـ Firestore.");
    if (!db) return ctx.reply("Firebase غير متصل.");
    const confirmation = String(ctx.message?.text || "").trim().toUpperCase().endsWith(" CONFIRM") ? "CONFIRM" : "";
    if (confirmation !== "CONFIRM") {
      return ctx.reply("هذا الأمر يحذف سجلات SamaCard القديمة فقط من supplierCatalogStaging، ولا يحذف كتالوج AlayhamCell. للتأكيد أرسل:\n/clearsamacardstaging CONFIRM");
    }
    try {
      const collectionRef = db.collection("supplierCatalogStaging");
      let deleted = 0;
      while (true) {
        const snapshot = await collectionRef.where("provider", "==", "samacard").limit(400).get();
        if (snapshot.empty) break;
        const batch = db.batch();
        for (const item of snapshot.docs) batch.delete(item.ref);
        await batch.commit();
        deleted += snapshot.size;
      }
      const remaining = await collectionRef.where("provider", "==", "samacard").limit(1).get();
      if (!remaining.empty) throw new Error("Verification failed: legacy SamaCard documents remain.");
      console.log("LEGACY_SAMACARD_STAGING_DELETE_COMPLETE: deleted=" + deleted + "; remaining=0");
      await ctx.reply("تم حذف سجلات كتالوج SamaCard القديمة فقط. عدد السجلات المحذوفة: " + deleted + ". بقي كتالوج AlayhamCell، ولم يتم لمس الخدمات أو الطلبات أو الأرصدة.");
    } catch (err) {
      console.error("Legacy SamaCard staging deletion failed:", err.stack || err.message);
      await ctx.reply("تعذر إكمال حذف كتالوج SamaCard القديم: " + String(err.code || err.message).slice(0, 220) + ". راجع السجلات قبل إعادة المحاولة.");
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

  bot.start(async (ctx) => {
    await ctx.reply("أهلاً بك في بوت إشعارات ابن العرب ستور.");
    await ctx.reply("رقم المحادثة الخاص بك (Chat ID): " + ctx.chat.id + "\nأضِفه في إعدادات الخدمة ضمن TELEGRAM_CHAT_ID لتصلك إشعارات الإيداع وطلبات الشحن.");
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
function convertWalletCurrencyAmount(amount, from, to, rates) {
  const perUsd = { USD: 1, TRY: Number(rates?.usdToTry), SYP: Number(rates?.usdToSyp) };
  if (!Number.isFinite(Number(amount)) || Number(amount) <= 0 ||
      !Number.isFinite(perUsd[from]) || !Number.isFinite(perUsd[to]) ||
      perUsd[from] <= 0 || perUsd[to] <= 0) return null;
  const converted = Number(amount) / perUsd[from] * perUsd[to];
  return Number.isFinite(converted) && converted > 0 ? Math.ceil((converted - 1e-9) * 100) / 100 : null;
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
  await sendAdminMessage(await makeMessage(data, doc.id, kind));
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
const requestedAlayhamPriceMonitorInterval = Number(process.env.ALAYHAMCELL_PRICE_MONITOR_INTERVAL_MS || 60000);
const ALAYHAM_PRICE_MONITOR_INTERVAL_MS = Number.isFinite(requestedAlayhamPriceMonitorInterval) && requestedAlayhamPriceMonitorInterval > 0
  ? Math.max(30000, Math.min(5 * 60 * 1000, requestedAlayhamPriceMonitorInterval)) : 60000;
let approvedPriceMonitorTimer = null;
let approvedPriceMonitorInitialTimer = null;
let approvedPriceMonitorRunning = false;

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
    lines.push("تم تحديث الأسعار وإعادة إتاحة الخدمات بعد التحقق:");
    for (const item of plan.changes.slice(0, 25)) {
      lines.push(
        "• <b>" + escapeTelegramHtml(item.name) + "</b>",
        "تكلفة المورد: " + item.oldSupplierPrice + " ← " + item.newSupplierPrice + " TRY",
        "سعر البيع: " + item.oldCustomerPrice + " ← " + item.newCustomerPrice + " TRY",
        "نسبة الربح المحفوظة: " + item.profitPercent + "%"
      );
    }
    if (plan.changes.length > 25) lines.push("ويوجد " + (plan.changes.length - 25) + " تغييرات إضافية.");
  }
  if (plan.recovered.length) {
    lines.push("<b>تمت إعادة إتاحة خدمات بعد التحقق من السعر:</b>");
    for (const item of plan.recovered.slice(0, 25)) lines.push("• " + escapeTelegramHtml(item.name));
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
      lines.push("• " + escapeTelegramHtml(item.name) + " — " + reason);
    }
  }
  if (!lines.length) return;
  try {
    await sendAdminMessage(lines.join("\n"));
  } catch (err) {
    console.warn("Telegram supplier price notification failed:", err.code || err.message || "Error");
  }
}

async function monitorApprovedAlayhamPrices() {
  if (approvedPriceMonitorRunning || !APPROVED_CATALOG_MODE_ENABLED || !process.env.ALAYHAMCELL_API_TOKEN) return;
  approvedPriceMonitorRunning = true;
  let pendingWasPersisted = false;
  let plan = null;
  try {
    const stored = await readCatalogFile("approved");
    const ids = stored.payload.products.map(item => String(item.providerProductId || item.id || "").trim()).filter(Boolean);
    if (!ids.length) return;
    const liveProducts = await fetchApprovedSupplierProducts(ids);
    const returnedIds = new Set(liveProducts.map(supplierProductId).filter(Boolean));
    const matchedCount = ids.filter(id => returnedIds.has(id)).length;
    if (matchedCount < Math.ceil(ids.length * 0.8)) {
      throw new Error("AlayhamCell filtered product feed was unexpectedly incomplete; no catalog changes were applied.");
    }

    const { calculateCatalogPrice } = await pricingCorePromise;
    plan = planApprovedCatalogPriceUpdate(stored.payload, liveProducts, calculateCatalogPrice);
    if (!plan.pendingChanged && !plan.finalChanged) return;

    if (plan.pendingChanged) {
      for (const item of plan.newlyPending) approvedCatalogPricePendingIds.add(String(item.id));
      await writeCatalogFile("approved", plan.pendingPayload, stored.sha);
      pendingWasPersisted = true;
      cacheApprovedCatalogPayload(plan.pendingPayload);
    }

    let expectedSha = stored.sha;
    if (pendingWasPersisted) {
      const pendingStored = await readCatalogFile("approved");
      expectedSha = pendingStored.sha;
    }

    if (plan.finalChanged) {
      await writeCatalogFile("approved", plan.finalPayload, expectedSha);
      for (const item of plan.finalPayload.products) {
        if (item.pricePending !== true) approvedCatalogPricePendingIds.delete(String(item.providerProductId || item.id));
      }
      cacheApprovedCatalogPayload(plan.finalPayload);
    } else if (pendingWasPersisted) {
      cacheApprovedCatalogPayload(plan.pendingPayload);
    }

    await notifyApprovedPriceChanges(plan, plan.finalChanged ? plan.finalPayload : plan.pendingPayload);
    console.log("ALAYHAM_APPROVED_PRICE_MONITOR", JSON.stringify({
      checked: ids.length,
      supplierRows: liveProducts.length,
      changed: plan.changes.length,
      recovered: plan.recovered.length,
      newlyPending: plan.newlyPending.length,
      remainingPending: (plan.finalChanged ? plan.finalPayload : plan.pendingPayload).products.filter(item => item.pricePending === true).length,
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

function startApprovedAlayhamPriceMonitor() {
  if (!APPROVED_CATALOG_MODE_ENABLED || !process.env.ALAYHAMCELL_API_TOKEN) {
    console.log("Approved AlayhamCell price monitor is disabled: approved catalog mode or supplier token is missing.");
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
  if (typeof approvedPriceMonitorInitialTimer.unref === "function") approvedPriceMonitorInitialTimer.unref();
  if (typeof approvedPriceMonitorTimer.unref === "function") approvedPriceMonitorTimer.unref();
}

// Supplier catalog reads/writes are expensive; automatic catalog sync is paused.
// Read-only supplier inspection remains available; all catalog writes are blocked.
const alayhamSyncIntervalMs = Math.max(12 * 60 * 60 * 1000, Number(process.env.ALAYHAMCELL_SYNC_INTERVAL_MS || 24 * 60 * 60 * 1000));
let alayhamSyncRunning = false;
let alayhamSyncTimer = null;
let alayhamCatalogState = null;
let alayhamCatalogStateLoading = null;

async function loadAlayhamCatalogState() {
  if (alayhamCatalogState) return alayhamCatalogState;
  if (alayhamCatalogStateLoading) return alayhamCatalogStateLoading;
  alayhamCatalogStateLoading = (async () => {
    const [stagingSnapshot, serviceSnapshot] = await Promise.all([
      db.collection("supplierCatalogStaging").where("provider", "==", "alayhamcell").get(),
      db.collection("services").where("provider", "==", "alayhamcell").get()
    ]);
    const stagingById = new Map(stagingSnapshot.docs.map(doc => [String(doc.get("providerProductId") || ""), { ref: doc.ref, data: doc.data() }]));
    const serviceById = new Map(serviceSnapshot.docs.map(doc => [String(doc.get("supplierProductId") || ""), { ref: doc.ref, data: doc.data() }]));
    alayhamCatalogState = { stagingById, serviceById };
    console.log("ALAYHAMCATALOG_STATE_LOADED " + JSON.stringify({ staging: stagingById.size, services: serviceById.size }));
    return alayhamCatalogState;
  })();
  try { return await alayhamCatalogStateLoading; }
  finally { alayhamCatalogStateLoading = null; }
}

function alayhamProductAvailable(item) {
  return item?.available === true || item?.available === 1 || item?.available === "1" || item?.available === "true";
}
function alayhamSafeServiceId(value) {
  return String(value).replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 120);
}
function alayhamProductParams(value) {
  return Array.isArray(value) ? value.map(v => String(v).trim()).filter(Boolean)
    : value && typeof value === "object" ? Object.keys(value).map(String) : [];
}
function alayhamValidQtyValues(value) {
  if (value == null || value === "") return true;
  if (Array.isArray(value)) return value.length > 0 && value.every(v => Number.isSafeInteger(Number(v)) && Number(v) >= 1 && Number(v) <= 100000000);
  if (typeof value === "object") {
    const min = Number(value.min ?? 1), max = Number(value.max ?? min);
    return Number.isSafeInteger(min) && Number.isSafeInteger(max) && min >= 1 && max >= min && max <= 100000000;
  }
  return true;
}
function alayhamImageUrl(item) {
  for (const candidate of [item?.imageUrl, item?.image_url, item?.image, item?.image_url_full, item?.photo_url, item?.icon_url, item?.category_img]) {
    if (typeof candidate === "string" && /^https?:\/\//i.test(candidate.trim())) return candidate.trim();
  }
  return "";
}
async function syncAlayhamcellCatalog() {
  if (CATALOG_OPERATIONS_PAUSED) return;
  if (alayhamSyncRunning || !db || !process.env.ALAYHAMCELL_API_TOKEN) return;
  // A second, server-managed pause protects against accidentally flipping the
  // code constant without explicitly authorizing catalog writes in Firestore.
  const control = await db.collection("adminSettings").doc("catalogControl").get();
  if (!control.exists || control.get("paused") !== false) {
    console.warn("AlayhamCell sync remains blocked: server-managed catalogControl.paused is not false.");
    return;
  }
  alayhamSyncRunning = true;
  const startedAt = Date.now();
  try {
    const response = await alayhamGet("/client/api/products");
    const products = Array.isArray(response) ? response
      : Array.isArray(response?.products) ? response.products
      : Array.isArray(response?.data) ? response.data
      : Array.isArray(response?.items) ? response.items : [];
    if (!products.length) throw new Error("Supplier returned an empty or unrecognized catalog; sync skipped.");
    const ids = products.map(item => item?.id == null ? "" : String(item.id).trim());
    if (ids.some(id => !id) || new Set(ids).size !== ids.length) throw new Error("Supplier catalog has missing or duplicate product IDs; sync skipped.");

    // One bounded settings read per explicit sync. Existing service prices are
    // never overwritten; new services receive the configured margin (20% default).
    const pricingSnapshot = await db.collection("adminSettings").doc("apiPricing").get();
    const pricingConfig = pricingSnapshot.exists ? pricingSnapshot.data() || {} : {};
    const configuredDefault = Number(pricingConfig.defaultMarkupPercent ?? 20);
    const defaultMarkupPercent = Number.isFinite(configuredDefault) && configuredDefault >= 0 && configuredDefault <= 500
      ? configuredDefault : 20;
    const serviceMarkupPercentages = pricingConfig.serviceMarkupPercentages && typeof pricingConfig.serviceMarkupPercentages === "object"
      ? pricingConfig.serviceMarkupPercentages : {};
    const state = await loadAlayhamCatalogState();
    const { stagingById, serviceById } = state;
    // A suspiciously truncated feed must never hide most of the live catalog.
    if (stagingById.size && products.length < Math.floor(stagingById.size * 0.8)) {
      throw new Error("Supplier catalog is unexpectedly smaller than the saved catalog; automatic availability changes were skipped for safety.");
    }

    const staging = db.collection("supplierCatalogStaging");
    const services = db.collection("services");
    const seenIds = new Set(ids);
    const now = admin.firestore.FieldValue.serverTimestamp();
    let staged = 0, created = 0, refreshed = 0, disabled = 0, reenabled = 0, missing = 0, noImage = 0, unchanged = 0;
    let batch = db.batch(), writes = 0;
    const commitIfFull = async () => {
      if (writes >= 150) {
        await batch.commit();
        batch = db.batch(); writes = 0;
        await new Promise(resolve => setTimeout(resolve, 250));
      }
    };
    const valuesDiffer = (previous, next) => JSON.stringify(previous ?? null) !== JSON.stringify(next ?? null);
    const queueStaging = async (ref, id, previous, patch) => {
      const changed = Object.entries(patch).some(([key, value]) => key !== "lastSupplierSyncAt" && valuesDiffer(previous?.data?.[key], value));
      if (!changed) { unchanged++; return; }
      const fields = { ...patch, lastSupplierSyncAt: now };
      batch.set(ref, fields, { merge: true });
      stagingById.set(id, { ref, data: { ...(previous?.data || {}), ...fields } });
      writes++; staged++;
      await commitIfFull();
    };

    for (const item of products) {
      const supplierId = String(item.id).trim();
      const safeId = alayhamSafeServiceId(supplierId);
      if (!safeId) continue;
      const available = alayhamProductAvailable(item);
      const imageUrl = alayhamImageUrl(item);
      const name = String(item.name || "منتج بدون اسم");
      const categoryName = String(item.category_name || item.categor_name || "غير مصنف");
      const productType = String(item.product_type || "").toLowerCase();
      const rawPrice = item.price == null ? "" : String(item.price).trim();
      const supplierPrice = Number(rawPrice);
      const priceIsValid = rawPrice !== "" && Number.isFinite(supplierPrice) && supplierPrice > 0 && supplierPrice <= 100000000;
      const validType = ["package", "amount", "specificpackage"].includes(productType);
      const qtyValues = item.qty_values ?? null;
      const orderable = available && validType && priceIsValid && alayhamValidQtyValues(qtyValues);
      const status = !available ? "supplier_unavailable" : !validType ? "unsupported_product_type" : !priceIsValid ? "invalid_supplier_price" : !alayhamValidQtyValues(qtyValues) ? "invalid_quantity_options" : "available";

      const stagingRef = staging.doc("alayhamcell-" + safeId);
      const stagingPatch = {
        provider: "alayhamcell", providerProductId: supplierId, name, categoryName,
        supplierPrice: rawPrice || null, supplierCurrency: "TRY", available: orderable,
        supplierAvailable: available, orderable, supplierStatus: status,
        productType: productType || null, parentId: item.parent_id == null ? null : String(item.parent_id),
        params: item.params ?? null, qtyValues,
        ...(imageUrl ? { supplierImageUrl: imageUrl } : {})
      };
      await queueStaging(stagingRef, supplierId, stagingById.get(supplierId), stagingPatch);

      const existing = serviceById.get(supplierId);
      if (existing) {
        const previous = existing.data;
        const wasAutoDisabled = previous.supplierAutoDisabled === true || previous.supplierUnavailable === true;
        const update = {
          name, category: categoryName, supplierPrice: rawPrice || previous.supplierPrice || null,
          supplierCurrency: "TRY", supplierProductType: productType || previous.supplierProductType || null,
          supplierParams: alayhamProductParams(item.params), supplierQtyValues: qtyValues,
          supplierAvailable: available, supplierUnavailable: !orderable, supplierOrderable: orderable,
          supplierStatus: status
        };
        if (imageUrl) update.imageUrl = imageUrl;
        if (!orderable) {
          if (previous.enabled === true) disabled++;
          update.enabled = false;
          update.supplierAutoDisabled = true;
        } else {
          // Supplier availability controls purchase eligibility; customer
          // visibility remains an independent admin decision via catalogVisible.
          if (previous.enabled !== true) reenabled++;
          update.enabled = true;
          update.supplierAutoDisabled = false;
        }
        const changed = Object.entries(update).some(([key, value]) => valuesDiffer(previous[key], value));
        if (changed) {
          update.supplierSyncedAt = now;
          update.updatedAt = now;
          if (imageUrl && valuesDiffer(previous.imageUrl, imageUrl)) update.imageSyncedAt = now;
          batch.set(existing.ref, update, { merge: true });
          existing.data = { ...previous, ...update };
          writes++; refreshed++;
          await commitIfFull();
        } else unchanged++;
        if (!imageUrl) noImage++;
        continue;
      }

      // Automatically publish new supplier products only when they are currently orderable.
      if (!orderable) continue;
      const serviceId = safeId;
      const serviceRef = services.doc(serviceId);
      const configuredOverride = serviceMarkupPercentages[serviceId] ?? serviceMarkupPercentages[supplierId];
      const overrideNumber = configuredOverride == null ? defaultMarkupPercent : Number(configuredOverride);
      const markupPercent = Number.isFinite(overrideNumber) && overrideNumber >= 0 && overrideNumber <= 500
        ? overrideNumber : defaultMarkupPercent;
      const customerPrice = Math.round(supplierPrice * (1 + markupPercent / 100) * 1000000) / 1000000;
      if (!Number.isFinite(customerPrice) || customerPrice <= 0 || customerPrice > 100000000) {
        console.warn("Skipping supplier product with invalid customer price after markup:", supplierId);
        continue;
      }
      const serviceData = {
        provider: "alayhamcell", supplierProductId: supplierId,
        supplierPrice: rawPrice, supplierCurrency: "TRY", supplierProductType: productType,
        supplierParams: alayhamProductParams(item.params), supplierQtyValues: qtyValues,
        supplierAvailable: true, supplierUnavailable: false, supplierOrderable: true,
        supplierStatus: "available", supplierAutoDisabled: false,
        name, category: categoryName, ...(imageUrl ? { imageUrl, imageSyncedAt: now } : {}),
        packageQuantity: 1, price: customerPrice, currency: "TRY",
        minimumOrderAmount: 0, serviceFee: 0, catalogVisible: false, enabled: true,
        fulfillment: "manual", estimatedTime: "بعد مراجعة الطلب يدوياً",
        refundPolicy: "يتم تنفيذ الطلب يدوياً بعد مراجعة الإدارة. لا يُخصم الرصيد نهائياً إلا بعد تأكيد إتمام الطلب.",
        createdAt: now, updatedAt: now, supplierSyncedAt: now
      };
      batch.set(serviceRef, serviceData, { merge: false });
      serviceById.set(supplierId, { ref: serviceRef, data: serviceData });
      writes++; created++;
      await commitIfFull();
      if (!imageUrl) noImage++;
    }

    // If a previously published supplier product disappears from a complete feed,
    // stop selling it until it returns in a later successful sync.
    for (const [supplierId, existing] of serviceById) {
      if (seenIds.has(supplierId) || existing.data.supplierUnavailable === true) continue;
      const update = {
        enabled: false, supplierAvailable: false, supplierUnavailable: true,
        supplierOrderable: false,
        supplierAutoDisabled: existing.data.enabled === true || existing.data.supplierAutoDisabled === true || existing.data.supplierUnavailable === true,
        supplierStatus: "missing_from_supplier_catalog",
        supplierSyncedAt: now, updatedAt: now
      };
      batch.set(existing.ref, update, { merge: true });
      existing.data = { ...existing.data, ...update };
      writes++; disabled++; missing++;
      await commitIfFull();
    }
    for (const [supplierId, existing] of stagingById) {
      if (seenIds.has(supplierId) || existing.data.available === false) continue;
      const update = { available: false, supplierAvailable: false, orderable: false, supplierStatus: "missing_from_supplier_catalog", lastSupplierSyncAt: now };
      batch.set(existing.ref, update, { merge: true });
      existing.data = { ...existing.data, ...update };
      writes++; missing++;
      await commitIfFull();
    }

    if (writes) await batch.commit();
    // Publish a durable customer-facing snapshot only after all service writes
    // have committed. Existing sale prices in serviceById are preserved.
    const publicCatalogMeta = await db.collection("system").doc("publicStoreCatalog").get();
    if (created > 0 || refreshed > 0 || disabled > 0 || reenabled > 0 || missing > 0 || !publicCatalogMeta.exists) {
      const publishedCount = await publishPublicServicesCatalog(
        [...serviceById.values()].map(entry => [entry.ref.id, entry.data])
      );
      console.log("PUBLIC_STOREFRONT_CATALOG_PUBLISHED " + JSON.stringify({ services: publishedCount }));
    }
    const summary = { total: products.length, staged, created, refreshed, disabled, reenabled, missing, unchanged, productsWithoutImages: noImage, durationMs: Date.now() - startedAt };
    await db.collection("system").doc("alayhamcellCatalogSync").set({
      status: "success", ...summary, lastSuccessAt: now, lastError: null
    }, { merge: true });
    console.log("ALAYHAMCELL_AUTOSYNC_OK " + JSON.stringify(summary));
  } catch (err) {
    // Discard in-memory state after a failed/partial batch so the next attempt
    // reloads the committed Firestore state before making availability decisions.
    alayhamCatalogState = null;
    console.error("ALAYHAMCELL_AUTOSYNC_FAILED:", err.stack || err.message);
    try {
      await db.collection("system").doc("alayhamcellCatalogSync").set({
        status: "error", lastAttemptAt: admin.firestore.FieldValue.serverTimestamp(),
        lastError: String(err.message || "Catalog sync failed").slice(0, 300)
      }, { merge: true });
    } catch (stateErr) { console.error("Could not persist AlayhamCell sync status:", stateErr.message); }
  } finally {
    alayhamSyncRunning = false;
  }
}
function startAutomaticAlayhamcellSync() {
  if (CATALOG_OPERATIONS_PAUSED) {
    console.warn("AlayhamCell automatic catalog sync is permanently paused by the services-cleanup safeguard.");
    return;
  }
  if (!db || !process.env.ALAYHAMCELL_API_TOKEN) {
    console.warn("AlayhamCell automatic catalog sync is disabled: Firebase or supplier API token is not configured.");
    return;
  }
  console.log("AlayhamCell automatic availability sync enabled. Interval: " + alayhamSyncIntervalMs + "ms.");
  // Do not trigger a full supplier catalog sync on every Render restart.
  // The administrator can still request a manual catalog refresh from the store.
  alayhamSyncTimer = setInterval(() => {
    syncAlayhamcellCatalog().catch(err => console.error("Scheduled AlayhamCell sync failed:", err.message));
  }, alayhamSyncIntervalMs);
}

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
const server = app.listen(port, "0.0.0.0", () => console.log("Health server listening on " + port));
startAutomaticAlayhamcellSync();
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
  if (!db) {
    console.warn("FIREBASE_SERVICE_ACCOUNT is missing or invalid; Firestore notifications are disabled.");
    return;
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
  if (alayhamSyncTimer) clearInterval(alayhamSyncTimer);
  if (alayhamOrderCheckTimer) clearInterval(alayhamOrderCheckTimer);
  if (approvedPriceMonitorTimer) clearInterval(approvedPriceMonitorTimer);
  if (approvedPriceMonitorInitialTimer) clearTimeout(approvedPriceMonitorInitialTimer);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 8000).unref();
}
process.once("SIGINT", () => shutdown("SIGINT"));
process.once("SIGTERM", () => shutdown("SIGTERM"));
