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


function makePostRoute(path, db, admin = {}) {
  const routes = new Map();
  const app = {
    get() {},
    post(route, ...handlers) { routes.set(route, handlers); }
  };
  registerYaahlanPhoneAgentRoutes(app, {
    db, admin, planOrderSettlement() {}, istanbulDayKey() {},
    sendPushToUser() {}, requireStoreCustomer() {}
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

test("explicit Arabic invalid User ID rejection is allowed to reach settlement", async () => {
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
    detail: "المعرّف غير صحيح"
  });
  assert.equal(transactions, 1);
  assert.equal(response.statusCode, 409);
  assert.equal(response.body.error, "test stop before settlement");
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

test("screen text and screenshots have no remote UI-understanding endpoint", () => {
  const routes = new Map();
  const app = {
    get(path, ...handlers) { routes.set("GET " + path, handlers); },
    post(path, ...handlers) { routes.set("POST " + path, handlers); }
  };
  registerYaahlanPhoneAgentRoutes(app, { db: {}, admin: {} });
  assert.equal(routes.has("POST /api/phone-agent/ui-understanding"), false);
});


test("low-balance alert is restricted to a matching queued Yaahlan order and is deduplicated by the notification event", async () => {
  const orderId = "123e4567-e89b-12d3-a456-426614174000";
  const docs = {
    phoneTopupQueue: { serviceId: SERVICE_ID, status: "queued", diamonds: 10000, targetUserId: "target-1" },
    orders: { serviceId: SERVICE_ID, executionChannel: PROVIDER, status: "processing" }
  };
  const sent = [];
  const db = {
    collection(name) {
      return { doc(id) { return { async get() {
        const value = id === orderId ? docs[name] : null;
        return value ? { exists: true, data: () => value } : { exists: false };
      } }; } };
    }
  };
  const routes = new Map();
  const app = { get(path, ...handlers) { routes.set("GET " + path, handlers); }, post(path, ...handlers) { routes.set("POST " + path, handlers); } };
  registerYaahlanPhoneAgentRoutes(app, { db, admin: {}, sendEventNotification: async (id, message) => { sent.push({ id, message }); return true; } });
  process.env.YAAHLAN_PHONE_AGENT_TOKEN = "test-token-that-is-long-enough-for-validation";
  const [middleware, handler] = routes.get("POST /api/phone-agent/low-balance");
  const response = { status(code) { this.statusCode = code; return this; }, setHeader() {}, json(body) { this.body = body; return this; } };
  const request = { headers: { authorization: "Bearer test-token-that-is-long-enough-for-validation" }, body: { orderId, balance: 328, required: 10000 } };
  await new Promise((resolve, reject) => middleware(request, response, () => handler(request, response).then(resolve, reject)));
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body, { ok: true, sent: true });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].id, "yaahlan_low_balance_" + orderId);
  assert.match(sent[0].message, /328/);
  assert.match(sent[0].message, /10,000/);
});

test("low-balance alert rejects mismatched amounts and orders that have already started", async () => {
  const orderId = "123e4567-e89b-12d3-a456-426614174001";
  let queue = { serviceId: SERVICE_ID, status: "queued", diamonds: 10000 };
  const order = { serviceId: SERVICE_ID, executionChannel: PROVIDER, status: "processing" };
  let sends = 0;
  const db = { collection(name) { return { doc() { return { async get() {
    const value = name === "phoneTopupQueue" ? queue : order;
    return { exists: true, data: () => value };
  } }; } }; } };
  const routes = new Map();
  const app = { get(path, ...handlers) { routes.set("GET " + path, handlers); }, post(path, ...handlers) { routes.set("POST " + path, handlers); } };
  registerYaahlanPhoneAgentRoutes(app, { db, admin: {}, sendEventNotification: async () => { sends++; return true; } });
  process.env.YAAHLAN_PHONE_AGENT_TOKEN = "test-token-that-is-long-enough-for-validation";
  const [middleware, handler] = routes.get("POST /api/phone-agent/low-balance");
  async function invoke(body) {
    const response = { status(code) { this.statusCode = code; return this; }, setHeader() {}, json(value) { this.body = value; return this; } };
    const request = { headers: { authorization: "Bearer test-token-that-is-long-enough-for-validation" }, body };
    await new Promise((resolve, reject) => middleware(request, response, () => handler(request, response).then(resolve, reject)));
    return response;
  }
  assert.equal((await invoke({ orderId, balance: 500, required: 10000 })).statusCode, 200);
  queue = { ...queue, status: "executing", startedAt: { toMillis: () => Date.now() } };
  assert.equal((await invoke({ orderId, balance: 500, required: 10000 })).statusCode, 409);
  assert.equal((await invoke({ orderId, balance: 11000, required: 10000 })).statusCode, 400);
  assert.equal(sends, 1);
});
