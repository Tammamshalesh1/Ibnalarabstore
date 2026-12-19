"use strict";

/**
 * Fetch an AlayhamCell JSON endpoint without parsing or re-serializing its body.
 * Returning the original text preserves the exact decimal digits supplied by
 * the provider (JSON.parse would convert long decimal tokens to IEEE-754).
 */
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
      const error = new Error("AlayhamCell returned a non-JSON response.");
      error.statusCode = 502;
      throw error;
    }
    if (!response.ok || parsed?.status === "ERROR") {
      const error = new Error("AlayhamCell API request failed (HTTP " + response.status + ").");
      error.statusCode = response.status >= 500 ? 502 : 400;
      throw error;
    }
    return { rawText, parsed, contentType: response.headers.get("content-type") || "application/json" };
  } finally {
    clearTimeout(timeout);
  }
}

module.exports = { fetchAlayhamRawJson };
