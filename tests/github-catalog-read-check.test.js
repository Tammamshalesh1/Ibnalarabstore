const test = require("node:test");
const assert = require("node:assert/strict");
const { checkPrivateCatalogRead } = require("../github-catalog-read-check.cjs");

function githubResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() { return body; }
  };
}
const validContent = Buffer.from(JSON.stringify({
  schemaVersion: 1,
  provider: "alayhamcell",
  products: [{ id: "private-id", supplierPrice: "123.45" }]
})).toString("base64");

test("reads private catalog metadata using GET only and never returns catalog contents or token", async () => {
  let request;
  const result = await checkPrivateCatalogRead({
    token: "test-secret-token",
    fetchImpl: async (url, options) => {
      request = { url, options };
      return githubResponse(200, { type: "file", sha: "abc123", size: 180, content: validContent });
    }
  });
  assert.equal(request.options.method, "GET");
  assert.match(request.url, /ref=catalog-data$/);
  assert.equal(request.options.headers.Authorization, "Bearer test-secret-token");
  assert.equal(result.ok, true);
  assert.equal(result.readOnly, true);
  assert.equal(result.productCount, 1);
  assert.equal(JSON.stringify(result).includes("private-id"), false);
  assert.equal(JSON.stringify(result).includes("123.45"), false);
  assert.equal(JSON.stringify(result).includes("test-secret-token"), false);
});

test("fails closed when token is missing", async () => {
  await assert.rejects(() => checkPrivateCatalogRead({ token: "" }), { code: "TOKEN_MISSING" });
});

test("reports unauthorized token without exposing credentials", async () => {
  await assert.rejects(() => checkPrivateCatalogRead({
    token: "never-return-this",
    fetchImpl: async () => githubResponse(401, {})
  }), { code: "GITHUB_UNAUTHORIZED" });
});

test("reports private repository/file access denial", async () => {
  await assert.rejects(() => checkPrivateCatalogRead({
    token: "test-token",
    fetchImpl: async () => githubResponse(404, {})
  }), { code: "GITHUB_NOT_FOUND" });
});

test("rejects unexpected file descriptors and invalid catalog JSON", async () => {
  await assert.rejects(() => checkPrivateCatalogRead({
    token: "test-token",
    fetchImpl: async () => githubResponse(200, { type: "dir", sha: "abc", size: 0, content: "" })
  }), { code: "GITHUB_INVALID_FILE" });
  await assert.rejects(() => checkPrivateCatalogRead({
    token: "test-token",
    fetchImpl: async () => githubResponse(200, { type: "file", sha: "abc", size: 4, content: Buffer.from("{}").toString("base64") })
  }), { code: "GITHUB_INVALID_SCHEMA" });
});

test("rejects any path outside the fixed catalog directory", async () => {
  await assert.rejects(() => checkPrivateCatalogRead({
    token: "test-token",
    path: "secrets.json",
    fetchImpl: async () => { throw new Error("must not be called"); }
  }), /not allowlisted/);
});
