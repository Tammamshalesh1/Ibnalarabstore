"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  safeEqualString,
  hashRefreshToken,
  createOpaqueToken,
  createAccessToken,
  verifyAccessToken
} = require("../yaahlan-phone-auth.cjs");
const { registerYaahlanPhoneAgentRoutes } = require("../yaahlan-phone-queue.cjs");

const SECRET = "unit-test-signing-secret-that-is-long-enough-32";
const DEVICE_ID = "11111111-1111-4111-8111-111111111111";
const SESSION_ID = "22222222-2222-4222-8222-222222222222";

test("creates a scoped one-hour JWT for the enrolled Yaahlan device", () => {
  const issued = createAccessToken({ deviceId: DEVICE_ID, sessionId: SESSION_ID, secret: SECRET, nowMs: 1_800_000_000_000 });
  const claims = verifyAccessToken(issued.token, SECRET, 1_800_000_000_000);
  assert.equal(claims.sub, DEVICE_ID);
  assert.equal(claims.sid, SESSION_ID);
  assert.equal(claims.scope, "yaahlan:phone-agent");
  assert.equal(issued.expiresAt - claims.iat, 3600);
});

test("rejects altered, malformed, expired, and wrongly signed access tokens", () => {
  const issued = createAccessToken({ deviceId: DEVICE_ID, sessionId: SESSION_ID, secret: SECRET, nowMs: 1_800_000_000_000 });
  assert.equal(verifyAccessToken(issued.token + "x", SECRET, 1_800_000_000_000), null);
  assert.equal(verifyAccessToken("not-a-jwt", SECRET, 1_800_000_000_000), null);
  assert.equal(verifyAccessToken(issued.token, SECRET + "-wrong", 1_800_000_000_000), null);
  assert.equal(verifyAccessToken(issued.token, SECRET, 1_800_003_601_000), null);
});

test("fails closed for invalid device IDs, weak signing keys, and excessive lifetimes", () => {
  assert.throws(() => createAccessToken({ deviceId: "device", sessionId: SESSION_ID, secret: SECRET }));
  assert.throws(() => createAccessToken({ deviceId: DEVICE_ID, sessionId: SESSION_ID, secret: "short" }));
  assert.throws(() => createAccessToken({ deviceId: DEVICE_ID, sessionId: SESSION_ID, secret: SECRET, ttlSeconds: 7200 }));
  assert.equal(verifyAccessToken("a.b.c", "short"), null);
});

test("refresh-token hashes are deterministic and opaque tokens are high entropy", () => {
  const first = createOpaqueToken();
  const second = createOpaqueToken();
  assert.equal(first.length, 64);
  assert.notEqual(first, second);
  assert.equal(hashRefreshToken(first), hashRefreshToken(first));
  assert.notEqual(hashRefreshToken(first), hashRefreshToken(second));
});

test("constant-time string comparison rejects empty and different values", () => {
  assert.equal(safeEqualString("secret", "secret"), true);
  assert.equal(safeEqualString("secret", "secret!"), false);
  assert.equal(safeEqualString("", ""), false);
});


function authRoute(db, admin = {}, extraDeps = {}) {
  const routes = new Map();
  const app = {
    get(path, ...handlers) { routes.set("GET " + path, handlers); },
    post(path, ...handlers) { routes.set("POST " + path, handlers); }
  };
  registerYaahlanPhoneAgentRoutes(app, {
    db, admin, planOrderSettlement() {}, istanbulDayKey() {},
    enqueueYaahlanPushInTransaction() {}, requireStoreCustomer() {}, requireStoreAdmin(_req, _res, next) { next(); },
    ...extraDeps
  });
  return routes;
}

