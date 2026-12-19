"use strict";

/**
 * Fetch an AlayhamCell JSON endpoint without parsing or re-serializing its body.
 * Returning the original text preserves exact decimal digits supplied by the provider.
 */
function safeProviderMessage(rawText, apiToken) {
  let body;
  try { body = JSON.parse(rawText); } catch { return ""; }
  const candidate = [body?.message, body?.error_description, body?.detail, body?.error]
    .find(value => typeof value === "string" && value.trim());
  if (!candidate) return "";
  return candidate
    .replaceAll(apiToken, "[redacted]")
    .replace(/[\r\n\t]+/g, " ")
    .slice(0, 240);
}

function safeHeader(value) {
  return String(value || "").replace(/[\r\n\t]+/g, " ").slice(0, 160);
}

function safeBodyHint(rawText, apiToken) {
  return String(rawText || "")
    .replaceAll(apiToken, "[redacted]")
    .replace(/<[^>]*>/g, " ")
    .replace(/[\r\n\t ]+/g, " ")
    .trim()
    .slice(0, 240);
}

async function fetchAlayhamRawJson({ endpoint, apiToken, timeoutMs = 20000, maxBytes = 12 * 1024 * 1024 }) {
  if (!apiToken) {
    const error = new Error("AlayhamCell API token is not configured.");
    error.statusCode = 503;
    throw error;
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch("https://api.alayhamcell.net" + endpoint, {
      method: "GET",
      headers: { "api-token": apiToken, "Accept": "application/json" },
      signal: controller.signal
    });
    const contentType = safeHeader(response.headers.get("content-type"));
    const wwwAuthenticate = safeHeader(response.headers.get("www-authenticate"));
    const requestId = safeHeader(response.headers.get("x-request-id") || response.headers.get("x-correlation-id"));
    const declaredLength = Number(response.headers.get("content-length") || 0);
    if (declaredLength > maxBytes) {
      const error = new Error("AlayhamCell response exceeded the safety size limit.");
      error.statusCode = 502;
      throw error;
    }
    const rawText = await response.text();
    if (Buffer.byteLength(rawText, "utf8") > maxBytes) {
      const error = new Error("AlayhamCell response exceeded the safety size limit.");
      error.statusCode = 502;
      throw error;
    }

    let parsed;
    try { parsed = JSON.parse(rawText); }
    catch {
      if (!response.ok) {
        const error = new Error("AlayhamCell API request failed (HTTP " + response.status + ").");
        error.statusCode = response.status >= 500 ? 502 : 400;
        error.supplierStatus = response.status;
        error.requestId = requestId;
        error.supplierContentType = contentType;
        error.wwwAuthenticate = wwwAuthenticate;
        error.supplierBodyHint = safeBodyHint(rawText, apiToken);
        throw error;
      }
      const error = new Error("AlayhamCell returned a non-JSON response.");
      error.statusCode = 502;
      error.supplierContentType = contentType;
      error.supplierBodyHint = safeBodyHint(rawText, apiToken);
      throw error;
    }

    if (!response.ok || parsed?.status === "ERROR") {
      const detail = safeProviderMessage(rawText, apiToken);
      const error = new Error(
        "AlayhamCell API request failed (HTTP " + response.status + ")." +
        (detail ? " Supplier message: " + detail : "")
      );
      error.statusCode = response.status >= 500 ? 502 : 400;
      error.supplierStatus = response.status;
      error.requestId = requestId;
      error.supplierContentType = contentType;
      error.wwwAuthenticate = wwwAuthenticate;
      error.supplierBodyHint = detail || safeBodyHint(rawText, apiToken);
      throw error;
    }
    return { rawText, parsed, contentType: contentType || "application/json" };
  } finally {
    clearTimeout(timeout);
  }
}

module.exports = { fetchAlayhamRawJson };
