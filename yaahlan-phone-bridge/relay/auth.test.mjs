"use strict";

import test from "node:test";
import assert from "node:assert/strict";
import { isAllowedGoogleOwner, isDedicatedBridgeProject } from "./auth.mjs";

const OWNER_EMAIL = "xqxq9176@gmail.com";
const OWNER_SUB = "google-owner-subject-immutable";

test("accepts only the exact verified Google email and immutable subject", () => {
  assert.equal(isAllowedGoogleOwner({
    oauth: { providerId: "google", profile: { sub: OWNER_SUB, email: OWNER_EMAIL, email_verified: true } }
  }, OWNER_EMAIL, OWNER_SUB), true);
});

test("rejects a different Google email even when verified", () => {
  assert.equal(isAllowedGoogleOwner({
    oauth: { providerId: "google", profile: { sub: OWNER_SUB, email: "other@example.com", email_verified: true } }
  }, OWNER_EMAIL, OWNER_SUB), false);
});

test("rejects a different Google subject even when the email matches", () => {
  assert.equal(isAllowedGoogleOwner({
    oauth: { providerId: "google", profile: { sub: "different-google-subject", email: OWNER_EMAIL, email_verified: true } }
  }, OWNER_EMAIL, OWNER_SUB), false);
});

test("rejects a missing Google subject even when the email matches", () => {
  assert.equal(isAllowedGoogleOwner({
    oauth: { providerId: "google", profile: { email: OWNER_EMAIL, email_verified: true } }
  }, OWNER_EMAIL, OWNER_SUB), false);
});

test("rejects an unverified matching Google identity", () => {
  assert.equal(isAllowedGoogleOwner({
    oauth: { providerId: "google", profile: { sub: OWNER_SUB, email: OWNER_EMAIL, email_verified: false } }
  }, OWNER_EMAIL, OWNER_SUB), false);
});

test("rejects every non-Google identity provider", () => {
  assert.equal(isAllowedGoogleOwner({
    oauth: { providerId: "github", profile: { sub: OWNER_SUB, email: OWNER_EMAIL, email_verified: true } }
  }, OWNER_EMAIL, OWNER_SUB), false);
});

test("rejects missing or malformed provider email", () => {
  assert.equal(isAllowedGoogleOwner(null, OWNER_EMAIL, OWNER_SUB), false);
  assert.equal(isAllowedGoogleOwner({ oauth: { providerId: "google", profile: {} } }, OWNER_EMAIL, OWNER_SUB), false);
  assert.equal(isAllowedGoogleOwner({
    oauth: { providerId: "google", profile: { sub: OWNER_SUB, email: 42, email_verified: true } }
  }, OWNER_EMAIL, OWNER_SUB), false);
});

test("rejects the production store Firebase project for bridge auth storage", () => {
  assert.equal(isDedicatedBridgeProject("ibnalarabstore-d92cf"), false);
  assert.equal(isDedicatedBridgeProject(""), false);
  assert.equal(isDedicatedBridgeProject("yaahlan-bridge-auth"), true);
});
