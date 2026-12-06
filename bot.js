const { Telegraf } = require("telegraf");
const express = require("express");
const crypto = require("crypto");
const zlib = require("zlib");
const { Input } = require("telegraf");
const admin = require("firebase-admin");

const token = process.env.TELEGRAM_BOT_TOKEN;
const chatId = process.env.TELEGRAM_CHAT_ID;
const serviceAccountText = process.env.FIREBASE_SERVICE_ACCOUNT;
// Reduce Firestore polling pressure: default 10 minutes, never less than 5 minutes.
const pollIntervalMs = Math.max(5 * 60 * 1000, Number(process.env.POLL_INTERVAL_MS || 10 * 60 * 1000));

let db = null;
if (serviceAccountText) {
  try {
    const serviceAccount = JSON.parse(serviceAccountText);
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

app.get("/", (_req, res) => res.status(200).send("Ibn Al Arab Store Telegram notifier is running."));
app.get("/health", (_req, res) => res.status(200).json({ ok: true, service: "ibnalarabstore-telegram", firebase: Boolean(db), telegram: Boolean(bot && chatId), alayhamcell: Boolean(process.env.ALAYHAMCELL_API_TOKEN) }));

const STORE_ORIGIN = "https://ibnalarabstore-d92cf.web.app";
const storeAdminReadLimits = new Map();

// Share one cached public catalog response across customer sessions instead of
// making every customer download thousands of Firestore documents independently.
const publicServicesCache = { expiresAt: 0, data: null, pending: null };
const PUBLIC_SERVICES_CACHE_MS = 10 * 60 * 1000;
const PUBLIC_SERVICE_FIELDS = [
  "name", "category", "description", "imageUrl", "catalogVisible",
  "packageQuantity", "price", "currency", "enabled", "allowCustomAmount",
  "minimumOrderAmount", "serviceFee", "estimatedTime", "refundPolicy",
  "provider", "supplierProductId", "supplierProductType", "supplierParams",
  "supplierQtyValues", "supplierAvailable", "supplierUnavailable",
  "supplierOrderable", "supplierStatus"
];
app.get("/api/store/services", async (_req, res) => {
  res.setHeader("Access-Control-Allow-Origin", STORE_ORIGIN);
  res.setHeader("Vary", "Origin");
  res.setHeader("Cache-Control", "public, max-age=60");
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  try {
    if (publicServicesCache.data && Date.now() < publicServicesCache.expiresAt) {
      return res.status(200).json({ ok: true, data: publicServicesCache.data, cached: true });
    }
    if (!publicServicesCache.pending) {
      publicServicesCache.pending = (async () => {
        const snapshot = await db.collection("services").get();
        return snapshot.docs.map(item => {
          const source = item.data();
          const safe = { id: item.id };
          for (const field of PUBLIC_SERVICE_FIELDS) {
            if (source[field] !== undefined) safe[field] = source[field];
          }
          return safe;
        });
      })();
    }
    const data = await publicServicesCache.pending;
    publicServicesCache.data = data;
    publicServicesCache.expiresAt = Date.now() + PUBLIC_SERVICES_CACHE_MS;
    return res.status(200).json({ ok: true, data, cached: false });
  } catch (err) {
    console.error("Public storefront catalog read failed:", err.code || err.message);
    return res.status(503).json({ ok: false, error: "تعذر تحميل كتالوج الخدمات مؤقتاً. حاول بعد قليل." });
  } finally {
    publicServicesCache.pending = null;
  }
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
    console.warn("Store administrator authentication failed:", err.code || err.name || "Error");
    return res.status(401).json({ ok: false, error: "Authentication failed." });
  }
}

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
  const value = String(process.env.ALAYHAMCELL_CURRENCY || "").trim().toUpperCase();
  return ["TRY", "USD", "SYP"].includes(value) ? value : "";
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
    const bodyText = await response.text();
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

function handleAlayhamError(res, err) {
  const status = Number(err.statusCode) || (err.name === "AbortError" ? 504 : 502);
  console.error("AlayhamCell read request failed:", status, err.name || "Error");
  return res.status(status).json({
    ok: false,
    error: err.name === "AbortError" ? "انتهت مهلة الاتصال بمورّد AlayhamCell." : String(err.message || "تعذر الاتصال بمورّد AlayhamCell.").slice(0, 180)
  });
}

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
    const currency = alayhamCurrency() || profile?.currency || profile?.currency_code || "";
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

/*
 * Read-only AlayhamCell catalog audit.
 * Returns product-type counts and a few supplier-field samples for safe mapping.
 * Never creates services, sends supplier orders, or changes customer balances.
 */
app.get("/api/alayhamcell/catalog-audit", requireStoreAdmin, async (_req, res) => {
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
  if (!chatId || String(ctx.chat?.id) !== String(chatId)) {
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
    "walletTransactions", "settings", "announcements", "adminInbox",
    "publicStats", "depositLocks", "telegramBotState"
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

if (bot) {
  bot.command("storeaudit", async (ctx) => {
    if (!(await requireAdminChat(ctx))) return;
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
      await ctx.reply(lines.join("\\n"));
    } catch (err) {
      console.error("Store audit failed:", err.stack || err.message);
      await ctx.reply("فشل الجرد: " + String(err.code || err.message).slice(0, 300));
    }
  });

  bot.command("storeusers", async (ctx) => {
    if (!(await requireAdminChat(ctx))) return;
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
      const message = lines.join("\\n");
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
async function sendAdminMessage(message) {
  if (!chatId || !bot) throw new Error("Telegram token or chat ID is not configured.");
  await bot.telegram.sendMessage(chatId, message, { parse_mode: "HTML", disable_web_page_preview: true });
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
// Poll supplier availability frequently, while caching Firestore catalog snapshots
// in memory so each poll does not reread all 6k+ catalog documents.
const alayhamSyncIntervalMs = Math.max(5 * 60 * 1000, Number(process.env.ALAYHAMCELL_SYNC_INTERVAL_MS || 10 * 60 * 1000));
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
  if (alayhamSyncRunning || !db || !process.env.ALAYHAMCELL_API_TOKEN) return;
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
          if (previous.enabled === true) {
            disabled++;
            update.enabled = false;
            update.supplierAutoDisabled = true;
          } else {
            // Preserve an administrator's pre-existing manual disable.
            update.supplierAutoDisabled = wasAutoDisabled;
          }
        } else if (wasAutoDisabled) {
          // Re-read only this returning service to honor a manual admin override
          // made after the in-memory catalog snapshot was loaded.
          const latest = await existing.ref.get();
          const latestData = latest.exists ? latest.data() : null;
          if (latestData && (latestData.supplierAutoDisabled === true || latestData.supplierUnavailable === true)) {
            update.enabled = true;
            update.supplierAutoDisabled = false;
            reenabled++;
          } else if (!latestData) {
            serviceById.delete(supplierId);
            continue;
          } else {
            update.supplierAutoDisabled = false;
          }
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
      const serviceData = {
        provider: "alayhamcell", supplierProductId: supplierId,
        supplierPrice: rawPrice, supplierCurrency: "TRY", supplierProductType: productType,
        supplierParams: alayhamProductParams(item.params), supplierQtyValues: qtyValues,
        supplierAvailable: true, supplierUnavailable: false, supplierOrderable: true,
        supplierStatus: "available", supplierAutoDisabled: false,
        name, category: categoryName, ...(imageUrl ? { imageUrl, imageSyncedAt: now } : {}),
        packageQuantity: 1, price: supplierPrice, currency: "TRY",
        minimumOrderAmount: 0, serviceFee: 0, catalogVisible: true, enabled: true,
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
    const summary = { total: products.length, staged, created, refreshed, disabled, reenabled, missing, unchanged, productsWithoutImages: noImage, durationMs: Date.now() - startedAt };
    if (created > 0 || disabled > 0 || reenabled > 0 || missing > 0) {
      publicServicesCache.expiresAt = 0;
      publicServicesCache.data = null;
    }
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
  if (!db || !process.env.ALAYHAMCELL_API_TOKEN) {
    console.warn("AlayhamCell automatic catalog sync is disabled: Firebase or supplier API token is not configured.");
    return;
  }
  console.log("AlayhamCell automatic availability sync enabled. Interval: " + alayhamSyncIntervalMs + "ms.");
  // Refresh availability shortly after startup, then keep polling on a safe cadence.
  const initialSync = setTimeout(() => {
    syncAlayhamcellCatalog().catch(err => console.error("Initial AlayhamCell sync failed:", err.message));
  }, 30000);
  if (typeof initialSync.unref === "function") initialSync.unref();
  alayhamSyncTimer = setInterval(() => {
    syncAlayhamcellCatalog().catch(err => console.error("Scheduled AlayhamCell sync failed:", err.message));
  }, alayhamSyncIntervalMs);
}

const port = Number(process.env.PORT || 10000);
const server = app.listen(port, "0.0.0.0", () => console.log("Health server listening on " + port));
startAutomaticAlayhamcellSync();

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
  const configuredUrl = process.env.RENDER_EXTERNAL_URL || "https://ibnalarabstore-telegram.onrender.com";
  const publicUrl = configuredUrl.endsWith("/") ? configuredUrl.slice(0, -1) : configuredUrl;
  const webhookSecret = crypto.createHash("sha256").update(token).digest("hex");
  const webhookPath = "/telegram-webhook/" + webhookSecret;
  const webhookUrl = publicUrl + webhookPath;
  await bot.telegram.setWebhook(webhookUrl, {
    secret_token: webhookSecret,
    allowed_updates: ["message", "callback_query"]
  });
  const webhookInfo = await bot.telegram.getWebhookInfo();
  if (webhookInfo.url !== webhookUrl) throw new Error("Telegram webhook URL verification failed.");
  console.log("Telegram webhook registered and verified: " + publicUrl + webhookPath);
  console.log("Telegram bot started in webhook mode (long polling disabled).");
  if (!db) {
    console.warn("FIREBASE_SERVICE_ACCOUNT is missing or invalid; Firestore notifications are disabled.");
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
      await Promise.all(collections.map(item => initializeCursor(item.name)));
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
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 8000).unref();
}
process.once("SIGINT", () => shutdown("SIGINT"));
process.once("SIGTERM", () => shutdown("SIGTERM"));
