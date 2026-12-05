const { Telegraf } = require("telegraf");
const express = require("express");
const crypto = require("crypto");
const zlib = require("zlib");
const { Input } = require("telegraf");
const admin = require("firebase-admin");

const token = process.env.TELEGRAM_BOT_TOKEN;
const chatId = process.env.TELEGRAM_CHAT_ID;
const serviceAccountText = process.env.FIREBASE_SERVICE_ACCOUNT;
const pollIntervalMs = Math.max(5000, Number(process.env.POLL_INTERVAL_MS || 15000));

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
app.get("/health", (_req, res) => res.status(200).json({ ok: true, service: "ibnalarabstore-telegram", firebase: Boolean(db), telegram: Boolean(bot && chatId) }));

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

  bot.command("storecleanup", async (ctx) => {
    if (!(await requireAdminChat(ctx))) return;
    if (!db) return ctx.reply("Firebase غير متصل؛ لم يتم حذف أي بيانات.");

    const adminUid = "MSch8kbQtcbJd8bZwZUyMqIahcs2";
    const customerUids = [
      "reF5bZWj3leQk5UPA9ly9EZnS2i1",
      "vipt0hFLb1S2viebRiFqArTzWCE2"
    ];

    try {
      const userRefs = customerUids.map(uid => db.collection("users").doc(uid));
      const [adminSnap, customerSnaps, authUsers] = await Promise.all([
        db.collection("users").doc(adminUid).get(),
        Promise.all(userRefs.map(ref => ref.get())),
        collectAuthUsers()
      ]);

      if (!adminSnap.exists || String(adminSnap.data().role || "").toLowerCase() !== "admin") {
        throw new Error("ADMIN_GUARD_FAILED: حساب المدير المحدد غير موجود أو لم يعد يحمل role=admin.");
      }
      if (customerSnaps.some((snap, i) => !snap.exists || String(snap.data().role || "").toLowerCase() !== "customer" || snap.id === adminUid)) {
        throw new Error("CUSTOMER_GUARD_FAILED: أحد حسابَي العميل تغيّر أو لم يعد مطابقاً؛ أوقفنا الحذف.");
      }
      const firestoreUsers = await db.collection("users").get();
      const expected = new Set([adminUid, ...customerUids]);
      if (firestoreUsers.size !== expected.size || firestoreUsers.docs.some(doc => !expected.has(doc.id))) {
        throw new Error("USER_SET_CHANGED: تغيّرت قائمة المستخدمين منذ الفحص؛ أوقفنا الحذف لحماية الحسابات الجديدة.");
      }
      const authSet = new Set(authUsers.map(user => user.uid));
      if (customerUids.some(uid => !authSet.has(uid)) || !authSet.has(adminUid)) {
        throw new Error("AUTH_GUARD_FAILED: لم نعثر على تطابق Auth كامل؛ أوقفنا الحذف.");
      }

      await ctx.reply("بدأ التنظيف للحسابين المحددين فقط. سيتم الاحتفاظ بحساب المدير والخدمات والإعدادات والكتالوج.");
      const relatedCollections = ["orders", "depositRequests", "walletTransactions", "adminInbox"];
      const deleted = { users: 0, wallets: 0, orders: 0, depositRequests: 0, walletTransactions: 0, adminInbox: 0, depositLocks: 0, authUsers: 0, userSubcollections: 0 };

      for (const uid of customerUids) {
        const userRef = db.collection("users").doc(uid);
        const childCollections = await userRef.listCollections();
        for (const child of childCollections) {
          const childSnap = await child.get();
          for (const childDoc of childSnap.docs) {
            await db.recursiveDelete(childDoc.ref);
            deleted.userSubcollections++;
          }
        }
      }

      for (const name of relatedCollections) {
        const refs = new Map();
        for (const uid of customerUids) {
          for (const field of ["userId", "uid", "customerId"]) {
            const snap = await db.collection(name).where(field, "==", uid).get();
            for (const doc of snap.docs) refs.set(doc.ref.path, doc.ref);
          }
        }
        for (const ref of refs.values()) {
          await db.recursiveDelete(ref);
          deleted[name]++;
        }
      }

      for (const uid of customerUids) {
        const walletRef = db.collection("wallets").doc(uid);
        const walletSnap = await walletRef.get();
        if (walletSnap.exists) {
          await db.recursiveDelete(walletRef);
          deleted.wallets++;
        }
        const lockRef = db.collection("depositLocks").doc(uid);
        const lockSnap = await lockRef.get();
        if (lockSnap.exists) {
          await db.recursiveDelete(lockRef);
          deleted.depositLocks++;
        }
      }

      for (const uid of customerUids) {
        await db.recursiveDelete(db.collection("users").doc(uid));
        deleted.users++;
      }
      for (const uid of customerUids) {
        await admin.auth().deleteUser(uid);
        deleted.authUsers++;
      }

      const [remainingUsers, remainingAuth, remainingOrders, remainingDeposits, remainingWallets, remainingTransactions] = await Promise.all([
        db.collection("users").get(),
        collectAuthUsers(),
        db.collection("orders").get(),
        db.collection("depositRequests").get(),
        db.collection("wallets").get(),
        db.collection("walletTransactions").get()
      ]);
      const adminStillPresent = remainingUsers.docs.some(doc => doc.id === adminUid && String(doc.data().role || "").toLowerCase() === "admin");
      const customersRemain = customerUids.some(uid => remainingUsers.docs.some(doc => doc.id === uid) || remainingAuth.some(user => user.uid === uid));
      console.log("STORE_CLEANUP_COMPLETE: " + JSON.stringify({ deleted, remaining: { users: remainingUsers.size, authUsers: remainingAuth.length, orders: remainingOrders.size, depositRequests: remainingDeposits.size, wallets: remainingWallets.size, walletTransactions: remainingTransactions.size }, adminStillPresent, customersRemain }));
      await ctx.reply(
        "اكتمل تنفيذ التنظيف.\\n" +
        "حساب المدير محفوظ: " + (adminStillPresent ? "نعم" : "تحذير") + "\\n" +
        "حسابا العميل باقيان: " + (customersRemain ? "نعم — يلزم فحص" : "لا") + "\\n" +
        "المستخدمون المتبقون في Firestore: " + remainingUsers.size + "\\n" +
        "مستخدمو Firebase Auth المتبقون: " + remainingAuth.length + "\\n" +
        "طلبات الشحن المتبقية: " + remainingOrders.size + "\\n" +
        "طلبات الإيداع المتبقية: " + remainingDeposits.size + "\\n" +
        "المحافظ المتبقية: " + remainingWallets.size + "\\n" +
        "حركات المحفظة المتبقية: " + remainingTransactions.size + "\\n" +
        "تفاصيل الحذف: " + JSON.stringify(deleted) + "\\n" +
        "لم يتم حذف services أو settings أو announcements أو publicStats أو telegramBotState."
      );
    } catch (err) {
      console.error("Store cleanup failed:", err.stack || err.message);
      await ctx.reply("توقف التنظيف أو فشل: " + String(err.code || err.message).slice(0, 500) + ". راجع سجلات Render قبل إعادة المحاولة؛ قد تكون بعض الخطوات السابقة قد اكتملت.");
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
    await processPendingDeposits();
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
const port = Number(process.env.PORT || 10000);
const server = app.listen(port, "0.0.0.0", () => console.log("Health server listening on " + port));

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
  await Promise.all(collections.map(item => initializeCursor(item.name)));
  await pollNewRequests();
  pollTimer = setInterval(pollNewRequests, pollIntervalMs);
}

start().catch(err => {
  console.error("Startup failed:", err.stack || err);
  process.exit(1);
});

async function shutdown(signal) {
  console.log("Received " + signal + ", shutting down.");
  if (pollTimer) clearInterval(pollTimer);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 8000).unref();
}
process.once("SIGINT", () => shutdown("SIGINT"));
process.once("SIGTERM", () => shutdown("SIGTERM"));
