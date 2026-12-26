"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createYaahlanPushOutbox, eventDocumentId } = require("../yaahlan-push-outbox.cjs");

function harness({ tokens = [], responses = [], nowStart = 1_000_000 } = {}) {
  let clock = nowStart;
  const records = new Map();
  const sent = [];
  const deletedTokens = [];
  const timestamp = value => ({ toMillis: () => value });
  const db = {
    collection(name) {
      assert.ok(["yaahlanPushOutbox", "users"].includes(name));
      return {
        doc(id) {
          if (name === "users") return {
            collection(sub) {
              assert.equal(sub, "pushTokens");
              return {
                doc(tokenId) {
                  const found = tokens.find(item => item.id === tokenId);
                  return {
                    async get() { return found ? tokenSnapshot(found) : { exists: false }; }
                  };
                },
                async get() { return { docs: tokens.map(tokenSnapshot) }; }
              };
            }
          };
          return eventRef(String(id));
        }
      };
    },
    async runTransaction(fn) {
      return fn({
        async get(ref) {
          const value = records.get(ref.id);
          return value ? { exists: true, data: () => ({ ...value }) } : { exists: false };
        },
        create(ref, value) {
          if (records.has(ref.id)) throw Object.assign(new Error("exists"), { code: 6 });
          records.set(ref.id, { ...value });
        },
        update(ref, patch) {
          const current = records.get(ref.id);
          for (const [key, value] of Object.entries(patch)) {
            if (value === "__DELETE__") delete current[key];
            else current[key] = value;
          }
        }
      });
    },
    async collectionGroup() { throw new Error("not used"); }
  };
  function eventRef(id) {
    return {
      id,
      async get() {
        const value = records.get(id);
        return value ? { exists: true, data: () => ({ ...value }) } : { exists: false };
      },
      async update(patch) {
        const current = records.get(id);
        for (const [key, value] of Object.entries(patch)) {
          if (value === "__DELETE__") delete current[key];
          else current[key] = value;
        }
      }
    };
  }
  function tokenSnapshot(item) {
    return {
      id: item.id,
      ref: { async delete() { deletedTokens.push(item.id); } },
      exists: true,
      get(key) { return key === "token" ? item.token : undefined; }
    };
  }
  const admin = {
    firestore: {
      Timestamp: { fromMillis: timestamp },
      FieldValue: { serverTimestamp: () => "SERVER_TIME", delete: () => "__DELETE__" }
    },
    messaging: () => ({
      async sendEachForMulticast(message) {
        sent.push(message.tokens.slice());
        return responses.length ? responses.shift()(message) : {
          successCount: message.tokens.length,
          failureCount: 0,
          responses: message.tokens.map(() => ({ success: true }))
        };
      }
    })
  };
  const worker = createYaahlanPushOutbox({ db, admin, logger: { warn() {}, error() {} }, now: () => clock });
  return {
    worker, records, sent, deletedTokens,
    setNow(value) { clock = value; },
    timestamp
  };
}

const token = char => char.repeat(120);
const tokenRecord = (id, value) => ({ id, token: value });

test("outbox enqueue is deterministic and stores the event payload atomically", async () => {
  const h = harness();
  const id = eventDocumentId("order-1", "completed");
  const ref = { id };
  await h.worker.enqueueInTransaction({ create(_ref, data) { h.records.set(_ref.id, data); } }, {
    orderId: "order-1", userId: "user-1", outcome: "completed"
  });
  const event = h.records.get(id);
  assert.equal(event.status, "pending");
  assert.equal(event.uid, "user-1");
  assert.equal(event.orderId, "order-1");
  assert.equal(event.body, "تم الشحن بنجاح");
  assert.equal(event.attemptCount, 0);
});

test("duplicate enqueue for the same order outcome is rejected by the deterministic document ID", async () => {
  const h = harness();
  const id = eventDocumentId("order-duplicate", "completed");
  const transaction = {
    create(ref, data) {
      if (h.records.has(ref.id)) throw Object.assign(new Error("already exists"), { code: 6 });
      h.records.set(ref.id, data);
    }
  };
  const payload = { orderId: "order-duplicate", userId: "user-1", outcome: "completed" };
  await h.worker.enqueueInTransaction(transaction, payload);
  await assert.rejects(
    h.worker.enqueueInTransaction(transaction, payload),
    error => error.code === 6
  );
  assert.equal(h.records.size, 1);
  assert.ok(h.records.has(id));
});

