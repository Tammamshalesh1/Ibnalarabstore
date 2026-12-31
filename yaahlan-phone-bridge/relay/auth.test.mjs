"use strict";

import test from "node:test";
import assert from "node:assert/strict";
import { isAllowedGoogleOwner, isDedicatedBridgeProject } from "./auth.mjs";

test("accepts only the exact verified allowlisted Google email", () => {
  assert.equal(isAllowedGoogleOwner({
    oauth: { providerId: "google", profile: { email: "xqxq9176@gmail.com", email_verified: true } }
  }, "xqxq9176@gmail.com"), true);
});

test("rejects a different Google email even when verified", () => {
  assert.equal(isAllowedGoogleOwner({
    oauth: { providerId: "google", profile: { email: "other@example.com", email_verified: true } }
  }, "xqxq9176@gmail.com"), false);
});

test("rejects an unverified matching Google email", () => {
  assert.equal(isAllowedGoogleOwner({
    oauth: { providerId: "google", profile: { email: "xqxq9176@gmail.com", email_verified: false } }
  }, "xqxq9176@gmail.com"), false);
});

test("rejects every non-Google identity provider", () => {
  assert.equal(isAllowedGoogleOwner({
    oauth: { providerId: "github", profile: { email: "xqxq9176@gmail.com", email_verified: true } }
  }, "xqxq9176@gmail.com"), false);
});

test("rejects missing or malformed provider email", () => {
  assert.equal(isAllowedGoogleOwner(null, "xqxq9176@gmail.com"), false);
  assert.equal(isAllowedGoogleOwner({ oauth: { providerId: "google", profile: {} } }, "xqxq9176@gmail.com"), false);
  assert.equal(isAllowedGoogleOwner({ oauth: { providerId: "google", profile: { email: 42, email_verified: true } } }, "xqxq9176@gmail.com"), false);
});

test("rejects the production store Firebase project for bridge auth storage", for bridge auth storage", () => {
  assert.equal(isDedicatedBridgeProject("ibnalarabstore-d92cf"), false);
  assert.equal(isDedicatedBridgeProject(""), false);
  assert.equal(isDedicatedBridgeProject("yaahlan-bridge-auth"), true);
});
