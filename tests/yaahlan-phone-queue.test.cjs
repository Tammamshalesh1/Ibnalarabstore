"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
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
  const docs = ["valid", "rejected", "completed", "missing", "wrong-channel", "wrong-service"].map(id => queueDoc(id));
  const orders = {
    valid: { status: "processing", executionChannel: PROVIDER, serviceId: SERVICE_ID },
    rejected: { status: "rejected", executionChannel: PROVIDER, serviceId: SERVICE_ID },
    completed: { status: "completed", executionChannel: PROVIDER, serviceId: SERVICE_ID },
    "wrong-channel": { status: "processing", executionChannel: "supplier_api", serviceId: SERVICE_ID },
    "wrong-service": { status: "processing", executionChannel: PROVIDER, serviceId: "another_service" }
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

async function callAcknowledgeRoute({ order, queue }, orderId) {
  process.env.YAAHLAN_PHONE_AGENT_TOKEN = "test-token-that-is-long-enough-for-validation";
  const routes = new Map();
  const app = {
    get() {},
    post(path, ...handlers) { routes.set("POST " + path, handlers); }
  };
  const records = { orders: order, phoneTopupQueue: queue };
  const DELETE_FIELD = Symbol("delete-field");
  const db = {
    collection(name) {
      return { doc(id) { return { collectionName: name, id }; } };
    },
    async runTransaction(work) {
      const tx = {
        async get(ref) {
          const value = records[ref.collectionName];
          return value ? { exists: true, data: () => value } : { exists: false };
        },
        update(ref, patch) {
          const value = records[ref.collectionName];
          for (const [key, field] of Object.entries(patch)) {
            if (field === DELETE_FIELD) delete value[key];
            else value[key] = field;
          }
        }
      };
      return work(tx);
    }
  };
  registerYaahlanPhoneAgentRoutes(app, {
    db,
    admin: { firestore: { FieldValue: {
      serverTimestamp: () => "server-time",
      delete: () => DELETE_FIELD
    } } },
    planOrderSettlement() {},
    istanbulDayKey() {},
    sendPushToUser() {},
    requireStoreCustomer() {}
  });
  const [middleware, handler] = routes.get("POST /api/phone-agent/orders/:orderId/acknowledge");
  const response = {
    headers: {},
    setHeader(key, value) { this.headers[key] = value; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; }
  };
  const request = {
    headers: { authorization: "Bearer test-token-that-is-long-enough-for-validation" },
    params: { orderId },
    body: {}
  };
  await new Promise((resolve, reject) =>
    middleware(request, response, () => Promise.resolve(handler(request, response)).then(resolve, reject))
  );
  return { response, records };
}

async function callBalanceAlertRoute({ order, queue, sendEventNotification }, body) {
  process.env.YAAHLAN_PHONE_AGENT_TOKEN = "test-token-that-is-long-enough-for-validation";
  const routes = new Map();
  const app = {
    get() {},
    post(path, ...handlers) { routes.set("POST " + path, handlers); }
  };
  const records = { orders: order, phoneTopupQueue: queue };
  const DELETE_FIELD = Symbol("delete-field");
  registerYaahlanPhoneAgentRoutes(app, {
    db: {
      collection(name) {
        return { doc(id) { return { collectionName: name, id }; } };
      },
      async runTransaction(work) {
        const tx = {
          async get(ref) {
            const data = records[ref.collectionName];
            return data ? { exists: true, data: () => data } : { exists: false };
          },
          update(ref, patch) {
            const data = records[ref.collectionName];
            for (const [key, value] of Object.entries(patch)) {
              if (value === DELETE_FIELD) delete data[key];
              else data[key] = value;
            }
          }
        };
        return work(tx);
      }
    },
    admin: { firestore: { FieldValue: {
      serverTimestamp: () => "server-time",
      delete: () => DELETE_FIELD
    } } },
    planOrderSettlement() {},
    istanbulDayKey() {},
    sendPushToUser() {},
    requireStoreCustomer() {},
    escapeHtml: value => String(value).replace(/[&<>"]/g, char =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" })[char]),
    sendEventNotification
  });
  const [middleware, handler] = routes.get("POST /api/phone-agent/balance-alert");
  const response = {
    headers: {},
    setHeader(key, value) { this.headers[key] = value; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; }
  };
  const request = {
    headers: { authorization: "Bearer test-token-that-is-long-enough-for-validation" },
    body
  };
  await new Promise((resolve, reject) =>
    middleware(request, response, () => Promise.resolve(handler(request, response)).then(resolve, reject))
  );
  response.records = records;
  return response;
}

