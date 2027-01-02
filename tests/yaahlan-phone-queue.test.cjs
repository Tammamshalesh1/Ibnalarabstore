"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const zlib = require("node:zlib");
const { registerYaahlanPhoneAgentRoutes } = require("../yaahlan-phone-queue.cjs");
const { SERVICE_ID, PROVIDER } = require("../yaahlan-direct-service.cjs");

function queueDoc(id, status = "queued", extra = {}) {
  return { id, data: () => ({
    orderId: id, serviceId: SERVICE_ID, status, targetUserId: "test-user",
    diamonds: 1000, createdAt: { toDate: () => new Date("2026-12-25T00:00:00.000Z") }, ...extra
  }) };
}
function orderSnapshot(data) { return data ? { exists: true, data: () => data } : { exists: false }; }
function makeApp(db) {
  const routes = new Map();
  const app = { get(path, ...handlers) { routes.set("GET " + path, handlers); }, post() {} };
  registerYaahlanPhoneAgentRoutes(app, {
    db, admin: {}, planOrderSettlement() {}, istanbulDayKey() {}, sendPushToUser() {}, requireStoreCustomer() {}
  });
  return routes.get("GET /api/phone-agent/next");
}
async function callReadRoute(handlers) {
  process.env.YAAHLAN_PHONE_AGENT_TOKEN = "test-token-that-is-long-enough-for-validation";
  const [middleware, handler] = handlers;
  const response = {
    headers: {},
    setHeader(key, value) { this.headers[key] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
  const request = { headers: { authorization: "Bearer test-token-that-is-long-enough-for-validation" } };
  await new Promise((resolve, reject) => middleware(request, response, () => handler(request, response).then(resolve, reject)));
  return response;
}
function fakeDb(queueDocs, orderData) {
  const reads = [];
  return {
    reads,
    collection(name) {
      if (name === "phoneTopupQueue") return {
        where() { return this; }, orderBy() { return this; }, limit() { return this; },
        async get() { return { docs: queueDocs, size: queueDocs.length, empty: !queueDocs.length }; }
      };
      if (name === "orders") return { doc(id) { return { id }; } };
      throw new Error("Unexpected collection: " + name);
    },
    async getAll(...refs) {
      reads.push(...refs.map(ref => ref.id));
      return refs.map(ref => orderSnapshot(orderData[ref.id]));
    }
  };
}

test("read route returns only matching processing Yaahlan orders", async () => {
  const docs = [
    queueDoc("valid"),
    queueDoc("rejected"),
    queueDoc("completed"),
    queueDoc("missing"),
    queueDoc("wrong-channel"),
    queueDoc("wrong-service"),
    queueDoc("over-limit", "queued", { diamonds: 10000001 }),
    queueDoc("fractional", "queued", { diamonds: 1000.5 })
  ];
  const orders = {
    valid: { status: "processing", executionChannel: PROVIDER, serviceId: SERVICE_ID },
    rejected: { status: "rejected", executionChannel: PROVIDER, serviceId: SERVICE_ID },
    completed: { status: "completed", executionChannel: PROVIDER, serviceId: SERVICE_ID },
    "wrong-channel": { status: "processing", executionChannel: "supplier_api", serviceId: SERVICE_ID },
    "wrong-service": { status: "processing", executionChannel: PROVIDER, serviceId: "another_service" },
    "over-limit": { status: "processing", executionChannel: PROVIDER, serviceId: SERVICE_ID },
    fractional: { status: "processing", executionChannel: PROVIDER, serviceId: SERVICE_ID }
  };
  const db = fakeDb(docs, orders);
  const response = await callReadRoute(makeApp(db));
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body.items.map(item => item.orderId), ["valid"]);
  assert.equal(db.reads.length, docs.length);
  assert.equal(response.headers["Cache-Control"], "no-store");
});

test("read route keeps the existing lease rules for claimed queue entries", async () => {
  const now = Date.now();
  const docs = [
    queueDoc("expired", "claimed", { leaseUntil: { toMillis: () => now - 1000 } }),
    queueDoc("active", "claimed", { leaseUntil: { toMillis: () => now + 60000 } }),
    queueDoc("started", "claimed", { leaseUntil: { toMillis: () => now - 1000 }, startedAt: new Date() })
  ];
  const orders = Object.fromEntries(docs.map(doc => [doc.id, {
    status: "processing", executionChannel: PROVIDER, serviceId: SERVICE_ID
  }]));
  const response = await callReadRoute(makeApp(fakeDb(docs, orders)));
  assert.deepEqual(response.body.items.map(item => item.orderId), ["expired"]);
});

test("read route scans past stale rows so they do not hide later valid work", async () => {
  const staleDocs = Array.from({ length: 40 }, (_, index) => queueDoc("stale-" + index));
  const validDoc = queueDoc("valid-after-stale");
  const pages = [staleDocs, [validDoc]];
  let pageIndex = 0;
  const orderData = Object.fromEntries(staleDocs.map(doc => [doc.id, {
    status: "rejected", executionChannel: PROVIDER, serviceId: SERVICE_ID
  }]));
  orderData["valid-after-stale"] = {
    status: "processing", executionChannel: PROVIDER, serviceId: SERVICE_ID
  };
  const reads = [];
  const db = {
    collection(name) {
      if (name === "phoneTopupQueue") return {
        where() { return this; }, orderBy() { return this; }, limit() { return this; },
        startAfter() { return this; },
        async get() {
          const docs = pages[pageIndex++] || [];
          return { docs, size: docs.length, empty: !docs.length };
        }
      };
      if (name === "orders") return { doc(id) { return { id }; } };
      throw new Error("Unexpected collection: " + name);
    },
    async getAll(...refs) {
      reads.push(...refs.map(ref => ref.id));
      return refs.map(ref => orderSnapshot(orderData[ref.id]));
    }
  };
  const response = await callReadRoute(makeApp(db));
  assert.deepEqual(response.body.items.map(item => item.orderId), ["valid-after-stale"]);
  assert.equal(reads.length, 41);
});


function makePostRoute(
  path,
  db,
  admin = {},
  sendEventNotification = async () => false,
  sendGameMonitorReportDocument
) {
  const routes = new Map();
  const app = {
    get() {},
    post(route, ...handlers) { routes.set(route, handlers); }
  };
  registerYaahlanPhoneAgentRoutes(app, {
    db, admin, planOrderSettlement() {}, istanbulDayKey() {},
    sendPushToUser() {}, requireStoreCustomer() {}, sendEventNotification,
    sendGameMonitorReportDocument
  });
  return routes.get(path);
}

async function callAgentPost(handlers, params = {}, body = {}) {
  process.env.YAAHLAN_PHONE_AGENT_TOKEN = "test-token-that-is-long-enough-for-validation";
  const [middleware, handler] = handlers;
  const response = {
    headers: {},
    setHeader(key, value) { this.headers[key] = value; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; }
  };
  const request = {
    headers: { authorization: "Bearer test-token-that-is-long-enough-for-validation" },
    params, body
  };
  await new Promise((resolve, reject) =>
    middleware(request, response, () => handler(request, response).then(resolve, reject))
  );
  return response;
}

test("rejected phone results cannot release a reservation for connection or timeout errors", async () => {
  let transactions = 0;
  const db = {
    collection() { return { doc(id) { return { id }; } }; },
    async runTransaction() { transactions += 1; throw new Error("transaction should not run"); }
  };
  const route = makePostRoute("/api/phone-agent/orders/:orderId/result", db);
  const response = await callAgentPost(route, {
    orderId: "11111111-1111-4111-8111-111111111111"
  }, {
    claimToken: "claim-token",
    outcome: "rejected",
    detail: "Connection timeout while contacting Yaahlan"
  });
  assert.equal(response.statusCode, 409);
  assert.match(response.body.error, /لا يمكن تحرير الحجز/);
  assert.equal(transactions, 0);
});

test("explicit Arabic user-not-found rejection is allowed to reach settlement", async () => {
  let transactions = 0;
  const db = {
    collection() { return { doc(id) { return { id }; } }; },
    async runTransaction() { transactions += 1; throw new Error("test stop before settlement"); }
  };
  const route = makePostRoute("/api/phone-agent/orders/:orderId/result", db);
  const response = await callAgentPost(route, {
    orderId: "11111111-1111-4111-8111-111111111111"
  }, {
    claimToken: "claim-token",
    outcome: "rejected",
    detail: "المستخدم غير موجود"
  });
  assert.equal(transactions, 1);
  assert.equal(response.statusCode, 409);
  assert.equal(response.body.error, "test stop before settlement");
});

test("generic invalid-ID wording cannot release a reservation without an explicit not-found result", async () => {
  let transactions = 0;
  const db = {
    collection() { return { doc(id) { return { id }; } }; },
    async runTransaction() { transactions += 1; throw new Error("transaction should not run"); }
  };
  const route = makePostRoute("/api/phone-agent/orders/:orderId/result", db);
  const response = await callAgentPost(route, {
    orderId: "11111111-1111-4111-8111-111111111111"
  }, {
    claimToken: "claim-token",
    outcome: "rejected",
    detail: "المعرّف غير صحيح"
  });
  assert.equal(response.statusCode, 409);
  assert.match(response.body.error, /not found/);
  assert.equal(transactions, 0);
});

test("invalid remaining merchant balance is rejected before settlement", async () => {
  let transactions = 0;
  const db = {
    collection() { return { doc(id) { return { id }; } }; },
    async runTransaction() { transactions += 1; throw new Error("transaction should not run"); }
  };
  const route = makePostRoute("/api/phone-agent/orders/:orderId/result", db);
  const response = await callAgentPost(route, {
    orderId: "11111111-1111-4111-8111-111111111111"
  }, {
    claimToken: "claim-token",
    outcome: "completed",
    merchantBalanceAfter: -1
  });
  assert.equal(response.statusCode, 400);
  assert.match(response.body.error, /رصيد الماس المتبقي/);
  assert.equal(transactions, 0);
});

test("merchant balance shortage sends one admin alert and leaves the order queued", async () => {
  const orderId = "11111111-1111-4111-8111-111111111111";
  const records = {
    phoneTopupQueue: { serviceId: SERVICE_ID, status: "queued", diamonds: 5000 },
    orders: { serviceId: SERVICE_ID, executionChannel: PROVIDER, status: "processing", displayId: 123 }
  };
  const notifications = [];
  const db = {
    collection(name) {
      return {
        doc() {
          return { async get() {
            const data = records[name];
            return data ? { exists: true, data: () => ({ ...data }) } : { exists: false };
          } };
        }
      };
    }
  };
  const route = makePostRoute(
    "/api/phone-agent/orders/:orderId/merchant-balance-low",
    db,
    {},
    async (eventKey, message) => { notifications.push({ eventKey, message }); return true; }
  );
  const response = await callAgentPost(route, { orderId }, { currentBalance: 1000, requiredBalance: 5000 });
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.notified, true);
  assert.equal(response.body.shortage, 4000);
  assert.equal(notifications.length, 1);
  assert.match(notifications[0].message, /الرصيد الحالي المؤكد/);
  assert.match(notifications[0].message, /4,000/);
  assert.equal(records.phoneTopupQueue.status, "queued");
});

