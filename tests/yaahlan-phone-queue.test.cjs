"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { registerYaahlanPhoneAgentRoutes } = require("../yaahlan-phone-queue.cjs");
const { SERVICE_ID, PROVIDER } = require("../yaahlan-direct-service.cjs");

function queueDoc(id, status = "queued", extra = {}) {
  return { id, data: () => ({
    orderId: id, serviceId: SERVICE_ID, status, targetUserId: "test-user",
    diamonds: 1000, createdAt: {
      toDate: () => new Date("2026-12-25T00:00:00.000Z"),
      toMillis: () => Date.parse("2026-12-25T00:00:00.000Z")
    }, ...extra
  }) };
}
function orderSnapshot(data) { return data ? { exists: true, data: () => data } : { exists: false }; }
function makeApp(db) {
  const routes = new Map();
  const app = { get(path, ...handlers) { routes.set("GET " + path, handlers); }, post() {} };
  registerYaahlanPhoneAgentRoutes(app, {
    db, admin: {
      firestore: {
        FieldPath: { documentId: () => "__name__" },
        Timestamp: { fromMillis: millis => ({ millis }) }
      }
    }, planOrderSettlement() {}, istanbulDayKey() {}, sendPushToUser() {}, requireStoreCustomer() {}
  });
  return routes.get("GET /api/phone-agent/next");
}
async function callReadRoute(handlers, query = {}) {
  process.env.YAAHLAN_PHONE_AGENT_TOKEN = "test-token-that-is-long-enough-for-validation";
  const [middleware, handler] = handlers;
  const response = {
    headers: {},
    setHeader(key, value) { this.headers[key] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
  const request = { headers: { authorization: "Bearer test-token-that-is-long-enough-for-validation" }, query };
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

test("read route paginates a 10,000-order backlog in stable chronological pages", async () => {
  const docs = Array.from({ length: 10000 }, (_, index) => {
    const id = "00000000-0000-4000-8000-" + String(index + 1).padStart(12, "0");
    // Equal timestamps exercise the document-ID tie-breaker across page boundaries.
    const millis = Date.parse("2026-12-25T00:00:00.000Z");
    return {
      id,
      data: () => ({
        orderId: id, serviceId: SERVICE_ID, status: "queued",
        targetUserId: "test-user", diamonds: 1000,
        createdAt: {
          toMillis: () => millis,
          toDate: () => new Date(millis)
        }
      })
    };
  });
  const orderData = Object.fromEntries(docs.map(doc => [doc.id, {
    status: "processing", executionChannel: PROVIDER, serviceId: SERVICE_ID
  }]));
  const db = {
    collection(name) {
      if (name === "phoneTopupQueue") {
        let after = null;
        return {
          where() { return this; },
          orderBy() { return this; },
          limit() { return this; },
          startAfter(timestamp, id) { after = { millis: timestamp.millis, id }; return this; },
          async get() {
            const startIndex = after ? Number(after.id.slice(-12)) : 0;
            const page = docs.slice(startIndex, startIndex + 41);
            return { docs: page, size: page.length, empty: page.length === 0 };
          }
        };
      }
      if (name === "orders") return { doc(id) { return { id }; } };
      throw new Error("Unexpected collection: " + name);
    },
    async getAll(...refs) {
      return refs.map(ref => orderSnapshot(orderData[ref.id]));
    }
  };

  const route = makeApp(db);
  const first = await callReadRoute(route);
  assert.equal(first.statusCode, 200);
  assert.equal(first.body.items.length, 40);
  assert.equal(first.body.items[0].orderId, docs[0].id);
  assert.equal(first.body.items[39].orderId, docs[39].id);
  assert.deepEqual(first.body.nextCursor, {
    createdAtMillis: docs[39].data().createdAt.toMillis(),
    orderId: docs[39].id
  });

  const second = await callReadRoute(route, {
    afterCreatedAt: String(first.body.nextCursor.createdAtMillis),
    afterId: first.body.nextCursor.orderId
  });
  assert.equal(second.statusCode, 200);
  assert.equal(second.body.items.length, 40);
  assert.equal(second.body.items[0].orderId, docs[40].id);

  let cursor = second.body.nextCursor;
  let total = first.body.items.length + second.body.items.length;
  while (cursor) {
    const page = await callReadRoute(route, {
      afterCreatedAt: String(cursor.createdAtMillis),
      afterId: cursor.orderId
    });
    assert.equal(page.statusCode, 200);
    assert.ok(page.body.items.length > 0 && page.body.items.length <= 40);
    total += page.body.items.length;
    cursor = page.body.nextCursor;
  }
  assert.equal(total, 10000);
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

test("read route skips temporarily deferred low-balance orders without starving later work", async () => {
  const now = Date.now();
  const deferred = queueDoc("deferred", "queued", {
    nextAttemptAt: { toMillis: () => now + 60000 }
  });
  const available = queueDoc("available", "queued");
  const orders = {
    deferred: { status: "processing", executionChannel: PROVIDER, serviceId: SERVICE_ID },
    available: { status: "processing", executionChannel: PROVIDER, serviceId: SERVICE_ID }
  };
  const response = await callReadRoute(makeApp(fakeDb([deferred, available], orders)));
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body.items.map(item => item.orderId), ["available"]);
});

test("read route scans past stale rows so they do not hide later valid work", async () => {
  // Queue cursors require UUID order IDs, matching the production request validator.
  const queueOrderId = index =>
    "00000000-0000-4000-8000-" + String(index + 1).padStart(12, "0");
  const staleDocs = Array.from({ length: 40 }, (_, index) => queueDoc(queueOrderId(index)));
  const validDoc = queueDoc(queueOrderId(40));
  // Firestore limit(41) returns the look-ahead row when a later page exists.
  const pages = [[...staleDocs, validDoc], [validDoc]];
  let pageIndex = 0;
  const orderData = Object.fromEntries(staleDocs.map(doc => [doc.id, {
    status: "rejected", executionChannel: PROVIDER, serviceId: SERVICE_ID
  }]));
  orderData[validDoc.id] = {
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
  const route = makeApp(db);
  const first = await callReadRoute(route);
  assert.deepEqual(first.body.items, []);
  assert.ok(first.body.nextCursor);
  const second = await callReadRoute(route, {
    afterCreatedAt: String(first.body.nextCursor.createdAtMillis),
    afterId: first.body.nextCursor.orderId
  });
  assert.deepEqual(second.body.items.map(item => item.orderId), [validDoc.id]);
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