test("queue acknowledgement is idempotent and keeps the customer order queued for execution", async () => {
  const orderId = "123e4567-e89b-42d3-a456-426614174000";
  const order = { status: "processing", executionChannel: PROVIDER, serviceId: SERVICE_ID };
  const queue = { status: "queued", diamonds: 10000 };
  const first = await callAcknowledgeRoute({ order, queue }, orderId);
  assert.equal(first.response.statusCode, 200);
  assert.equal(first.response.body.acknowledged, true);
  assert.equal(first.records.phoneTopupQueue.status, "queued");
  assert.equal(first.records.phoneTopupQueue.acknowledgedAt, "server-time");
  assert.equal(first.records.orders.phoneExecutionStatus, "acknowledged");
  const second = await callAcknowledgeRoute({ order: first.records.orders, queue: first.records.phoneTopupQueue }, orderId);
  assert.equal(second.response.statusCode, 200);
  assert.equal(second.response.body.alreadyAcknowledged, true);
  assert.equal(second.records.phoneTopupQueue.status, "queued");
});

test("queue acknowledgement safely resets an expired unstarted claim", async () => {
  const orderId = "123e4567-e89b-42d3-a456-426614174000";
  const result = await callAcknowledgeRoute({
    order: { status: "processing", executionChannel: PROVIDER, serviceId: SERVICE_ID },
    queue: { status: "claimed", diamonds: 10000, claimToken: "expired-token",
      claimedAt: "old-claim", leaseUntil: { toMillis: () => Date.now() - 1000 } }
  }, orderId);
  assert.equal(result.response.statusCode, 200);
  assert.equal(result.response.body.acknowledged, true);
  assert.equal(result.records.phoneTopupQueue.status, "queued");
  assert.equal("claimToken" in result.records.phoneTopupQueue, false);
  assert.equal("claimedAt" in result.records.phoneTopupQueue, false);
  assert.equal("leaseUntil" in result.records.phoneTopupQueue, false);
});

test("queue acknowledgement refuses a claimed order", async () => {
  const orderId = "123e4567-e89b-42d3-a456-426614174000";
  const result = await callAcknowledgeRoute({
    order: { status: "processing", executionChannel: PROVIDER, serviceId: SERVICE_ID },
    queue: { status: "claimed", diamonds: 10000 }
  }, orderId);
  assert.equal(result.response.statusCode, 409);
});

test("insufficient merchant balance alert notifies admin once without claiming the order", async () => {
  const orderId = "123e4567-e89b-42d3-a456-426614174000";
  const order = { status: "processing", executionChannel: PROVIDER, serviceId: SERVICE_ID,
    quantity: 10000, displayId: "YA-100" };
  const queue = { status: "queued", diamonds: 10000 };
  const events = [];
  let delivered = false;
  const sendEventNotification = async (eventId, message) => {
    events.push({ eventId, message });
    if (delivered) return false;
    delivered = true;
    return true;
  };
  const body = { orderId, neededDiamonds: 10000, availableDiamonds: 1060 };
  const first = await callBalanceAlertRoute({ order, queue, sendEventNotification }, body);
  const second = await callBalanceAlertRoute({ order, queue, sendEventNotification }, body);
  assert.equal(first.statusCode, 200);
  assert.equal(first.body.notificationSent, true);
  assert.equal(second.statusCode, 200);
  assert.equal(second.body.notificationSent, false);
  assert.equal(events.length, 2);
  assert.equal(events[0].eventId, "yaahlan-phone-insufficient-balance-" + orderId);
  assert.match(events[0].message, /1060/);
  assert.match(events[0].message, /10000/);
  assert.match(events[0].message, /الطلب ما زال معلّقاً/);
  assert.equal(queue.status, "queued");
  assert.equal(order.status, "processing");
});