test("acknowledge route records receipt idempotently without claiming or starting the order", async () => {
  const orderId = "11111111-1111-4111-8111-111111111111";
  const records = {
    phoneTopupQueue: { [orderId]: { serviceId: SERVICE_ID, status: "queued" } },
    orders: { [orderId]: { serviceId: SERVICE_ID, executionChannel: PROVIDER, status: "processing" } }
  };
  const db = {
    collection(name) {
      return { doc(id) { return { name, id }; } };
    },
    async runTransaction(fn) {
      return fn({
        async get(ref) {
          const value = records[ref.name][ref.id];
          return value ? { exists: true, data: () => ({ ...value }) } : { exists: false };
        },
        update(ref, patch) { Object.assign(records[ref.name][ref.id], patch); }
      });
    }
  };
  const admin = { firestore: { FieldValue: { serverTimestamp: () => "server-time" } } };
  const route = makePostRoute("/api/phone-agent/orders/:orderId/acknowledge", db, admin);
  const first = await callAgentPost(route, { orderId });
  assert.equal(first.statusCode, 200);
  assert.equal(first.body.acknowledged, true);
  assert.equal(first.body.alreadyReceived, false);
  assert.equal(records.orders[orderId].phoneExecutionStatus, "received");
  assert.equal(records.phoneTopupQueue[orderId].status, "queued");
  const second = await callAgentPost(route, { orderId });
  assert.equal(second.statusCode, 200);
  assert.equal(second.body.alreadyReceived, true);
  assert.equal(records.orders[orderId].status, "processing");
});

