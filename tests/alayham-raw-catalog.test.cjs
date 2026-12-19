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
