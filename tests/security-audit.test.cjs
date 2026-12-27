"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  advisoryIds,
  normalizeAuditReport,
  propagateAdvisoryIds,
  summarize,
  formatAuditLog,
  runSecurityAudit
} = require("../security-audit.cjs");

test("extracts CVE, GHSA and npm advisory identifiers", () => {
  assert.deepEqual(advisoryIds([
    { title: "CVE-2025-12345 affects package", url: "https://github.com/advisories/GHSA-cfgh-2345-jmpq", source: 12345 }
  ]), ["CVE-2025-12345", "GHSA-CFGH-2345-JMPQ", "NPM-12345"]);
});

test("reports severity, directness, affected range and exact installed locations", () => {
  const entries = normalizeAuditReport({ vulnerabilities: {
    "demo-package": {
      severity: "high", isDirect: false, range: ">=1.0.0 <1.2.4",
      nodes: ["node_modules/parent/node_modules/demo-package"],
      via: ["parent-lib", { title: "CVE-2025-12345", url: "https://nvd.nist.gov/vuln/detail/CVE-2025-12345", source: 99, range: "<1.2.4", cwe: ["CWE-79"], cvss: { score: 8.2, vectorString: "CVSS:3.1/AV:N" } }],
      fixAvailable: { name: "demo-package", version: "1.2.4", isSemVerMajor: false }
    }
  }});
  assert.equal(entries[0].package, "demo-package");
  assert.equal(entries[0].severity, "high");
  assert.equal(entries[0].isDirect, false);
  assert.deepEqual(entries[0].inheritedFrom, ["parent-lib"]);
  assert.deepEqual(entries[0].installedLocations, ["node_modules/parent/node_modules/demo-package"]);
  assert.deepEqual(entries[0].advisoryIds, ["CVE-2025-12345", "NPM-99"]);
  assert.deepEqual(entries[0].advisories[0].cwe, ["CWE-79"]);
  assert.equal(entries[0].fixAvailable.version, "1.2.4");
});

test("sorts critical and high findings before moderate and low", () => {
  const entries = normalizeAuditReport({ vulnerabilities: {
    z: { severity: "low", via: [], nodes: [] },
    y: { severity: "critical", via: [], nodes: [] },
    x: { severity: "moderate", via: [], nodes: [] },
    a: { severity: "high", via: [], nodes: [] }
  }});
  assert.deepEqual(entries.map(item => item.severity), ["critical", "high", "moderate", "low"]);
});

test("summarizes audit counts and emits one structured log line per vulnerability", () => {
  const report = { metadata: { vulnerabilities: { total: 2, critical: 0, high: 1, moderate: 1, low: 0, info: 0 } } };
  const entries = normalizeAuditReport({ vulnerabilities: {
    a: { severity: "high", via: [], nodes: [] },
    b: { severity: "moderate", via: [], nodes: [] }
  }});
  const summary = summarize(report, entries);
  assert.equal(summary.total, 2);
  const output = formatAuditLog(report, entries, { name: "isolated-test" });
  assert.equal(output.lines.length, 3);
  assert.match(output.lines[0], /"event":"summary"/);
  assert.equal(output.lines.filter(line => line.includes('"event":"vulnerability"')).length, 2);
});

test("does not send Telegram alerts when the audit finds no vulnerabilities", async () => {
  let called = false;
  const result = await runSecurityAudit({
    env: { RENDER_SERVICE_ID: "srv-test", TELEGRAM_BOT_TOKEN: "token", TELEGRAM_CHAT_ID: "chat" },
    spawnSync: () => ({ status: 0, stdout: JSON.stringify({ metadata: { vulnerabilities: { total: 0 } }, vulnerabilities: {} }), stderr: "" }),
    logger: { log() {}, error() {} },
    fetchImpl: async () => { called = true; return { ok: true }; }
  });
  assert.equal(result.ok, true);
  assert.equal(called, false);
});

test("sends one Telegram alert for high and critical findings and includes identifiers and locations", async () => {
  let payload;
  const report = { metadata: { vulnerabilities: { total: 1, critical: 0, high: 1 } }, vulnerabilities: {
    "unsafe-lib": { severity: "high", range: "<2.0.0", nodes: ["node_modules/unsafe-lib"], via: [{ title: "GHSA-cfgh-2345-jmpq", url: "https://github.com/advisories/GHSA-cfgh-2345-jmpq" }] }
  }};
  const result = await runSecurityAudit({
    env: { RENDER_SERVICE_ID: "srv-test", RENDER_SERVICE_NAME: "test", TELEGRAM_BOT_TOKEN: "token", TELEGRAM_CHAT_ID: "chat" },
    spawnSync: () => ({ status: 1, stdout: JSON.stringify(report), stderr: "" }),
    logger: { log() {}, error() {} },
    fetchImpl: async (_url, options) => { payload = JSON.parse(options.body); return { ok: true }; }
  });
  assert.equal(result.ok, true);
  assert.match(payload.text, /unsafe-lib/);
  assert.match(payload.text, /GHSA-CFGH-2345-JMPQ/);
  assert.match(payload.text, /node_modules\/unsafe-lib/);
});

test("reports an audit infrastructure error instead of falsely reporting a clean scan", async () => {
  const errors = [];
  const result = await runSecurityAudit({
    env: { RENDER_SERVICE_ID: "srv-test" },
    spawnSync: () => ({ status: 2, stdout: "", stderr: "registry unavailable" }),
    logger: { log() {}, error(line) { errors.push(line); } },
    fetchImpl: async () => ({ ok: true })
  });
  assert.equal(result.ok, false);
  assert.match(errors[0], /scan_error/);
});


test("skips local installs without triggering a network audit", async () => {
  let invoked = false;
  const result = await runSecurityAudit({
    env: {},
    spawnSync: () => { invoked = true; return {}; },
    logger: { log() {}, error() {} }
  });
  assert.equal(result.skipped, true);
  assert.equal(invoked, false);
});


test("propagates root-cause advisory identifiers through transitive dependency chains", () => {
  const entries = [
    { package: "uuid", advisoryIds: ["GHSA-W5HQ-G745-H8PQ"], inheritedFrom: [] },
    { package: "gaxios", advisoryIds: [], inheritedFrom: ["uuid"] },
    { package: "firebase-admin", advisoryIds: [], inheritedFrom: ["gaxios"] }
  ];
  propagateAdvisoryIds(entries);
  assert.deepEqual(entries[1].advisoryIds, ["GHSA-W5HQ-G745-H8PQ"]);
  assert.deepEqual(entries[2].rootCauseAdvisoryIds, ["GHSA-W5HQ-G745-H8PQ"]);
});


test("patched uuid override preserves the CommonJS v4 API", () => {
  const { v4 } = require("uuid");
  assert.equal(typeof v4, "function");
  assert.match(v4(), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
});

test("patched sharp version loads its native engine and processes an image", async () => {
  const sharp = require("sharp");
  const image = await sharp({
    create: { width: 2, height: 2, channels: 3, background: { r: 255, g: 255, b: 255 } }
  }).png().toBuffer();
  const metadata = await sharp(image).metadata();
  assert.equal(metadata.width, 2);
  assert.equal(metadata.height, 2);
  assert.equal(metadata.format, "png");
});
