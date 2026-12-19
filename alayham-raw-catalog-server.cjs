"use strict";

const express = require("express");
const { timingSafeEqual } = require("node:crypto");
const { fetchAlayhamRawJson } = require("./alayham-raw-catalog.cjs");

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);

function authorized(req) {
  const expected = process.env.RAW_CATALOG_ACCESS_TOKEN || "";
  const supplied = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  if (!expected || !supplied) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(supplied);
  return a.length === b.length && timingSafeEqual(a, b);
}

app.get("/healthz", (_req, res) => res.status(200).json({ ok: true, mode: "read-only-supplier-export" }));

app.use((req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (!authorized(req)) return res.status(401).json({ ok: false, error: "Unauthorized." });
  if (req.method !== "GET") return res.status(405).json({ ok: false, error: "Only GET is allowed." });
  next();
});

async function sendRaw(endpoint, filename, res) {
  if (!process.env.ALAYHAMCELL_API_TOKEN) {
    return res.status(503).json({ ok: false, error: "Supplier API token must be configured privately in this test service." });
  }
  try {
    const result = await fetchAlayhamRawJson({
      endpoint,
      apiToken: process.env.ALAYHAMCELL_API_TOKEN
    });
    res.setHeader("Content-Disposition", 'attachment; filename="' + filename + '"');
    res.type(result.contentType);
    return res.status(200).send(result.rawText);
  } catch (err) {
    return res.status(err.statusCode || 502).json({ ok: false, error: err.message || "Supplier request failed." });
  }
}

app.get("/catalog", (_req, res) => sendRaw("/client/api/products", "alayhamcell-original-products.json", res));
app.get("/profile", (_req, res) => sendRaw("/client/api/profile", "alayhamcell-original-profile.json", res));

const port = Number(process.env.PORT || 10000);
app.listen(port, "0.0.0.0", () => console.log("AlayhamCell raw read-only test service listening."));
