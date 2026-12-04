const { Telegraf } = require("telegraf");
const express = require("express");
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
  } catch (err) {
    console.error("Firebase credentials are missing or invalid:", err.message);
  }
}
const bot = token ? new Telegraf(token) : null;
const app = express();

app.get("/", (_req, res) => res.status(200).send("Ibn Al Arab Store Telegram notifier is running."));
app.get("/health", (_req, res) => res.status(200).json({ ok: true, service: "ibnalarabstore-telegram" }));

if (bot) {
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
function makeMessage(data, documentId, kind) {
  const id = escapeHtml(data.displayId || documentId);
  if (kind === "deposit") {
    return [
      "💰 <b>طلب إيداع جديد</b>",
      "رقم الطلب: <code>" + id + "</code>",
      "المبلغ: <b>" + formatMoney(data.amount, data.currency) + "</b>",
      "الطريقة: " + escapeHtml(data.method || "—"),
      "مرجع التحويل: " + escapeHtml(data.reference || "—"),
      "معرّف العميل: <code>" + escapeHtml(data.userId || "—") + "</code>"
    ].join("\n");
  }
  return [
    "📦 <b>طلب شحن جديد</b>",
    "رقم الطلب: <code>" + id + "</code>",
    "الخدمة: " + escapeHtml(data.serviceName || "—"),
    "المبلغ: <b>" + formatMoney(data.amount, data.currency) + "</b>",
    "الكمية: " + escapeHtml(data.quantity ?? "—"),
    "الوجهة / الحساب: " + escapeHtml(data.target || "—"),
    "العميل: " + escapeHtml(data.customerName || data.customerEmail || data.userId || "—")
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
    const latest = await db.collection(collectionName)
      .orderBy("createdAt", "desc")
      .orderBy(admin.firestore.FieldPath.documentId(), "desc")
      .limit(1)
      .get();
    const last = latest.docs[0];
    await stateRef.create({
      lastCreatedAt: last?.data().createdAt || admin.firestore.Timestamp.fromMillis(0),
      lastDocumentId: last?.id || "",
      initializedAt: admin.firestore.FieldValue.serverTimestamp()
    });
    console.log("Initialized notification cursor for " + collectionName + "; existing requests will not be replayed.");
  }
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

  if (cursorTime) query = query.startAfter(cursorTime, cursorId);
  const snapshot = await query.get();

  for (const doc of snapshot.docs) {
    const data = doc.data();
    await sendAdminMessage(makeMessage(data, doc.id, kind));
    await stateRef.set({
      lastCreatedAt: data.createdAt || admin.firestore.Timestamp.now(),
      lastDocumentId: doc.id,
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    }, { merge: true });
  }
}

async function pollNewRequests() {
  if (polling || !chatId) return;
  polling = true;
  try {
    for (const item of collections) {
      await processCollection(item.name, item.kind);
    }
  } catch (err) {
    console.error("Notification polling failed:", err.message);
  } finally {
    polling = false;
  }
}

if (bot) bot.catch(err => console.error("Telegram bot error:", err.message));
const port = Number(process.env.PORT || 10000);
const server = app.listen(port, "0.0.0.0", () => console.log("Health server listening on " + port));

async function start() {
  if (!bot) {
    console.warn("TELEGRAM_BOT_TOKEN is not configured yet; health endpoint is active, but Telegram bot is waiting for its token.");
    return;
  }
  await bot.launch();
  console.log("Telegram bot started.");
  if (!db) {
    console.warn("FIREBASE_SERVICE_ACCOUNT is not configured or invalid; /start and /id work, but Firestore notifications are waiting.");
    return;
  }
  if (!chatId) {
    console.warn("TELEGRAM_CHAT_ID is missing. Send /start to the bot, then configure the ID in the service environment.");
    return;
  }
  await Promise.all(collections.map(item => initializeCursor(item.name)));
  await pollNewRequests();
  pollTimer = setInterval(pollNewRequests, pollIntervalMs);
}
start().catch(err => {
  console.error("Startup failed:", err);
  process.exit(1);
});

async function shutdown(signal) {
  console.log("Received " + signal + ", shutting down.");
  if (pollTimer) clearInterval(pollTimer);
  if (bot) bot.stop(signal);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 8000).unref();
}
process.once("SIGINT", () => shutdown("SIGINT"));
process.once("SIGTERM", () => shutdown("SIGTERM"));