test("cloud reasoning returns a safe local-fallback result instead of 503 when Gemini is not configured", async () => {
  const previousKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  const db = {};
  const route = makePostRoute("/api/phone-agent/ui-understanding", db);
  const response = await callAgentPost(route, {}, {
    packageName: "com.immomo.biz.yaahlan",
    texts: ["أنا", "الألعاب"]
  });
  if (previousKey === undefined) delete process.env.GEMINI_API_KEY;
  else process.env.GEMINI_API_KEY = previousKey;
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.cloudAvailable, false);
  assert.equal(response.body.screen, "unknown");
  assert.equal(response.body.suggestedAction, "none");
  assert.equal(response.body.targetBounds, null);
});


function gameMonitorPayload(overrides = {}) {
  const reportId = "11111111-1111-4111-8111-111111111111";
  const gameName = "كيرم";
  const startedAt = 1_798_000_000_000;
  const endedAt = startedAt + 24 * 60 * 60 * 1000;
  const reportText = [
    "تقرير مراقبة لعبة: " + gameName,
    "معرّف الجلسة: " + reportId,
    "بدأت: 2027-01-01 12:00:00",
    "انتهت: 2027-01-02 12:00:00",
    "ملاحظات موثقة محلياً."
  ].join("\\n");
  return {
    reportId,
    gameName,
    startedAt,
    endedAt,
    contentEncoding: "gzip",
    reportGzipBase64: zlib.gzipSync(Buffer.from(reportText, "utf8")).toString("base64"),
    ...overrides
  };
}

