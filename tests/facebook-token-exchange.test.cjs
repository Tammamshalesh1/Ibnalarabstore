const test = require("node:test");
const assert = require("node:assert/strict");
const { exchangeFacebookPageToken, REQUIRED_PERMISSIONS } = require("../facebook-token-exchange.cjs");

const env = {
  FACEBOOK_APP_ID: "app-id",
  FACEBOOK_APP_SECRET: "app-secret-test-only",
  FACEBOOK_PAGE_ID: "106093911383974",
  FACEBOOK_GRAPH_API_VERSION: "v27.0"
};

function response(payload, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => payload };
}

function successfulFetch(calls = []) {
  return async (url, options) => {
    calls.push({ url: String(url), options });
    const parsed = new URL(String(url));
    if (parsed.pathname.endsWith("/oauth/access_token")) {
      assert.equal(parsed.searchParams.get("grant_type"), "fb_exchange_token");
      assert.equal(parsed.searchParams.get("client_id"), env.FACEBOOK_APP_ID);
      assert.equal(parsed.searchParams.get("client_secret"), env.FACEBOOK_APP_SECRET);
      return response({ access_token: "long-lived-user-token-1234567890", expires_in: 5184000 });
    }
    if (parsed.pathname.endsWith("/me/permissions")) {
      return response({ data: REQUIRED_PERMISSIONS.map(permission => ({ permission, status: "granted" })) });
    }
    if (parsed.pathname.endsWith("/me/accounts")) {
      return response({ data: [{ id: env.FACEBOOK_PAGE_ID, name: "Internet Türkiye", access_token: "page-token-12345678901234567890" }] });
    }
    if (parsed.pathname.endsWith("/" + env.FACEBOOK_PAGE_ID)) {
      return response({ id: env.FACEBOOK_PAGE_ID, name: "Internet Türkiye" });
    }
    if (parsed.pathname.endsWith("/published_posts")) return response({ data: [] });
    if (parsed.pathname.endsWith("/debug_token")) return response({ data: { is_valid: true, app_id: env.FACEBOOK_APP_ID, type: "PAGE", expires_at: 0, data_access_expires_at: 0 } });
    throw new Error("Unexpected Graph API request: " + parsed.pathname);
  };
}

test("exchanges a user token and validates the configured Page without publishing", async () => {
  const calls = [];
  const result = await exchangeFacebookPageToken({
    userAccessToken: "short-lived-user-token-123456789",
    env,
    fetchImpl: successfulFetch(calls)
  });
  assert.equal(result.pageId, env.FACEBOOK_PAGE_ID);
  assert.equal(result.pageName, "Internet Türkiye");
  assert.equal(result.pageAccessToken, "page-token-12345678901234567890");
  assert.equal(result.userTokenExpiresIn, 5184000);
  assert.equal(result.pageTokenExpiresAt, 0);
  assert.equal(result.dataAccessExpiresAt, 0);
  assert.deepEqual(result.grantedPermissions, REQUIRED_PERMISSIONS);
  assert.equal(calls.length, 6);
  assert.equal(calls.some(call => call.url.includes("/feed")), false);
});

test("rejects a user token missing required Page permissions", async () => {
  const fetchImpl = async url => {
    const parsed = new URL(String(url));
    if (parsed.pathname.endsWith("/oauth/access_token")) return response({ access_token: "long-lived-user-token-1234567890" });
    return response({ data: [{ permission: "pages_show_list", status: "granted" }] });
  };
  await assert.rejects(
    exchangeFacebookPageToken({ userAccessToken: "short-lived-user-token-123456789", env, fetchImpl }),
    error => error.code === "FACEBOOK_TOKEN_EXCHANGE_MISSING_PERMISSIONS" &&
      error.missingPermissions.includes("pages_manage_posts")
  );
});

test("rejects a response that does not include the configured Page", async () => {
  const fetchImpl = async url => {
    const parsed = new URL(String(url));
    if (parsed.pathname.endsWith("/oauth/access_token")) return response({ access_token: "long-lived-user-token-1234567890" });
    if (parsed.pathname.endsWith("/me/permissions")) {
      return response({ data: REQUIRED_PERMISSIONS.map(permission => ({ permission, status: "granted" })) });
    }
    return response({ data: [{ id: "another-page", name: "Other", access_token: "another-page-token-1234567890" }] });
  };
  await assert.rejects(
    exchangeFacebookPageToken({ userAccessToken: "short-lived-user-token-123456789", env, fetchImpl }),
    { code: "FACEBOOK_TOKEN_EXCHANGE_PAGE_NOT_FOUND" }
  );
});

test("requires server-side app credentials and target Page ID", async () => {
  await assert.rejects(
    exchangeFacebookPageToken({ userAccessToken: "short-lived-user-token-123456789", env: {}, fetchImpl: async () => response({}) }),
    { code: "FACEBOOK_TOKEN_EXCHANGE_NOT_CONFIGURED" }
  );
});
