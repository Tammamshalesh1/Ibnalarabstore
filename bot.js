const { Telegraf } = require("telegraf");
const express = require("express");
const admin = require("firebase-admin");

const token = process.env.TELEGRAM_BOT_TOKEN;
const chatId = process.env.TELEGRAM_CHAT_ID;
const serviceAccountText = process.env.FIREBASE_SERVICE_ACCOUNT;

if (!token) throw new Error("Missing TELEGRAM_BOT_TOKEN environment variable.");
if (!serviceAccountText) throw new Error("Missing FIREBASE_SERVICE_ACCOUNT environment variable.");

let serviceAccount;
try { serviceAccount = JSON.parse(serviceAccountText); }
catch { throw new Error("FIREBASE_SERVICE_ACCOUNT must contain valid service-account JSON."); }

admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });
const db = admin.firestore();
const bot = new Telegraf(token);
const app = express();

app.get("/", (_req, res) => res.status(200).send("Ibn Al Arab Store Telegram notifier is running."));
app.get("/health", (_req, res) => res.status(200).json({ ok: true, service: "ibnalarabstore-telegram" }));

bot.start(async (ctx) => {
  await ctx.reply("أهلاً بك في بوت إشعارات ابن العرب ستور. البوت مخصص لإشعارات الإدارة فقط.");
  await ctx.reply("رقم المحادثة الخاص بك (Chat ID): " + ctx.chat.id + "\nأضِفه في Render ضمن المتغير TELEGRAM_CHAT_ID حتى تصلك إشعارات الإيداع وطلبات الشحن.");
});
bot.command("id", async (ctx) => ctx.reply("Chat ID: " + ctx.chat.id));
bot.help(async (ctx) => ctx.reply("هذا البوت يرسل إشعارات الإدارة عند وصول طلب إيداع جديد أو طلب شحن جديد. لمعرفة رقم المحادثة أرسل /id."));

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"]/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]));
}
function formatMoney(amount, currency) {
  const n = Number(amount);
  return (Number.isFinite(n) ? n.toLocaleString("en-US", { maximumFractionDigits: 2 }) : "—") + " " + escapeHtml(currency || "");
}
async function sendAdminMessage(text) {
  if (!chatId) {
    console.error("TELEGRAM_CHAT_ID is not set; use /id in the bot and add it to Render.");
    return;
  }
  await bot.telegram.sendMessage(chatId, text, { parse_mode: "HTML", disable_web_page_preview: true });
}
function watchNewDocuments(collectionName, kind) {
  let firstSnapshot = true;
  return db.collection(collectionName).onSnapshot(snapshot => {
    if (firstSnapshot) {
      firstSnapshot = false;
      return; // Do not send old requests again after a service restart.
    }
    for (const change of snapshot.docChanges()) {
      if (change.type !== "added") continue;
      const data = change.doc.data();
      if (data.status !== "pending") continue;
      const id = escapeHtml(data.displayId || change.doc.id);
      let message;
      if (kind === "deposit") {
        message = [
          "💰 <b>طلب إيداع جديد</b>",
          "رقم الطلب: <code>" + id + "</code>",
          "المبلغ: <b>" + formatMoney(data.amount, data.currency) + "</b>",
          "الطريقة: " + escapeHtml(data.method || "—"),
          "مرجع التحويل: " + escapeHtml(data.reference || "—"),
          "معرّف العميل: <code>" + escapeHtml(data.userId || "—") + "</code>"
        ].join("\n");
      } else {
        message = [
          "📦 <b>طلب شحن جديد</b>",
          "رقم الطلب: <code>" + id + "</code>",
          "الخدمة: " + escapeHtml(data.serviceName || "—"),
          "المبلغ: <b>" + formatMoney(data.amount, data.currency) + "</b>",
          "الكمية: " + escapeHtml(data.quantity ?? "—"),
          "الوجهة / الحساب: " + escapeHtml(data.target || "—"),
          "العميل: " + escapeHtml(data.customerName || data.customerEmail || data.userId || "—")
        ].join("\n");
      }
      sendAdminMessage(message).catch(err => console.error("Telegram delivery failed:", err.message));
    }
  }, err => console.error("Firestore listener failed for " + collectionName + ":", err.message));
}

bot.catch(err => console.error("Telegram bot error:", err.message));
const port = Number(process.env.PORT || 10000);
const server = app.listen(port, "0.0.0.0", () => console.log("Health server listening on " + port));

let stopDeposit = null;
let stopOrders = null;
async function start() {
  await bot.launch();
  console.log("Telegram bot started.");
  stopDeposit = watchNewDocuments("depositRequests", "deposit");
  stopOrders = watchNewDocuments("orders", "order");
}
start().catch(err => {
  console.error("Startup failed:", err);
  process.exit(1);
});

async function shutdown(signal) {
  console.log("Received " + signal + ", shutting down.");
  if (stopDeposit) stopDeposit();
  if (stopOrders) stopOrders();
  bot.stop(signal);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 8000).unref();
}
process.once("SIGINT", () => shutdown("SIGINT"));
process.once("SIGTERM", () => shutdown("SIGTERM"));
