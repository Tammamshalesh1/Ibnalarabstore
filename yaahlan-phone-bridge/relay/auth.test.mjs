"use strict";

import test from "node:test";
import assert from "node:assert/strict";
import { isAllowedGoogleOwner, isDedicatedBridgeProject } from "./auth.mjs";

test("accepts only the exact allowlisted Google OIDC subject", () => {
  assert.equal(isAllowedGoogleOwner({
    oauth: { providerId: "google", profile: { sub: "google-owner-sub-12345" } }
  }, "google-owner-sub-12345"), true);
});

test("rejects a different Google subject even when email is identical", () => {
  assert.equal(isAllowedGoogleOwner({
    oauth: {
      providerId: "google",
      profile: { sub: "different-sub", email: "owner@example.invalid" }
    }
  }, "google-owner-sub-12345"), false);
});

test("rejects every non-Google identity provider", () => {
  assert.equal(isAllowedGoogleOwner({
    oauth: { providerId: "github", profile: { sub: "google-owner-sub-12345" } }
  }, "google-owner-sub-12345"), false);
});

test("rejects missing or malformed provider subjects", () => {
  assert.equal(isAllowedGoogleOwner(null, "google-owner-sub-12345"), false);
  assert.equal(isAllowedGoogleOwner({ oauth: { providerId: "google", profile: {} } }, "google-owner-sub-12345"), false);
  assert.equal(isAllowedGoogleOwner({ oauth: { providerId: "google", profile: { sub: 42 } } }, "google-owner-sub-12345"), false);
});

test("rejects the production store Firebase project for bridge auth storage", () => {
  assert.equal(isDedicatedBridgeProject("ibnalarabstore-d92cf"), false);
  assert.equal(isDedicatedBridgeProject(""), false);
  assert.equal(isDedicatedBridgeProject("yaahlan-bridge-auth"), true);
});
