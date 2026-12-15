const DEFAULT_GRAPH_API_VERSION = "v27.0";
const MAX_POST_LENGTH = 5000;

function getFacebookConfig(env = process.env) {
  return {
    pageId: String(env.FACEBOOK_PAGE_ID || "").trim(),
    pageAccessToken: String(env.FACEBOOK_PAGE_ACCESS_TOKEN || "").trim(),
    graphApiVersion: String(env.FACEBOOK_GRAPH_API_VERSION || DEFAULT_GRAPH_API_VERSION).trim()
  };
}

function validateFacebookConfig(config) {
  if (!config.pageId || !config.pageAccessToken) {
    const error = new Error("Facebook Page publishing is not configured.");
    error.code = "FACEBOOK_NOT_CONFIGURED";
    throw error;
  }
  if (!/^v\d+\.\d+$/.test(config.graphApiVersion)) {
    const error = new Error("Invalid Facebook Graph API version.");
    error.code = "FACEBOOK_INVALID_API_VERSION";
    throw error;
  }
}

function sanitizeFacebookErrorMessage(value, accessToken) {
  let message = String(value ?? "");
  if (accessToken) message = message.split(accessToken).join("[REDACTED]");
  return message
    .replace(/access_token(?:=|%3D)[^&\\s]+/gi, "access_token=[REDACTED]")
    .replace(/Bearer\\s+[^\\s,;]+/gi, "Bearer [REDACTED]")
    .replace(/\\beyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{8,}\\b/g, "[TOKEN]")
    .replace(/https?:\\/\\/[^\\s]+/gi, "[URL]")
    .slice(0, 300);
}

async function facebookRequest(path, options = {}, env = process.env, operation = "graph_api") {
  const config = getFacebookConfig(env);
  validateFacebookConfig(config);
  const cleanPath = path.startsWith("/") ? path.slice(1) : path;
  const url = "https://graph.facebook.com/" + config.graphApiVersion + "/" + cleanPath;
  const response = await fetch(url, options);
  let payload;
  try {
    payload = await response.json();
  } catch {
    const error = new Error("Facebook returned an unreadable response.");
    error.code = "FACEBOOK_INVALID_RESPONSE";
    error.facebookOperation = operation;
    error.facebookHttpStatus = response.status || null;
    throw error;
  }
  if (!response.ok || payload?.error) {
    const metaError = payload?.error || {};
    const error = new Error("Facebook Graph API request failed.");
    error.code = "FACEBOOK_API_ERROR";
    error.facebookOperation = operation;
    error.facebookHttpStatus = response.status || null;
    error.facebookCode = metaError.code ?? null;
    error.facebookSubcode = metaError.error_subcode ?? null;
    error.facebookType = metaError.type ?? null;
    error.facebookMessage = sanitizeFacebookErrorMessage(metaError.message, config.pageAccessToken);
    throw error;
  }
  return payload;
}

async function checkFacebookPage(env = process.env) {
  const config = getFacebookConfig(env);
  validateFacebookConfig(config);
  const params = new URLSearchParams({
    fields: "id,name",
    access_token: config.pageAccessToken
  });
  const result = await facebookRequest(encodeURIComponent(config.pageId) + "?" + params.toString(), {}, env, "page_identity");
  if (String(result.id || "") !== config.pageId || !result.name) {
    const error = new Error("Facebook returned a different or incomplete Page identity.");
    error.code = "FACEBOOK_PAGE_MISMATCH";
    throw error;
  }
  return { id: String(result.id), name: String(result.name) };
}

async function getRecentFacebookPagePosts(env = process.env) {
  const config = getFacebookConfig(env);
  validateFacebookConfig(config);
  const params = new URLSearchParams({
    fields: "message,created_time",
    limit: "100",
    access_token: config.pageAccessToken
  });
  const result = await facebookRequest(encodeURIComponent(config.pageId) + "/published_posts?" + params.toString(), {}, env, "published_posts_history");
  if (!Array.isArray(result.data)) {
    const error = new Error("Facebook returned an invalid published-post history.");
    error.code = "FACEBOOK_INVALID_POST_HISTORY";
    throw error;
  }
  return result.data.map(post => {
    const createdTime = String(post?.created_time || "");
    const timestamp = Date.parse(createdTime);
    if (!createdTime || !Number.isFinite(timestamp)) {
      const error = new Error("Facebook returned a published post without a valid creation time.");
      error.code = "FACEBOOK_INVALID_POST_HISTORY";
      throw error;
    }
    return { message: String(post?.message || ""), createdTime, timestamp };
  });
}

