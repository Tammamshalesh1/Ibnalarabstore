const DEFAULT_OWNER = "Tammamshalesh1";
const DEFAULT_REPO = "Ibnalarabstore";

async function checkPrivateCatalogRead({
  token,
  branch = "catalog-data",
  path = "data/alayham-catalog/draft-products.json",
  owner = DEFAULT_OWNER,
  repo = DEFAULT_REPO,
  fetchImpl = globalThis.fetch
} = {}) {
  const secret = String(token || "").trim();
  if (!secret) {
    const error = new Error("GITHUB_CATALOG_TOKEN is not configured.");
    error.code = "TOKEN_MISSING";
    throw error;
  }
  if (typeof fetchImpl !== "function") throw new TypeError("A fetch implementation is required.");
  if (!/^[A-Za-z0-9._/-]+$/.test(branch) || branch.includes("..")) {
    throw new TypeError("Invalid Git branch.");
  }
  if (!/^data\/alayham-catalog\/[a-z-]+-products\.json$/.test(path)) {
    throw new TypeError("Catalog diagnostic path is not allowlisted.");
  }

  const encodedPath = path.split("/").map(encodeURIComponent).join("/");
  const url = "https://api.github.com/repos/" + owner + "/" + repo
    + "/contents/" + encodedPath + "?ref=" + encodeURIComponent(branch);
  const response = await fetchImpl(url, {
    method: "GET",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: "Bearer " + secret,
      "X-GitHub-Api-Version": "2022-11-28"
    },
    signal: AbortSignal.timeout(10000)
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(
      response.status === 401 ? "GitHub rejected the configured token."
        : response.status === 403 ? "GitHub denied repository content access."
          : response.status === 404 ? "The configured token cannot find the requested private catalog file."
            : "GitHub catalog read failed with HTTP " + response.status + "."
    );
    error.code = response.status === 401 ? "GITHUB_UNAUTHORIZED"
      : response.status === 403 ? "GITHUB_FORBIDDEN"
        : response.status === 404 ? "GITHUB_NOT_FOUND" : "GITHUB_READ_FAILED";
    error.statusCode = response.status === 404 ? 404 : response.status === 401 || response.status === 403 ? 502 : 502;
    throw error;
  }
  if (payload.type !== "file" || typeof payload.sha !== "string" || !Number.isFinite(Number(payload.size))) {
    const error = new Error("GitHub returned an unexpected catalog file descriptor.");
    error.code = "GITHUB_INVALID_FILE";
    error.statusCode = 502;
    throw error;
  }
  if (typeof payload.content !== "string" || !payload.content.trim()) {
    const error = new Error("GitHub returned no readable file content.");
    error.code = "GITHUB_EMPTY_CONTENT";
    error.statusCode = 502;
    throw error;
  }

  // Decode only to validate that the file is readable UTF-8 JSON; never return its contents.
  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(payload.content.replace(/\s/g, ""), "base64").toString("utf8"));
  } catch {
    const error = new Error("The private catalog file is not valid JSON.");
    error.code = "GITHUB_INVALID_JSON";
    error.statusCode = 502;
    throw error;
  }
  if (!parsed || parsed.schemaVersion !== 1 || !Array.isArray(parsed.products)) {
    const error = new Error("The private catalog file does not match the expected schema.");
    error.code = "GITHUB_INVALID_SCHEMA";
    error.statusCode = 502;
    throw error;
  }
  return {
    ok: true,
    repository: owner + "/" + repo,
    branch,
    path,
    sha: payload.sha,
    sizeBytes: Number(payload.size),
    productCount: parsed.products.length,
    readOnly: true
  };
}

module.exports = { checkPrivateCatalogRead };
