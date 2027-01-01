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
function makeApp(db, returnRoutes = false) {
  const routes = new Map();
  const app = {
    get(path, ...handlers) { routes.set("GET " + path, handlers); },
    post(path, ...handlers) { routes.set("POST " + path, handlers); }
  };
  registerYaahlanPhoneAgentRoutes(app, {
    db, admin: {}, planOrderSettlement() {}, istanbulDayKey() {}, sendPushToUser() {}, requireStoreCustomer() {}
  });
  return returnRoutes ? routes : routes.get("GET /api/phone-agent/next");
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


function makePostRoute(path, db, admin = {}, sendEventNotification = async () => false) {
  const routes = new Map();
  const app = {
    get() {},
    post(route, ...handlers) { routes.set(route, handlers); }
  };
  registerYaahlanPhoneAgentRoutes(app, {
    db, admin, planOrderSettlement() {}, istanbulDayKey() {},
    sendPushToUser() {}, requireStoreCustomer() {}, sendEventNotification
  });
  return routes.get(path);
}

const DELETE_FIELD = Symbol("delete-field");
function transactionalQueueDb(orderId, queue, order) {
  const state = {
    phoneTopupQueue: { [orderId]: { ...queue } },
    orders: { [orderId]: { ...order } }
  };
  const admin = {
    firestore: {
      FieldValue: {
        serverTimestamp: () => "server-time",
        delete: () => DELETE_FIELD
      }
    }
  };
  const db = {
    collection(name) {
      return { doc(id) { return { name, id }; } };
    },
    async runTransaction(fn) {
      return fn({
        async get(ref) {
          const value = state[ref.name]?.[ref.id];
          return value ? { exists: true, data: () => ({ ...value }) } : { exists: false };
        },
        update(ref, patch) {
          const target = state[ref.name][ref.id];
          for (const [key, value] of Object.entries(patch)) {
            if (value === DELETE_FIELD) delete target[key];
            else target[key] = value;
          }
        }
      });
    }
  };
  return { db, admin, state };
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

test("merchant balance shortage sends one admin alert and leaves an unclaimed order queued", async () => {
  const orderId = "11111111-1111-4111-8111-111111111111";
  const { db, admin, state } = transactionalQueueDb(orderId,
    { serviceId: SERVICE_ID, status: "queued", diamonds: 5000 },
    { serviceId: SERVICE_ID, executionChannel: PROVIDER, status: "processing", displayId: 123 }
  );
  const notifications = [];
  const route = makePostRoute(
    "/api/phone-agent/orders/:orderId/merchant-balance-low",
    db,
    admin,
    async (eventKey, message) => { notifications.push({ eventKey, message }); return true; }
  );
  const response = await callAgentPost(route, { orderId }, { currentBalance: 1000, requiredBalance: 5000 });
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.notified, true);
  assert.equal(response.body.shortage, 4000);
  assert.equal(response.body.claimReleased, false);
  assert.equal(notifications.length, 1);
  assert.match(notifications[0].message, /الرصيد الحالي المؤكد/);
  assert.match(notifications[0].message, /4,000/);
  assert.equal(state.phoneTopupQueue[orderId].status, "queued");
});

test("low-balance alert releases only the matching unstarted claim", async () => {
  const orderId = "11111111-1111-4111-8111-111111111111";
  const { db, admin, state } = transactionalQueueDb(orderId,
    { serviceId: SERVICE_ID, status: "claimed", claimToken: "claim-token", claimedAt: "claimed", leaseUntil: "lease", diamonds: 5000 },
    { serviceId: SERVICE_ID, executionChannel: PROVIDER, status: "processing", displayId: 124, phoneExecutionStatus: "claimed" }
  );
  const route = makePostRoute("/api/phone-agent/orders/:orderId/merchant-balance-low", db, admin);
  const response = await callAgentPost(route, { orderId }, {
    currentBalance: 1000, requiredBalance: 5000, claimToken: "claim-token"
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.claimReleased, true);
  assert.equal(state.phoneTopupQueue[orderId].status, "queued");
  assert.equal("claimToken" in state.phoneTopupQueue[orderId], false);
  assert.equal("claimedAt" in state.phoneTopupQueue[orderId], false);
  assert.equal("leaseUntil" in state.phoneTopupQueue[orderId], false);
  assert.equal(state.orders[orderId].phoneExecutionStatus, "queued");
  assert.equal(state.orders[orderId].phoneClaimReleaseReason, "merchant_balance_low");
});

test("low-balance alert releases an unstarted claim even when Telegram delivery is unavailable", async () => {
  const orderId = "11111111-1111-4111-8111-111111111111";
  const { db, admin, state } = transactionalQueueDb(orderId,
    { serviceId: SERVICE_ID, status: "claimed", claimToken: "claim-token", claimedAt: "claimed", leaseUntil: "lease", diamonds: 5000 },
    { serviceId: SERVICE_ID, executionChannel: PROVIDER, status: "processing", displayId: 127, phoneExecutionStatus: "claimed" }
  );
  const route = makePostRoute("/api/phone-agent/orders/:orderId/merchant-balance-low", db, admin, null);
  const response = await callAgentPost(route, { orderId }, {
    currentBalance: 1000, requiredBalance: 5000, claimToken: "claim-token"
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.claimReleased, true);
  assert.equal(response.body.notified, false);
  assert.equal(response.body.notificationError, true);
  assert.equal(state.phoneTopupQueue[orderId].status, "queued");
  assert.equal("claimToken" in state.phoneTopupQueue[orderId], false);
});

test("low-balance alert cannot release a claim after execution has started", async () => {
  const orderId = "11111111-1111-4111-8111-111111111111";
  const { db, admin, state } = transactionalQueueDb(orderId,
    { serviceId: SERVICE_ID, status: "claimed", claimToken: "claim-token", startedAt: "started", diamonds: 5000 },
    { serviceId: SERVICE_ID, executionChannel: PROVIDER, status: "processing", displayId: 125, phoneExecutionStatus: "executing", phoneExecutionStartedAt: "started" }
  );
  const route = makePostRoute("/api/phone-agent/orders/:orderId/merchant-balance-low", db, admin);
  const response = await callAgentPost(route, { orderId }, {
    currentBalance: 1000, requiredBalance: 5000, claimToken: "claim-token"
  });
  assert.equal(response.statusCode, 409);
  assert.equal(state.phoneTopupQueue[orderId].status, "claimed");
  assert.equal(state.phoneTopupQueue[orderId].claimToken, "claim-token");
});

test("low-balance alert cannot release a claim with a mismatched token", async () => {
  const orderId = "11111111-1111-4111-8111-111111111111";
  const { db, admin, state } = transactionalQueueDb(orderId,
    { serviceId: SERVICE_ID, status: "claimed", claimToken: "actual-token", diamonds: 5000 },
    { serviceId: SERVICE_ID, executionChannel: PROVIDER, status: "processing", displayId: 126, phoneExecutionStatus: "claimed" }
  );
  const route = makePostRoute("/api/phone-agent/orders/:orderId/merchant-balance-low", db, admin);
  const response = await callAgentPost(route, { orderId }, {
    currentBalance: 1000, requiredBalance: 5000, claimToken: "different-token"
  });
  assert.equal(response.statusCode, 409);
  assert.equal(state.phoneTopupQueue[orderId].status, "claimed");
  assert.equal(state.phoneTopupQueue[orderId].claimToken, "actual-token");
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

test("phone agent does not expose a cloud screenshot-understanding endpoint", () => {
  const routes = makeApp({}, true);
  assert.equal(routes.has("POST /api/phone-agent/ui-understanding"), false);
});