test("partial FCM failure retries only devices that did not accept the message", async () => {
  const h = harness({
    tokens: [tokenRecord("device-a", token("a")), tokenRecord("device-b", token("b"))],
    responses: [
      message => ({
        successCount: 1, failureCount: 1,
        responses: [
          { success: true },
          { success: false, error: { code: "messaging/server-unavailable" } }
        ]
      }),
      message => ({
        successCount: 1, failureCount: 0,
        responses: [{ success: true }]
      })
    ]
  });
  const id = eventDocumentId("order-2", "completed");
  h.records.set(id, {
    orderId: "order-2", uid: "user-1", title: "ابن العرب ستور",
    body: "تم الشحن بنجاح", kind: "order", status: "pending",
    pendingTokenIds: null, attemptCount: 0, nextAttemptAt: h.timestamp(1_000_000)
  });
  const ref = { id, get: async () => ({ exists: true, data: () => ({ ...h.records.get(id) }) }), update: async patch => {
    const current = h.records.get(id);
    for (const [key, value] of Object.entries(patch)) {
      if (value === "__DELETE__") delete current[key]; else current[key] = value;
    }
  } };
  await h.worker.processOne(ref);
  assert.deepEqual(h.records.get(id).pendingTokenIds, ["device-b"]);
  h.setNow(1_061_000);
  await h.worker.processOne(ref);
  assert.deepEqual(h.sent, [[token("a"), token("b")], [token("b")]]);
  assert.equal(h.records.get(id).status, "sent");
});

test("no registered devices leaves the event pending for a later retry", async () => {
  const h = harness();
  const id = eventDocumentId("order-3", "completed");
  h.records.set(id, {
    orderId: "order-3", uid: "user-1", status: "pending",
    pendingTokenIds: null, attemptCount: 0, nextAttemptAt: h.timestamp(1_000_000)
  });
  const ref = { id, get: async () => ({ exists: true, data: () => ({ ...h.records.get(id) }) }), update: async patch => {
    Object.assign(h.records.get(id), patch);
  } };
  const result = await h.worker.processOne(ref);
  assert.equal(result.noTokens, true);
  assert.equal(h.records.get(id).status, "pending");
  assert.equal(h.records.get(id).pendingTokenIds, null);
});

test("empty device registrations are removed instead of silently counted as delivered", async () => {
  const h = harness({
    tokens: [
      tokenRecord("device-valid", token("v")),
      tokenRecord("device-malformed", "")
    ]
  });
  const id = eventDocumentId("order-5", "completed");
  h.records.set(id, {
    orderId: "order-5", uid: "user-1", title: "ابن العرب ستور",
    body: "تم الشحن بنجاح", kind: "order", status: "pending",
    pendingTokenIds: null, attemptCount: 0, nextAttemptAt: h.timestamp(1_000_000)
  });
  const ref = {
    id,
    async get() { return { exists: true, data: () => ({ ...h.records.get(id) }) }; },
    async update(patch) { Object.assign(h.records.get(id), patch); }
  };
  const result = await h.worker.processOne(ref);
  assert.equal(result.sent, 1);
  assert.equal(h.records.get(id).status, "sent");
  assert.deepEqual(h.deletedTokens, ["device-malformed"]);
  assert.deepEqual(h.sent, [[token("v")]]);
});