async function getLatestFacebookPagePost(env = process.env) {
  const config = getFacebookConfig(env);
  validateFacebookConfig(config);
  const params = new URLSearchParams({
    fields: "created_time",
    limit: "1",
    access_token: config.pageAccessToken
  });
  const result = await facebookRequest(encodeURIComponent(config.pageId) + "/published_posts?" + params.toString(), {}, env, "latest_published_post");
  if (!Array.isArray(result.data)) {
    const error = new Error("Facebook returned an invalid published-post history.");
    error.code = "FACEBOOK_INVALID_POST_HISTORY";
    throw error;
  }
  if (result.data.length === 0) return null;
  const createdTime = String(result.data[0]?.created_time || "");
  const timestamp = Date.parse(createdTime);
  if (!createdTime || !Number.isFinite(timestamp)) {
    const error = new Error("Facebook returned a published post without a valid creation time.");
    error.code = "FACEBOOK_INVALID_POST_HISTORY";
    throw error;
  }
  return { createdTime, timestamp };
}

function getFacebookPostCooldownMs(value) {
  const parsed = Number(value);
  const configured = Number.isFinite(parsed) && parsed > 0 ? parsed : 30 * 60 * 1000;
  return Math.max(5 * 60 * 1000, configured);
}

function extractFacebookPostMessage(commandText) {
  const raw = String(commandText || "");
  const command = raw.match(/^\/fbpost(?:@\w+)?(?:[ \t]+|\r?\n|$)/i);
  if (!command) return "";
  // Trim only the outer edges; preserve all intentional spaces and line breaks.
  return raw.slice(command[0].length).trim();
}

async function publishFacebookPagePost({ message, link }, env = process.env) {
  const text = String(message || "").trim();
  const safeLink = link == null ? "" : String(link).trim();
  if (!text && !safeLink) {
    const error = new Error("Post text or a link is required.");
    error.code = "FACEBOOK_EMPTY_POST";
    throw error;
  }
  if (text.length > MAX_POST_LENGTH) {
    const error = new Error("Post text exceeds the 5000-character safety limit.");
    error.code = "FACEBOOK_POST_TOO_LONG";
    throw error;
  }
  if (safeLink) {
    let parsed;
    try { parsed = new URL(safeLink); } catch {
      const error = new Error("The post link is invalid.");
      error.code = "FACEBOOK_INVALID_LINK";
      throw error;
    }
    if (parsed.protocol !== "https:") {
      const error = new Error("Only HTTPS links are allowed in Facebook posts.");
      error.code = "FACEBOOK_INVALID_LINK";
      throw error;
    }
  }

  const config = getFacebookConfig(env);
  validateFacebookConfig(config);
  const body = new URLSearchParams({ access_token: config.pageAccessToken });
  if (text) body.set("message", text);
  if (safeLink) body.set("link", safeLink);
  const result = await facebookRequest(encodeURIComponent(config.pageId) + "/feed", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body
  }, env, "publish_post");
  if (!result.id) {
    const error = new Error("Facebook did not return a published post ID.");
    error.code = "FACEBOOK_MISSING_POST_ID";
    throw error;
  }
  return { id: String(result.id) };
}

module.exports = {
  DEFAULT_GRAPH_API_VERSION,
  MAX_POST_LENGTH,
  getFacebookConfig,
  validateFacebookConfig,
  checkFacebookPage,
  getLatestFacebookPagePost,
  getRecentFacebookPagePosts,
  getFacebookPostCooldownMs,
  extractFacebookPostMessage,
  publishFacebookPagePost
};
