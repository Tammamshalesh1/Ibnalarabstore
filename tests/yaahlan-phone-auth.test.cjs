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


function authRoute(db) {
  const routes = new Map();
  const app = {
    get(path, ...handlers) { routes.set("GET " + path, handlers); },
    post(path, ...handlers) { routes.set("POST " + path, handlers); }
  };
  registerYaahlanPhoneAgentRoutes(app, {
    db, admin: {}, planOrderSettlement() {}, istanbulDayKey() {},
    enqueueYaahlanPushInTransaction() {}, requireStoreCustomer() {}
  });
  return routes.get("GET /api/phone-agent/next");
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
  const handlers = authRoute(db);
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
  const handlers = authRoute(db);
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