async function runAuthMiddleware(handlers, token) {
  const [middleware] = handlers;
  const response = {
    headers: {},
    setHeader(key, value) { this.headers[key] = value; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; }
  };
  const request = { headers: { authorization: "Bearer " + token } };
  let calledNext = false;
  await new Promise((resolve, reject) => {
    const next = () => { calledNext = true; resolve(); };
    Promise.resolve(middleware(request, response, next)).then(resolve, reject);
  });
  return { request, response, calledNext };
}

test("route middleware accepts only an active enrolled device session", async () => {
  const previousSecret = process.env.YAAHLAN_PHONE_AGENT_JWT_SECRET;
  const previousLegacy = process.env.YAAHLAN_PHONE_AGENT_LEGACY_TOKEN_ENABLED;
  process.env.YAAHLAN_PHONE_AGENT_JWT_SECRET = SECRET;
  process.env.YAAHLAN_PHONE_AGENT_LEGACY_TOKEN_ENABLED = "false";
  const records = new Map([[DEVICE_ID, { active: true, sessionId: SESSION_ID }]]);
  const db = {
    collection(name) {
      assert.equal(name, "phoneAgentDevices");
      return { doc(id) { return { async get() {
        const value = records.get(id);
        return value ? { exists: true, data: () => value } : { exists: false };
      } }; } };
    }
  };
  const handlers = authRoute(db).get("GET /api/phone-agent/next");
  const issued = createAccessToken({ deviceId: DEVICE_ID, sessionId: SESSION_ID, secret: SECRET });
  const valid = await runAuthMiddleware(handlers, issued.token);
  assert.equal(valid.calledNext, true);
  assert.equal(valid.request.phoneAgent.sub, DEVICE_ID);
  assert.equal(valid.response.headers["Cache-Control"], "no-store");

  records.set(DEVICE_ID, { active: false, sessionId: SESSION_ID });
  const revoked = await runAuthMiddleware(handlers, issued.token);
  assert.equal(revoked.calledNext, false);
  assert.equal(revoked.response.statusCode, 401);

  records.set(DEVICE_ID, { active: true, sessionId: "33333333-3333-4333-8333-333333333333" });
  const rotated = await runAuthMiddleware(handlers, issued.token);
  assert.equal(rotated.calledNext, false);
  assert.equal(rotated.response.statusCode, 401);

  if (previousSecret === undefined) delete process.env.YAAHLAN_PHONE_AGENT_JWT_SECRET;
  else process.env.YAAHLAN_PHONE_AGENT_JWT_SECRET = previousSecret;
  if (previousLegacy === undefined) delete process.env.YAAHLAN_PHONE_AGENT_LEGACY_TOKEN_ENABLED;
  else process.env.YAAHLAN_PHONE_AGENT_LEGACY_TOKEN_ENABLED = previousLegacy;
});

test("route middleware rejects expired and forged JWTs before any Firestore lookup", async () => {
  const previousSecret = process.env.YAAHLAN_PHONE_AGENT_JWT_SECRET;
  const previousLegacy = process.env.YAAHLAN_PHONE_AGENT_LEGACY_TOKEN_ENABLED;
  process.env.YAAHLAN_PHONE_AGENT_JWT_SECRET = SECRET;
  process.env.YAAHLAN_PHONE_AGENT_LEGACY_TOKEN_ENABLED = "false";
  let reads = 0;
  const db = {
    collection() { return { doc() { return { async get() { reads += 1; return { exists: false }; } }; } }; }
  };
  const handlers = authRoute(db).get("GET /api/phone-agent/next");
  const issued = createAccessToken({ deviceId: DEVICE_ID, sessionId: SESSION_ID, secret: SECRET, nowMs: Date.now() - 7_200_000 });
  const expired = await runAuthMiddleware(handlers, issued.token);
  const forged = await runAuthMiddleware(handlers, issued.token + "tampered");
  assert.equal(expired.response.statusCode, 401);
  assert.equal(forged.response.statusCode, 401);
  assert.equal(reads, 0);
  if (previousSecret === undefined) delete process.env.YAAHLAN_PHONE_AGENT_JWT_SECRET;
  else process.env.YAAHLAN_PHONE_AGENT_JWT_SECRET = previousSecret;
  if (previousLegacy === undefined) delete process.env.YAAHLAN_PHONE_AGENT_LEGACY_TOKEN_ENABLED;
  else process.env.YAAHLAN_PHONE_AGENT_LEGACY_TOKEN_ENABLED = previousLegacy;
});