test("balance alert releases only the matching unstarted claim so the order can resume", async () => {
  const orderId = "123e4567-e89b-42d3-a456-426614174000";
  const order = { status: "processing", executionChannel: PROVIDER, serviceId: SERVICE_ID,
    quantity: 10000, phoneExecutionStatus: "claimed" };
  const queue = { status: "claimed", diamonds: 10000, claimToken: "active-claim",
    claimedAt: "claimed-at", leaseUntil: "lease" };
  let notified = 0;
  const response = await callBalanceAlertRoute({ order, queue,
    sendEventNotification: async () => { notified++; return true; }
  }, { orderId, claimToken: "active-claim", neededDiamonds: 10000, availableDiamonds: 500 });
  assert.equal(response.statusCode, 200);
  assert.equal(notified, 1);
  assert.equal(response.records.phoneTopupQueue.status, "queued");
  assert.equal("claimToken" in response.records.phoneTopupQueue, false);
  assert.equal("claimedAt" in response.records.phoneTopupQueue, false);
  assert.equal("leaseUntil" in response.records.phoneTopupQueue, false);
  assert.equal(response.records.orders.phoneExecutionStatus, "queued");
});

test("balance alert cannot release a claim after the transfer has started", async () => {
  const orderId = "123e4567-e89b-42d3-a456-426614174000";
  let notified = 0;
  const response = await callBalanceAlertRoute({
    order: { status: "processing", executionChannel: PROVIDER, serviceId: SERVICE_ID, quantity: 10000 },
    queue: { status: "claimed", diamonds: 10000, claimToken: "active-claim", startedAt: "started" },
    sendEventNotification: async () => { notified++; return true; }
  }, { orderId, claimToken: "active-claim", neededDiamonds: 10000, availableDiamonds: 500 });
  assert.equal(response.statusCode, 409);
  assert.equal(notified, 0);
  assert.equal(response.records.phoneTopupQueue.status, "claimed");
});

test("insufficient merchant balance alert rejects orders that are no longer queued", async () => {
  const orderId = "123e4567-e89b-42d3-a456-426614174000";
  let notifications = 0;
  const response = await callBalanceAlertRoute({
    order: { status: "processing", executionChannel: PROVIDER, serviceId: SERVICE_ID, quantity: 10000 },
    queue: { status: "claimed", diamonds: 10000 },
    sendEventNotification: async () => { notifications++; return true; }
  }, { orderId, neededDiamonds: 10000, availableDiamonds: 500 });
  assert.equal(response.statusCode, 409);
  assert.equal(notifications, 0);
});

test("insufficient merchant balance alert rejects a balance that is not insufficient", async () => {
  const orderId = "123e4567-e89b-42d3-a456-426614174000";
  let notifications = 0;
  const response = await callBalanceAlertRoute({
    order: { status: "processing", executionChannel: PROVIDER, serviceId: SERVICE_ID, quantity: 10000 },
    queue: { status: "queued", diamonds: 10000 },
    sendEventNotification: async () => { notifications++; return true; }
  }, { orderId, neededDiamonds: 10000, availableDiamonds: 10000 });
  assert.equal(response.statusCode, 400);
  assert.equal(notifications, 0);
});

test("cloud UI reasoning endpoint is disabled for the local-only phone agent", async () => {
  process.env.YAAHLAN_PHONE_AGENT_TOKEN = "test-token-that-is-long-enough-for-validation";
  const routes = new Map();
  const app = {
    get() {},
    post(path, ...handlers) { routes.set("POST " + path, handlers); }
  };
  registerYaahlanPhoneAgentRoutes(app, {
    db: {}, admin: {}, planOrderSettlement() {}, istanbulDayKey() {},
    sendPushToUser() {}, requireStoreCustomer() {}
  });
  const handlers = routes.get("POST /api/phone-agent/ui-understanding");
  assert.equal(handlers.length, 2);
  const [middleware, handler] = handlers;
  const response = {
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
    setHeader() {}
  };
  const request = {
    headers: { authorization: "Bearer test-token-that-is-long-enough-for-validation" },
    body: { packageName: "com.immomo.biz.yaahlan", screenshotBase64: "c2NyZWVuc2hvdA==" }
  };
  await new Promise((resolve, reject) => {
    middleware(request, response, () => Promise.resolve(handler(request, response)).then(resolve, reject));
  });
  assert.equal(response.statusCode, 410);
  assert.match(response.body.error, /Cloud UI reasoning is disabled/i);
});