test("expired processing lease is reclaimed and the event is retried", async () => {
  const h = harness();
  const id = eventDocumentId("order-4", "completed");
  h.records.set(id, {
    orderId: "order-4", uid: "user-1", status: "processing",
    pendingTokenIds: null, attemptCount: 1, nextAttemptAt: h.timestamp(0),
    leaseUntil: h.timestamp(900_000)
  });
  const ref = {
    id,
    async get() { return { exists: true, data: () => ({ ...h.records.get(id) }) }; },
    async update(patch) { Object.assign(h.records.get(id), patch); }
  };
  const result = await h.worker.processOne(ref);
  assert.equal(result.noTokens, true);
  assert.equal(h.records.get(id).attemptCount, 2);
  assert.equal(h.records.get(id).status, "pending");
});

  const h = harness({
    tokens: [tokenRecord("device-a", token("a")), tokenRecord("device-b", token("b"))],
    responses: [
      message => ({
        successCount: 1, failureCount: 1,
        responses: [
          { success: true },
          { success: false, error: { code: "messaging/server-unavailable" } }
        ]
      }),
      message => ({
        successCount: 1, failureCount: 0,
        responses: [{ success: true }]
      })
    ]
  });
  const id = eventDocumentId("order-2", "completed");
  h.records.set(id, {
    orderId: "order-2", uid: "user-1", title: "ابن العرب ستور",
    body: "تم الشحن بنجاح", kind: "order", status: "pending",
    pendingTokenIds: null, attemptCount: 0, nextAttemptAt: h.timestamp(1_000_000)
  });
  const ref = { id, get: async () => ({ exists: true, data: () => ({ ...h.records.get(id) }) }), update: async patch => {
    const current = h.records.get(id);
    for (const [key, value] of Object.entries(patch)) {
      if (value === "__DELETE__") delete current[key]; else current[key] = value;
    }
  } };
  await h.worker.processOne(ref);
  assert.deepEqual(h.records.get(id).pendingTokenIds, ["device-b"]);
  h.setNow(1_061_000);
  await h.worker.processOne(ref);
  assert.deepEqual(h.sent, [[token("a"), token("b")], [token("b")]]);
  assert.equal(h.records.get(id).status, "sent");
});

test("no registered devices leaves the event pending for a later retry", async () => {
  const h = harness();
  const id = eventDocumentId("order-3", "completed");
  h.records.set(id, {
    orderId: "order-3", uid: "user-1", status: "pending",
    pendingTokenIds: null, attemptCount: 0, nextAttemptAt: h.timestamp(1_000_000)
  });
  const ref = { id, get: async () => ({ exists: true, data: () => ({ ...h.records.get(id) }) }), update: async patch => {
    Object.assign(h.records.get(id), patch);
  } };
  const result = await h.worker.processOne(ref);
  assert.equal(result.noTokens, true);
  assert.equal(h.records.get(id).status, "pending");
  assert.equal(h.records.get(id).pendingTokenIds, null);
});

test("empty device registrations are removed instead of silently counted as delivered", async () => {
  const h = harness({
    tokens: [
      tokenRecord("device-valid", token("v")),
      tokenRecord("device-malformed", "")
    ]
  });
  const id = eventDocumentId("order-5", "completed");
  h.records.set(id, {
    orderId: "order-5", uid: "user-1", title: "ابن العرب ستور",
    body: "تم الشحن بنجاح", kind: "order", status: "pending",
    pendingTokenIds: null, attemptCount: 0, nextAttemptAt: h.timestamp(1_000_000)
  });
  const ref = {
    id,
    async get() { return { exists: true, data: () => ({ ...h.records.get(id) }) }; },
    async update(patch) { Object.assign(h.records.get(id), patch); }
  };
  const result = await h.worker.processOne(ref);
  assert.equal(result.sent, 1);
  assert.equal(h.records.get(id).status, "sent");
  assert.deepEqual(h.deletedTokens, ["device-malformed"]);
  assert.deepEqual(h.sent, [[token("v")]]);
});

test("expired processing lease is reclaimed and the event is retried", async () => {
  const h = harness();
  const id = eventDocumentId("order-4", "completed");
  h.records.set(id, {
    orderId: "order-4", uid: "user-1", status: "processing",
    pendingTokenIds: null, attemptCount: 1, nextAttemptAt: h.timestamp(0),
    leaseUntil: h.timestamp(900_000)
  });
  const ref = {
    id,
    async get() { return { exists: true, data: () => ({ ...h.records.get(id) }) }; },
    async update(patch) { Object.assign(h.records.get(id), patch); }
  };
  const result = await h.worker.processOne(ref);
  assert.equal(result.noTokens, true);
  assert.equal(h.records.get(id).attemptCount, 2);
  assert.equal(h.records.get(id).status, "pending");
});
