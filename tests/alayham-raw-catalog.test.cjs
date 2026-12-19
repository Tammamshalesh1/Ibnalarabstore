"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { fetchAlayhamRawJson } = require("../alayham-raw-catalog.cjs");

test("preserves supplier decimal tokens exactly in raw response", async () => {
  const originalFetch = global.fetch;
  const raw = '{"products":[{"id":1281,"price":0.12345678901234567890123456789012345,"currency":"TRY"}]}';
  global.fetch = async () => new Response(raw, {
    status: 200,
    headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(raw)) }
  });
  try {
    const result = await fetchAlayhamRawJson({ endpoint: "/client/api/products", apiToken: "test-token" });
    assert.equal(result.rawText, raw);
    assert.match(result.rawText, /0\.12345678901234567890123456789012345/);
    assert.equal(result.parsed.products[0].id, 1281);
  } finally {
    global.fetch = originalFetch;
  }
});

test("rejects missing credentials before making a request", async () => {
  await assert.rejects(
    fetchAlayhamRawJson({ endpoint: "/client/api/products", apiToken: "" }),
    error => error.statusCode === 503
  );
});

test("reports a safe supplier authentication message without exposing the token", async () => {
  const originalFetch = global.fetch;
  global.fetch = async () => new Response(
    JSON.stringify({ status: "ERROR", message: "Invalid API token" }),
    { status: 401, headers: { "content-type": "application/json", "x-request-id": "req-test-123" } }
  );
  try {
    await assert.rejects(
      fetchAlayhamRawJson({ endpoint: "/client/api/profile", apiToken: "secret-test-token" }),
      error => error.supplierStatus === 401 &&
        error.requestId === "req-test-123" &&
        error.message.includes("Invalid API token") &&
        !error.message.includes("secret-test-token")
    );
  } finally {
    global.fetch = originalFetch;
  }
});


test("captures safe challenge and content metadata for non-JSON 401 responses", async () => {
  const originalFetch = global.fetch;
  global.fetch = async () => new Response("<html>Access denied</html>", {
    status: 401,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "www-authenticate": "Bearer realm=\"client-api\"",
      "x-request-id": "req-html-401"
    }
  });
  try {
    await assert.rejects(
      fetchAlayhamRawJson({ endpoint: "/client/api/products", apiToken: "secret-test-token" }),
      error => error.supplierStatus === 401 &&
        error.requestId === "req-html-401" &&
        error.supplierContentType.includes("text/html") &&
        error.wwwAuthenticate.includes("Bearer") &&
        error.supplierBodyHint.includes("Access denied") &&
        !error.supplierBodyHint.includes("secret-test-token")
    );
  } finally {
    global.fetch = originalFetch;
  }
});
