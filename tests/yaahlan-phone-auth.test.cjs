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