function fakeFirestore() {
  const collections = new Map();
  const keyOf = ref => ref.collectionName + "/" + ref.id;
  function snapshot(ref) {
    const value = collections.get(keyOf(ref));
    return {
      exists: value !== undefined,
      data: () => value ? { ...value } : undefined,
      get: key => value?.[key]
    };
  }
  function reference(collectionName, id) {
    return {
      collectionName, id,
      async get() { return snapshot(this); },
      async set(data, options) {
        const key = keyOf(this);
        collections.set(key, options?.merge ? { ...(collections.get(key) || {}), ...data } : { ...data });
      },
      async update(data) {
        const key = keyOf(this);
        if (!collections.has(key)) throw new Error("document does not exist");
        collections.set(key, { ...collections.get(key), ...data });
      }
    };
  }
  return {
    collection(name) {
      return { doc(id) { return reference(name, id); } };
    },
    async runTransaction(callback) {
      const tx = {
        async get(ref) { return snapshot(ref); },
        set(ref, data, options) {
          const key = keyOf(ref);
          collections.set(key, options?.merge ? { ...(collections.get(key) || {}), ...data } : { ...data });
        },
        update(ref, data) {
          const key = keyOf(ref);
          if (!collections.has(key)) throw new Error("document does not exist");
          collections.set(key, { ...collections.get(key), ...data });
        }
      };
      return callback(tx);
    },
    read(collectionName, id) {
      const value = collections.get(collectionName + "/" + id);
      return value ? { ...value } : null;
    }
  };
}

function fakeAdmin() {
  return { firestore: { FieldValue: { serverTimestamp: () => "SERVER_TIMESTAMP" } } };
}