test("24-hour game report is authenticated, decompressed, identity-bound, and delivered once", async () => {
  const delivered = [];
  const route = makePostRoute(
    "/api/phone-agent/game-monitor/report",
    {},
    {},
    async () => false,
    async (...args) => {
      delivered.push(args);
      return { delivered: true, duplicate: false };
    }
  );
  const payload = gameMonitorPayload();
  const response = await callAgentPost(route, {}, payload);

  assert.equal(response.statusCode, 200);
  assert.equal(response.body.delivered, true);
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0][0], payload.reportId);
  assert.equal(delivered[0][1], payload.gameName);
  assert.match(delivered[0][2].toString("utf8"), new RegExp(payload.reportId));
  assert.match(delivered[0][2].toString("utf8"), new RegExp(payload.gameName));
  assert.match(delivered[0][3], /24 ساعة/);
});

test("game report rejects incomplete sessions and malformed compressed payloads before Telegram delivery", async () => {
  let deliveryCalls = 0;
  const route = makePostRoute(
    "/api/phone-agent/game-monitor/report",
    {},
    {},
    async () => false,
    async () => { deliveryCalls += 1; return { delivered: true }; }
  );

  const shortSession = gameMonitorPayload({
    endedAt: 1_798_000_000_000 + 22 * 60 * 60 * 1000
  });
  const shortResponse = await callAgentPost(route, {}, shortSession);
  assert.equal(shortResponse.statusCode, 400);

  const malformed = gameMonitorPayload({ reportGzipBase64: "not-valid-gzip-payload" });
  const malformedResponse = await callAgentPost(route, {}, malformed);
  assert.equal(malformedResponse.statusCode, 400);
  assert.equal(deliveryCalls, 0);
});

test("ambiguous Telegram delivery remains pending and is not reported as delivered", async () => {
  const route = makePostRoute(
    "/api/phone-agent/game-monitor/report",
    {},
    {},
    async () => false,
    async () => ({ delivered: false, duplicate: false, deliveryUnknown: true })
  );
  const response = await callAgentPost(route, {}, gameMonitorPayload());

  assert.equal(response.statusCode, 202);
  assert.equal(response.body.delivered, false);
  assert.equal(response.body.deliveryUnknown, true);
});
