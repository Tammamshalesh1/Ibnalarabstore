const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { createSendPushToAll } = require("../push-notification-core.cjs");

function makeHarness({ docs = [], response, createError } = {}) {
  const sent = [];
  const deleted = [];
  let markerDeleted = false;
  const eventRef = {
    async create(value) { if (createError) throw createError; sent.push({ marker: value }); },
    async delete() { markerDeleted = true; }
  };
  const db = {
    collection(name) { assert.equal(name, "pushNotificationEvents"); return { doc() { return eventRef; } }; },
    collectionGroup(name) { assert.equal(name, "pushTokens"); return { async get() { return { docs }; } }; },
    batch() { const pending = []; return { delete(ref) { pending.push(ref); }, async commit() { deleted.push(...pending); } }; }
  };
  const admin = {
    firestore: { FieldValue: { serverTimestamp: () => "SERVER_TIME" } },
    messaging: () => ({ async sendEachForMulticast(message) { sent.push({ message }); return response || { successCount: message.tokens.length, failureCount: 0, responses: message.tokens.map(() => ({ success: true })) }; } })
  };
  return { send: createSendPushToAll({ db, admin }), sent, deleted, get markerDeleted() { return markerDeleted; } };
}

const token = char => char.repeat(120);
const tokenDoc = (value, id) => ({ ref: { id }, get(key) { return key === "token" ? value : undefined; } });

test("broadcast sends one FCM notification per unique opted-in token", async () => {
  const h = makeHarness({ docs: [tokenDoc(token("a"), "a1"), tokenDoc(token("a"), "a2"), tokenDoc(token("b"), "b1"), tokenDoc("short", "bad")] });
  const result = await h.send({ title: "رسالة مباشرة", body: "اختبار", kind: "announcement" }, "announcement:test-1");
  assert.deepEqual(result, { sent: 2, failed: 0, devices: 2 });
  const call = h.sent.find(item => item.message)?.message;
  assert.deepEqual(call.tokens, [token("a"), token("b")]);
  assert.equal(call.data.title, "رسالة مباشرة");
  assert.equal(call.data.body, "اختبار");
  assert.equal(call.data.kind, "announcement");
});

test("broadcast preserves the full supported direct-message length", async () => {
  const h = makeHarness({ docs: [tokenDoc(token("z"), "z1")] });
  const body = "x".repeat(1200);
  await h.send({ body }, "announcement:long-message");
  assert.equal(h.sent.find(item => item.message).message.data.body, body);
});

test("broadcast removes invalid registrations and keeps successful delivery", async () => {
  const h = makeHarness({
    docs: [tokenDoc(token("a"), "stale"), tokenDoc(token("b"), "valid")],
    response: { successCount: 1, failureCount: 1, responses: [
      { success: false, error: { code: "messaging/registration-token-not-registered" } }, { success: true }
    ] }
  });
  const result = await h.send({ body: "hello" }, "announcement:test-2");
  assert.equal(result.sent, 1);
  assert.equal(result.failed, 1);
  assert.deepEqual(h.deleted.map(ref => ref.id), ["stale"]);
});

test("broadcast with no subscribed devices releases its retry marker", async () => {
  const h = makeHarness({ docs: [] });
  const result = await h.send({ body: "hello" }, "announcement:test-3");
  assert.equal(result.noTokens, true);
  assert.equal(h.markerDeleted, true);
});

test("broadcast is idempotent when the same event is retried", async () => {
  const duplicate = Object.assign(new Error("already exists"), { code: 6 });
  const h = makeHarness({ docs: [tokenDoc(token("a"), "a")], createError: duplicate });
  const result = await h.send({ body: "hello" }, "announcement:test-4");
  assert.equal(result.duplicate, true);
  assert.equal(h.sent.some(item => item.message), false);
});

test("store UI calls the authenticated push endpoints after persisting each message", () => {
  const app = fs.readFileSync(require.resolve("../platform/src/App.tsx"), "utf8");
  assert.ok(app.includes('sendNotificationEvent(user!, "announcement", { announcementId: announcementRef.id })'));
  assert.ok(app.includes('sendNotificationEvent(user!, "direct-message", { userId: directMessageUserId, notificationId: notificationRef.id })'));
  assert.ok(app.includes("createdBy: user!.uid"));
  const backend = fs.readFileSync(require.resolve("../bot.js"), "utf8");
  assert.ok(backend.includes('app.post("/api/notifications/direct-message"'));
  assert.ok(backend.includes('app.post("/api/notifications/announcement"'));
  assert.ok(backend.includes("verifyNotificationEventToken(req)"));
  const routes = fs.readFileSync(require.resolve("../admin-message-notification-routes.cjs"), "utf8");
  assert.ok(routes.includes("sendPushToUser(userId"));
  assert.ok(routes.includes("sendPushToAll({"));
  const broadcaster = fs.readFileSync(require.resolve("../push-notification-core.cjs"), "utf8");
  assert.ok(broadcaster.includes('db.collectionGroup("pushTokens")'));
  assert.ok(broadcaster.includes("slice(0, 1200)"));
  assert.ok(backend.includes("sendPushToAll"));
  assert.ok(app.includes("registration.showNotification(title"));
  const worker = fs.readFileSync(require.resolve("../platform/public/firebase-messaging-sw.js"), "utf8");
  assert.ok(worker.includes("messaging.onBackgroundMessage"));
  assert.ok(worker.includes("self.registration.showNotification"));
});
