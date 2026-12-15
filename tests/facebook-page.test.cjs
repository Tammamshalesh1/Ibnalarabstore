const test = require("node:test");
const assert = require("node:assert/strict");
const {
  getFacebookConfig,
  validateFacebookConfig,
  checkFacebookPage,
  publishFacebookPagePost
} = require("../facebook-page.cjs");

const env = {
  FACEBOOK_PAGE_ID: "123456789",
  FACEBOOK_PAGE_ACCESS_TOKEN: "test-page-token",
  FACEBOOK_GRAPH_API_VERSION: "v27.0"
};

test("Facebook config is read from environment and never requires Firebase", () => {
  assert.deepEqual(getFacebookConfig(env), {
    pageId: "123456789",
    pageAccessToken: "test-page-token",
    graphApiVersion: "v27.0"
  });
});

test("missing credentials fail closed", () => {
  assert.throws(() => validateFacebookConfig(getFacebookConfig({})), { code: "FACEBOOK_NOT_CONFIGURED" });
});

test("invalid Graph API version is rejected", () => {
  assert.throws(() => validateFacebookConfig({
    pageId: "123",
    pageAccessToken: "token",
    graphApiVersion: "latest"
  }), { code: "FACEBOOK_INVALID_API_VERSION" });
});

test("page identity check confirms the configured page", async (t) => {
  const originalFetch = global.fetch;
  t.after(() => { global.fetch = originalFetch; });
  global.fetch = async (url) => {
    assert.match(String(url), /graph\.facebook\.com\/v27\.0\/123456789/);
    return { ok: true, json: async () => ({ id: "123456789", name: "Demo Page" }) };
  };
  assert.deepEqual(await checkFacebookPage(env), { id: "123456789", name: "Demo Page" });
});

test("page publishing sends a text post to the Page feed", async (t) => {
  const originalFetch = global.fetch;
  t.after(() => { global.fetch = originalFetch; });
  global.fetch = async (url, options) => {
    assert.match(String(url), /graph\.facebook\.com\/v27\.0\/123456789\/feed$/);
    assert.equal(options.method, "POST");
    const body = new URLSearchParams(options.body);
    assert.equal(body.get("message"), "Test post");
    assert.equal(body.get("access_token"), "test-page-token");
    return { ok: true, json: async () => ({ id: "123456789_987" }) };
  };
  assert.deepEqual(await publishFacebookPagePost({ message: "Test post" }, env), { id: "123456789_987" });
});

test("publishing rejects non-HTTPS links before making a request", async () => {
  await assert.rejects(
    publishFacebookPagePost({ message: "Test", link: "http://example.com" }, env),
    { code: "FACEBOOK_INVALID_LINK" }
  );
});
