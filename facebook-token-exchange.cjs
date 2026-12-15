const DEFAULT_GRAPH_API_VERSION = "v27.0";
const REQUIRED_PERMISSIONS = ["pages_show_list", "pages_read_engagement", "pages_manage_posts"];

function makeError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

async function graphGet(path, params, fetchImpl, operation) {
  const query = new URLSearchParams(params);
  const response = await fetchImpl("https://graph.facebook.com/" + path + "?" + query.toString(), {
    method: "GET",
    headers: { Accept: "application/json" }
  });
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw makeError("FACEBOOK_TOKEN_EXCHANGE_INVALID_RESPONSE", "Meta returned an unreadable response during token verification.");
  }
  if (!response.ok || payload?.error) {
    const error = makeError("FACEBOOK_TOKEN_EXCHANGE_API_ERROR", "Meta rejected the token exchange or verification request.");
    error.operation = operation;
    error.httpStatus = response.status || null;
    error.facebookCode = payload?.error?.code ?? null;
    error.facebookSubcode = payload?.error?.error_subcode ?? null;
    throw error;
  }
  return payload;
}

async function exchangeFacebookPageToken({ userAccessToken, env = process.env, fetchImpl = fetch } = {}) {
  const shortToken = String(userAccessToken || "").trim();
  const appId = String(env.FACEBOOK_APP_ID || "").trim();
  const appSecret = String(env.FACEBOOK_APP_SECRET || "").trim();
  const pageId = String(env.FACEBOOK_PAGE_ID || "").trim();
  const version = String(env.FACEBOOK_GRAPH_API_VERSION || DEFAULT_GRAPH_API_VERSION).trim();

  if (!appId || !appSecret || !pageId) {
    throw makeError("FACEBOOK_TOKEN_EXCHANGE_NOT_CONFIGURED", "Facebook app credentials or target Page ID are not configured.");
  }
  if (!version.startsWith("v") || version.slice(1).split(".").length !== 2 || !version.slice(1).split(".").every(part => part.length > 0 && [...part].every(char => char >= "0" && char <= "9"))) {
    throw makeError("FACEBOOK_TOKEN_EXCHANGE_INVALID_VERSION", "Facebook Graph API version is invalid.");
  }
  if (shortToken.length < 20 || shortToken.length > 4096 || [...shortToken].some(char => char <= " ")) {
    throw makeError("FACEBOOK_TOKEN_EXCHANGE_INVALID_INPUT", "Provide a valid short-lived User Access Token.");
  }

  const exchanged = await graphGet(version + "/oauth/access_token", {
    grant_type: "fb_exchange_token",
    client_id: appId,
    client_secret: appSecret,
    fb_exchange_token: shortToken
  }, fetchImpl, "exchange");
  const longLivedUserToken = String(exchanged.access_token || "");
  if (longLivedUserToken.length < 20) {
    throw makeError("FACEBOOK_TOKEN_EXCHANGE_MISSING_USER_TOKEN", "Meta did not return a long-lived User Access Token.");
  }

  const permissionsPayload = await graphGet(version + "/me/permissions", {
    access_token: longLivedUserToken
  }, fetchImpl, "permissions");
  const granted = new Set((Array.isArray(permissionsPayload.data) ? permissionsPayload.data : [])
    .filter(item => item?.status === "granted")
    .map(item => String(item.permission || "")));
  const missingPermissions = REQUIRED_PERMISSIONS.filter(permission => !granted.has(permission));
  if (missingPermissions.length) {
    const error = makeError("FACEBOOK_TOKEN_EXCHANGE_MISSING_PERMISSIONS", "The User Access Token is missing required Page permissions.");
    error.missingPermissions = missingPermissions;
    throw error;
  }

  const accounts = await graphGet(version + "/me/accounts", {
    fields: "id,name,access_token",
    limit: "100",
    access_token: longLivedUserToken
  }, fetchImpl, "page_accounts");
  const page = (Array.isArray(accounts.data) ? accounts.data : [])
    .find(item => String(item?.id || "") === pageId && String(item?.access_token || "").length >= 20);
  if (!page) {
    throw makeError("FACEBOOK_TOKEN_EXCHANGE_PAGE_NOT_FOUND", "The configured Facebook Page was not returned for this user.");
  }

  const identity = await graphGet(version + "/" + encodeURIComponent(pageId), {
    fields: "id,name",
    access_token: String(page.access_token)
  }, fetchImpl, "page_identity");
  if (String(identity.id || "") !== pageId || !identity.name) {
    throw makeError("FACEBOOK_TOKEN_EXCHANGE_PAGE_MISMATCH", "Meta returned a different or incomplete Page identity.");
  }

  await graphGet(version + "/" + encodeURIComponent(pageId) + "/published_posts", {
    fields: "id,created_time",
    limit: "1",
    access_token: String(page.access_token)
  }, fetchImpl, "published_posts_read_check");

  const debug = await graphGet(version + "/debug_token", {
    input_token: String(page.access_token),
    access_token: appId + "|" + appSecret
  }, fetchImpl, "page_token_debug");
  const debugData = debug.data || {};
  if (debugData.is_valid !== true || String(debugData.app_id || "") !== appId) {
    throw makeError("FACEBOOK_TOKEN_EXCHANGE_INVALID_PAGE_TOKEN", "Meta could not validate the Page token for this app.");
  }

  return {
    pageId,
    pageName: String(identity.name),
    pageAccessToken: String(page.access_token),
    userTokenExpiresIn: Number(exchanged.expires_in || 0),
    pageTokenExpiresAt: Number(debugData.expires_at || 0),
    dataAccessExpiresAt: Number(debugData.data_access_expires_at || 0),
    grantedPermissions: REQUIRED_PERMISSIONS
  };
}

module.exports = { REQUIRED_PERMISSIONS, exchangeFacebookPageToken };
