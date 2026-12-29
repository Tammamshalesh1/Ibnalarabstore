"use strict";

const crypto = require("crypto");

const ISSUER = "ibnalarabstore";
const AUDIENCE = "yaahlan-phone-agent";
const SCOPE = "yaahlan:phone-agent";

function safeEqualString(left, right) {
  const a = Buffer.from(String(left || ""));
  const b = Buffer.from(String(right || ""));
  return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
}

function hashRefreshToken(token) {
  return crypto.createHash("sha256").update(String(token || ""), "utf8").digest("hex");
}

function createOpaqueToken(bytes = 48) {
  if (!Number.isInteger(bytes) || bytes < 32 || bytes > 96) {
    throw new TypeError("Opaque token size is outside the allowed range.");
  }
  return crypto.randomBytes(bytes).toString("base64url");
}

function createAccessToken({ deviceId, sessionId, secret, nowMs = Date.now(), ttlSeconds = 3600 }) {
  if (String(secret || "").length < 32) throw new Error("Phone-agent signing key is not configured.");
  if (!/^[0-9a-f-]{36}$/i.test(String(deviceId || ""))) throw new TypeError("Invalid phone-agent device ID.");
  if (!/^[0-9a-f-]{36}$/i.test(String(sessionId || ""))) throw new TypeError("Invalid phone-agent session ID.");
  if (!Number.isInteger(ttlSeconds) || ttlSeconds < 60 || ttlSeconds > 3600) {
    throw new TypeError("Access-token lifetime is outside the allowed range.");
  }
  const issuedAt = Math.floor(nowMs / 1000);
  const expiresAt = issuedAt + ttlSeconds;
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({
    iss: ISSUER,
    aud: AUDIENCE,
    sub: String(deviceId),
    sid: String(sessionId),
    scope: SCOPE,
    iat: issuedAt,
    exp: expiresAt,
    jti: crypto.randomUUID()
  })).toString("base64url");
  const unsigned = header + "." + payload;
  const signature = crypto.createHmac("sha256", secret).update(unsigned).digest("base64url");
  return { token: unsigned + "." + signature, expiresAt };
}

function verifyAccessToken(token, secret, nowMs = Date.now()) {
  if (String(secret || "").length < 32 || typeof token !== "string" || token.length > 4096) return null;
  const parts = token.split(".");
  if (parts.length !== 3 || parts.some(part => !part)) return null;
  try {
    const header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
    if (header.alg !== "HS256" || header.typ !== "JWT") return null;
    const unsigned = parts[0] + "." + parts[1];
    const expected = crypto.createHmac("sha256", secret).update(unsigned).digest("base64url");
    if (!safeEqualString(expected, parts[2])) return null;
    const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    const now = Math.floor(nowMs / 1000);
    if (claims.iss !== ISSUER || claims.aud !== AUDIENCE || claims.scope !== SCOPE ||
        !/^[0-9a-f-]{36}$/i.test(String(claims.sub || "")) ||
        !/^[0-9a-f-]{36}$/i.test(String(claims.sid || "")) ||
        !Number.isInteger(claims.iat) || !Number.isInteger(claims.exp) ||
        claims.iat > now + 60 || claims.exp <= now || claims.exp - claims.iat > 3600 ||
        typeof claims.jti !== "string" || claims.jti.length < 16) return null;
    return claims;
  } catch (_error) {
    return null;
  }
}

module.exports = {
  ISSUER,
  AUDIENCE,
  SCOPE,
  safeEqualString,
  hashRefreshToken,
  createOpaqueToken,
  createAccessToken,
  verifyAccessToken
};
