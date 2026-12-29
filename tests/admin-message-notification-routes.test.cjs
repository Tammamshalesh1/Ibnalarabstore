const test = require("node:test");
const assert = require("node:assert/strict");
const { createAdminMessageHandlers } = require("../admin-message-notification-routes.cjs");
const OWNER_ADMIN_UID = "MSch8kbQtcbJd8bZwZUyMqIahcs2";

function harness({ role = "Admin", customerRole = "customer", notification, announcement, now = Date.now() } = {}) {
  const calls = [];
  const profiles = new Map([[OWNER_ADMIN_UID, { role }], ["admin-1", { role }], ["customer-1", { role: customerRole }]]);
  const snap = value => ({ exists: value !== undefined, data: () => value, get: key => value?.[key] });
  const db = { collection(name) { return { doc(id) {
    if (name === "users") return {
      async get() { return snap(profiles.get(id)); },
      collection(sub) { assert.equal(sub, "notifications"); return { doc(notificationId) { return { async get() { return snap(id === "customer-1" && notificationId === "note-1" ? notification : undefined); } }; } }; }
    };
    if (name === "announcements") return { async get() { return snap(id === "announce-1" ? announcement : undefined); } };
    throw new Error("Unexpected collection " + name);
  } }; } };
  const handlers = createAdminMessageHandlers({
    db,
    now: () => now,
    ownerAdminUid: OWNER_ADMIN_UID,
    verifyNotificationEventToken: async req => req.decoded || { uid: OWNER_ADMIN_UID },
    sendPushToUser: async (...args) => { calls.push(["user", ...args]); return { sent: 1, devices: 1 }; },
    sendPushToAll: async (...args) => { calls.push(["all", ...args]); return { sent: 4, failed: 0, devices: 4 }; }
  });
  const response = () => ({ statusCode: 200, body: null, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } });
  return { handlers, calls, response };
}

const recent = () => new Date(Date.now() - 1000);

test("direct-message route pushes only to the selected customer after admin and ownership checks", async () => {
  const h = harness({ notification: { kind: "direct", createdBy: OWNER_ADMIN_UID, message: "رسالة خاصة", createdAt: recent() } });
  const res = h.response();
  await h.handlers.directMessage({ body: { userId: "customer-1", notificationId: "note-1" } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.sent, 1);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0][0], "user");
  assert.equal(h.calls[0][1], "customer-1");
  assert.equal(h.calls[0][2].body, "رسالة خاصة");
});

test("direct-message route rejects non-admin senders and forged sender metadata", async () => {
  const h = harness({ notification: { kind: "direct", createdBy: "someone-else", message: "no", createdAt: recent() } });
  const denied = h.response();
  await h.handlers.directMessage({ decoded: { uid: "customer-1" }, body: { userId: "customer-1", notificationId: "note-1" } }, denied);
  assert.equal(denied.statusCode, 403);
  const otherAdmin = h.response();
  await h.handlers.directMessage({ decoded: { uid: "admin-1" }, body: { userId: "customer-1", notificationId: "note-1" } }, otherAdmin);
  assert.equal(otherAdmin.statusCode, 403);
  const forged = h.response();
  await h.handlers.directMessage({ body: { userId: "customer-1", notificationId: "note-1" } }, forged);
  assert.equal(forged.statusCode, 403);
  assert.equal(h.calls.length, 0);
});

test("direct-message route rejects stale messages and non-customer targets", async () => {
  const stale = harness({ notification: { kind: "direct", createdBy: OWNER_ADMIN_UID, message: "old", createdAt: new Date(Date.now() - 16 * 60 * 1000) } });
  const staleRes = stale.response();
  await stale.handlers.directMessage({ body: { userId: "customer-1", notificationId: "note-1" } }, staleRes);
  assert.equal(staleRes.statusCode, 403);
  const notCustomer = harness({ customerRole: "admin", notification: { kind: "direct", createdBy: OWNER_ADMIN_UID, message: "x", createdAt: recent() } });
  const roleRes = notCustomer.response();
  await notCustomer.handlers.directMessage({ body: { userId: "customer-1", notificationId: "note-1" } }, roleRes);
  assert.equal(roleRes.statusCode, 404);
});

test("announcement route broadcasts only an authenticated admin's recent announcement", async () => {
  const h = harness({ announcement: { createdBy: OWNER_ADMIN_UID, message: "رسالة للجميع", createdAt: recent() } });
  const res = h.response();
  await h.handlers.announcement({ body: { announcementId: "announce-1" } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.sent, 4);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0][0], "all");
  assert.equal(h.calls[0][1].body, "رسالة للجميع");
});