async function invokeHandler(handler, request) {
  const response = {
    statusCode: 200,
    headers: {},
    setHeader(key, value) { this.headers[key] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
  await handler(request, response);
  return response;
}

test("bootstrap exchange enrolls one device and stores only a refresh-token hash", async () => {
  const previous = {
    bootstrap: process.env.YAAHLAN_PHONE_AGENT_TOKEN,
    jwt: process.env.YAAHLAN_PHONE_AGENT_JWT_SECRET,
    legacy: process.env.YAAHLAN_PHONE_AGENT_LEGACY_TOKEN_ENABLED
  };
  process.env.YAAHLAN_PHONE_AGENT_TOKEN = "bootstrap-credential-that-is-long-enough-for-testing";
  process.env.YAAHLAN_PHONE_AGENT_JWT_SECRET = SECRET;
  process.env.YAAHLAN_PHONE_AGENT_LEGACY_TOKEN_ENABLED = "false";
  const db = fakeFirestore();
  const routes = authRoute(db, fakeAdmin());
  const exchange = routes.get("POST /api/phone-agent/auth/exchange")[0];
  const response = await invokeHandler(exchange, {
    headers: { authorization: "Bearer " + process.env.YAAHLAN_PHONE_AGENT_TOKEN },
    body: { deviceId: DEVICE_ID, deviceName: "Test Android" }
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.ok, true);
  assert.equal(response.body.deviceId, DEVICE_ID);
  assert.equal(response.body.expiresIn, 3600);
  assert.equal(response.body.refreshToken.length, 64);
  assert.ok(verifyAccessToken(response.body.accessToken, SECRET));
  const saved = db.read("phoneAgentDevices", DEVICE_ID);
  assert.equal(saved.active, true);
  assert.equal(saved.deviceName, "Test Android");
  assert.equal(saved.refreshTokenHash, hashRefreshToken(response.body.refreshToken));
  assert.notEqual(saved.refreshTokenHash, response.body.refreshToken);
  assert.equal(db.read("phoneAgentControl", "activeDevice"), null);

  const secondDevice = await invokeHandler(exchange, {
    headers: { authorization: "Bearer " + process.env.YAAHLAN_PHONE_AGENT_TOKEN },
    body: { deviceId: "33333333-3333-4333-8333-333333333333", deviceName: "Replacement Android" }
  });
  assert.equal(secondDevice.statusCode, 200);
  assert.equal(secondDevice.body.ok, true);
  assert.equal(db.read("phoneAgentDevices", "33333333-3333-4333-8333-333333333333").active, true);

  const invalidPairing = await invokeHandler(exchange, {
    headers: { authorization: "Bearer wrong-bootstrap-value" },
    body: { deviceId: DEVICE_ID }
  });
  assert.equal(invalidPairing.statusCode, 401);

  if (previous.bootstrap === undefined) delete process.env.YAAHLAN_PHONE_AGENT_TOKEN;
  else process.env.YAAHLAN_PHONE_AGENT_TOKEN = previous.bootstrap;
  if (previous.jwt === undefined) delete process.env.YAAHLAN_PHONE_AGENT_JWT_SECRET;
  else process.env.YAAHLAN_PHONE_AGENT_JWT_SECRET = previous.jwt;
  if (previous.legacy === undefined) delete process.env.YAAHLAN_PHONE_AGENT_LEGACY_TOKEN_ENABLED;
  else process.env.YAAHLAN_PHONE_AGENT_LEGACY_TOKEN_ENABLED = previous.legacy;
});

test("refresh rotates both tokens, and revocation disables the device session", async () => {
  const previous = {
    bootstrap: process.env.YAAHLAN_PHONE_AGENT_TOKEN,
    jwt: process.env.YAAHLAN_PHONE_AGENT_JWT_SECRET,
    legacy: process.env.YAAHLAN_PHONE_AGENT_LEGACY_TOKEN_ENABLED
  };
  process.env.YAAHLAN_PHONE_AGENT_TOKEN = "bootstrap-credential-that-is-long-enough-for-testing";
  process.env.YAAHLAN_PHONE_AGENT_JWT_SECRET = SECRET;
  process.env.YAAHLAN_PHONE_AGENT_LEGACY_TOKEN_ENABLED = "false";
  const db = fakeFirestore();
  const routes = authRoute(db, fakeAdmin());
  const exchange = routes.get("POST /api/phone-agent/auth/exchange")[0];
  const first = await invokeHandler(exchange, {
    headers: { authorization: "Bearer " + process.env.YAAHLAN_PHONE_AGENT_TOKEN },
    body: { deviceId: DEVICE_ID, deviceName: "Test Android" }
  });
  const refresh = routes.get("POST /api/phone-agent/auth/refresh")[0];
  const rotated = await invokeHandler(refresh, {
    headers: {},
    body: { deviceId: DEVICE_ID, refreshToken: first.body.refreshToken }
  });
  assert.equal(rotated.statusCode, 200);
  assert.notEqual(rotated.body.accessToken, first.body.accessToken);
  assert.notEqual(rotated.body.refreshToken, first.body.refreshToken);
  const rotatedClaims = verifyAccessToken(rotated.body.accessToken, SECRET);
  assert.ok(rotatedClaims);
  assert.equal(db.read("phoneAgentDevices", DEVICE_ID).sessionId, rotatedClaims.sid);
  assert.equal(db.read("phoneAgentDevices", DEVICE_ID).refreshTokenHash, hashRefreshToken(rotated.body.refreshToken));

  const replay = await invokeHandler(refresh, {
    headers: {},
    body: { deviceId: DEVICE_ID, refreshToken: first.body.refreshToken }
  });
  assert.equal(replay.statusCode, 401);

  const [middleware, revoke] = routes.get("POST /api/phone-agent/auth/revoke");
  const request = { headers: { authorization: "Bearer " + rotated.body.accessToken } };
  const response = {
    statusCode: 200,
    setHeader() {},
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
  let nextCalled = false;
  await middleware(request, response, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
  await revoke(request, response);
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.revoked, true);
  assert.equal(db.read("phoneAgentDevices", DEVICE_ID).active, false);
  assert.equal(db.read("phoneAgentControl", "activeDevice"), null);

  const revokedRequest = { headers: { authorization: "Bearer " + rotated.body.accessToken } };
  const revokedResponse = await runAuthMiddleware(routes.get("GET /api/phone-agent/next"), rotated.body.accessToken);
  assert.equal(revokedResponse.calledNext, false);
  assert.equal(revokedResponse.response.statusCode, 401);

  if (previous.bootstrap === undefined) delete process.env.YAAHLAN_PHONE_AGENT_TOKEN;
  else process.env.YAAHLAN_PHONE_AGENT_TOKEN = previous.bootstrap;
  if (previous.jwt === undefined) delete process.env.YAAHLAN_PHONE_AGENT_JWT_SECRET;
  else process.env.YAAHLAN_PHONE_AGENT_JWT_SECRET = previous.jwt;
  if (previous.legacy === undefined) delete process.env.YAAHLAN_PHONE_AGENT_LEGACY_TOKEN_ENABLED;
  else process.env.YAAHLAN_PHONE_AGENT_LEGACY_TOKEN_ENABLED = previous.legacy;
});


test("store admin can revoke the paired device independently of the phone", async () => {
  const previous = {
    bootstrap: process.env.YAAHLAN_PHONE_AGENT_TOKEN,
    jwt: process.env.YAAHLAN_PHONE_AGENT_JWT_SECRET,
    legacy: process.env.YAAHLAN_PHONE_AGENT_LEGACY_TOKEN_ENABLED
  };
  process.env.YAAHLAN_PHONE_AGENT_TOKEN = "bootstrap-credential-that-is-long-enough-for-testing";
  process.env.YAAHLAN_PHONE_AGENT_JWT_SECRET = SECRET;
  process.env.YAAHLAN_PHONE_AGENT_LEGACY_TOKEN_ENABLED = "false";
  const db = fakeFirestore();
  const routes = authRoute(db, fakeAdmin());
  const exchange = routes.get("POST /api/phone-agent/auth/exchange")[0];
  const paired = await invokeHandler(exchange, {
    headers: { authorization: "Bearer " + process.env.YAAHLAN_PHONE_AGENT_TOKEN },
    body: { deviceId: DEVICE_ID, deviceName: "Dedicated Yaahlan phone" }
  });
  const [adminGuard, adminRevoke] = routes.get("POST /api/phone-agent/auth/admin/revoke/:deviceId");
  const request = { params: { deviceId: DEVICE_ID }, storeAdminUid: "store-owner" };
  const response = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
  let authorized = false;
  adminGuard(request, response, () => { authorized = true; });
  assert.equal(authorized, true);
  await adminRevoke(request, response);
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.revoked, true);
  assert.equal(db.read("phoneAgentDevices", DEVICE_ID).active, false);
  assert.equal(db.read("phoneAgentDevices", DEVICE_ID).revokedBy, "store-owner");

  const notFound = await invokeHandler(adminRevoke, {
    params: { deviceId: "44444444-4444-4444-8444-444444444444" },
    storeAdminUid: "store-owner"
  });
  assert.equal(notFound.statusCode, 404);

  if (previous.bootstrap === undefined) delete process.env.YAAHLAN_PHONE_AGENT_TOKEN;
  else process.env.YAAHLAN_PHONE_AGENT_TOKEN = previous.bootstrap;
  if (previous.jwt === undefined) delete process.env.YAAHLAN_PHONE_AGENT_JWT_SECRET;
  else process.env.YAAHLAN_PHONE_AGENT_JWT_SECRET = previous.jwt;
  if (previous.legacy === undefined) delete process.env.YAAHLAN_PHONE_AGENT_LEGACY_TOKEN_ENABLED;
  else process.env.YAAHLAN_PHONE_AGENT_LEGACY_TOKEN_ENABLED = previous.legacy;
});



test("insufficient merchant balance sends one deduplicated urgent admin alert and leaves the order queued", async () => {
  const previousToken = process.env.YAAHLAN_PHONE_AGENT_TOKEN;
  const previousLegacy = process.env.YAAHLAN_PHONE_AGENT_LEGACY_TOKEN_ENABLED;
  process.env.YAAHLAN_PHONE_AGENT_TOKEN = "legacy-test-agent-token-that-is-long-enough-for-this-test";
  delete process.env.YAAHLAN_PHONE_AGENT_LEGACY_TOKEN_ENABLED;

  const db = fakeFirestore();
  const orderId = "55555555-5555-4555-8555-555555555555";
  const { SERVICE_ID, PROVIDER } = require("../yaahlan-direct-service.cjs");
  await db.collection("phoneTopupQueue").doc(orderId).set({
    orderId, serviceId: SERVICE_ID, diamonds: 10000, status: "queued"
  });
  await db.collection("orders").doc(orderId).set({
    displayId: 812, serviceId: SERVICE_ID, executionChannel: PROVIDER, status: "processing"
  });

  const delivered = new Set();
  const notifications = [];
  const routes = authRoute(db, fakeAdmin(), {
    sendEventNotification: async (eventId, message) => {
      if (delivered.has(eventId)) return false;
      delivered.add(eventId);
      notifications.push({ eventId, message });
      return true;
    }
  });
  const [middleware, handler] = routes.get("POST /api/phone-agent/orders/:orderId/merchant-balance-low");

  async function submit(currentBalance, requiredBalance) {
    const request = {
      headers: { authorization: "Bearer " + process.env.YAAHLAN_PHONE_AGENT_TOKEN },
      params: { orderId },
      body: { currentBalance, requiredBalance }
    };
    const response = {
      statusCode: 200,
      headers: {},
      setHeader(key, value) { this.headers[key] = value; },
      status(code) { this.statusCode = code; return this; },
      json(body) { this.body = body; return this; }
    };
    let authorized = false;
    await middleware(request, response, () => { authorized = true; });
    assert.equal(authorized, true);
    await handler(request, response);
    return response;
  }

  const first = await submit(328, 10000);
  assert.equal(first.statusCode, 200);
  assert.equal(first.body.ok, true);
  assert.equal(first.body.notified, true);
  assert.equal(first.body.shortage, 9672);
  assert.equal(notifications.length, 1);
  assert.match(notifications[0].message, /328/);
  assert.match(notifications[0].message, /10,000/);
  assert.match(notifications[0].message, /9,672/);
  assert.doesNotMatch(notifications[0].message, /Alayham|supplier|ربح|نسبة/);

  const repeated = await submit(328, 10000);
  assert.equal(repeated.statusCode, 200);
  assert.equal(repeated.body.notified, false);
  assert.equal(notifications.length, 1);
  assert.equal(db.read("phoneTopupQueue", orderId).status, "queued");
  assert.equal(db.read("orders", orderId).status, "processing");

  if (previousToken === undefined) delete process.env.YAAHLAN_PHONE_AGENT_TOKEN;
  else process.env.YAAHLAN_PHONE_AGENT_TOKEN = previousToken;
  if (previousLegacy === undefined) delete process.env.YAAHLAN_PHONE_AGENT_LEGACY_TOKEN_ENABLED;
  else process.env.YAAHLAN_PHONE_AGENT_LEGACY_TOKEN_ENABLED = previousLegacy;
});
