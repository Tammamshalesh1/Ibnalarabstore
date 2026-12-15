const test = require("node:test");
const assert = require("node:assert/strict");
const {
  getFacebookConfig,
  validateFacebookConfig,
  checkFacebookPage,
  getLatestFacebookPagePost,
  getRecentFacebookPagePosts,
  getFacebookPostCooldownMs,
  extractFacebookPostMessage,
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

test("Meta Graph API failures expose safe diagnostic fields without leaking access tokens", async (t) => {
  const originalFetch = global.fetch;
  t.after(() => { global.fetch = originalFetch; });
  global.fetch = async () => ({
    ok: false,
    status: 403,
    json: async () => ({
      error: {
        message: "Invalid OAuth access token: test-page-token; access_token=test-page-token",
        type: "OAuthException",
        code: 190,
        error_subcode: 463
      }
    })
  });
  await assert.rejects(checkFacebookPage(env), error => {
    assert.equal(error.code, "FACEBOOK_API_ERROR");
    assert.equal(error.facebookOperation, "page_identity");
    assert.equal(error.facebookHttpStatus, 403);
    assert.equal(error.facebookCode, 190);
    assert.equal(error.facebookSubcode, 463);
    assert.equal(error.facebookType, "OAuthException");
    assert.match(error.facebookMessage, /\\[REDACTED\\]/);
    assert.doesNotMatch(error.facebookMessage, /test-page-token/);
    assert.equal(error.message, "Facebook Graph API request failed.");
    return true;
  });
});

test("Facebook post command parsing preserves paragraph and line breaks", () => {
  const message = extractFacebookPostMessage(
    "/fbpost\nعنوان المنشور\n\nالفقرة الأولى\nالسطر الثاني\n\nواتساب: 0536 630 38 97"
  );
  assert.equal(message, "عنوان المنشور\n\nالفقرة الأولى\nالسطر الثاني\n\nواتساب: 0536 630 38 97");
});

test("Facebook post command parsing supports bot mentions and keeps internal spacing", () => {
  assert.equal(
    extractFacebookPostMessage("/fbpost@IbnAlArabStoreBot  عنوان  مع  مسافات\nسطر جديد"),
    "عنوان  مع  مسافات\nسطر جديد"
  );
  assert.equal(extractFacebookPostMessage("not a Facebook command"), "");
});

test("page publishing preserves multiline text in the Graph API message field", async (t) => {
  const originalFetch = global.fetch;
  t.after(() => { global.fetch = originalFetch; });
  const multiline = "عنوان\n\nفقرة أولى\nالسطر الثاني";
  global.fetch = async (_url, options) => {
    const body = new URLSearchParams(options.body);
    assert.equal(body.get("message"), multiline);
    return { ok: true, json: async () => ({ id: "123456789_988" }) };
  };
  assert.deepEqual(await publishFacebookPagePost({ message: multiline }, env), { id: "123456789_988" });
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

test("latest published Page post timestamp is read without posting", async (t) => {
  const originalFetch = global.fetch;
  t.after(() => { global.fetch = originalFetch; });
  global.fetch = async (url, options) => {
    assert.match(String(url), /123456789\/published_posts\?/);
    assert.equal(options.method, undefined);
    return { ok: true, json: async () => ({ data: [{ created_time: "2026-12-15T10:00:00+0000" }] }) };
  };
  const latest = await getLatestFacebookPagePost(env);
  assert.equal(latest.createdTime, "2026-12-15T10:00:00+0000");
  assert.equal(latest.timestamp, Date.parse("2026-12-15T10:00:00+0000"));
});

test("empty published Page history is allowed", async (t) => {
  const originalFetch = global.fetch;
  t.after(() => { global.fetch = originalFetch; });
  global.fetch = async () => ({ ok: true, json: async () => ({ data: [] }) });
  assert.equal(await getLatestFacebookPagePost(env), null);
});

test("invalid published Page history fails closed", async (t) => {
  const originalFetch = global.fetch;
  t.after(() => { global.fetch = originalFetch; });
  global.fetch = async () => ({ ok: true, json: async () => ({ data: [{ created_time: "not-a-date" }] }) });
  await assert.rejects(getLatestFacebookPagePost(env), { code: "FACEBOOK_INVALID_POST_HISTORY" });
});

test("post cooldown has a safe default and a five-minute minimum", () => {
  assert.equal(getFacebookPostCooldownMs(undefined), 30 * 60 * 1000);
  assert.equal(getFacebookPostCooldownMs("1000"), 5 * 60 * 1000);
  assert.equal(getFacebookPostCooldownMs("3600000"), 60 * 60 * 1000);
  assert.equal(getFacebookPostCooldownMs("invalid"), 30 * 60 * 1000);
});

test("recent published Page history returns messages and timestamps for deduplication", async (t) => {
  const originalFetch = global.fetch;
  t.after(() => { global.fetch = originalFetch; });
  global.fetch = async (url) => {
    assert.match(String(url), /fields=message%2Ccreated_time/);
    assert.match(String(url), /limit=100/);
    return {
      ok: true,
      json: async () => ({ data: [
        { message: "Post one", created_time: "2026-12-15T10:00:00+0000" },
        { message: "Post two", created_time: "2026-12-15T07:00:00+0000" }
      ] })
    };
  };
  const history = await getRecentFacebookPagePosts(env);
  assert.equal(history.length, 2);
  assert.equal(history[0].message, "Post one");
  assert.equal(history[0].timestamp, Date.parse("2026-12-15T10:00:00+0000"));
});

test("recent published Page history fails closed when Meta returns malformed data", async (t) => {
  const originalFetch = global.fetch;
  t.after(() => { global.fetch = originalFetch; });
  global.fetch = async () => ({ ok: true, json: async () => ({ data: [{ message: "Missing timestamp" }] }) });
  await assert.rejects(getRecentFacebookPagePosts(env), { code: "FACEBOOK_INVALID_POST_HISTORY" });
});
