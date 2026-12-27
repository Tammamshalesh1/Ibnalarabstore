"use strict";

const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

function advisoryIds(via = []) {
  const ids = new Set();
  for (const item of via) {
    if (!item || typeof item !== "object") continue;
    const text = [item.title, item.url, item.name].filter(Boolean).join(" ");
    for (const match of text.matchAll(/\b(?:CVE-\d{4}-\d{4,}|GHSA-[23456789cfghjmpqrvwx]{4}-[23456789cfghjmpqrvwx]{4}-[23456789cfghjmpqrvwx]{4})\b/gi)) {
      ids.add(match[0].toUpperCase());
    }
    if (Number.isInteger(item.source)) ids.add("NPM-" + item.source);
  }
  return [...ids].sort();
}

function normalizeAuditReport(report) {
  const vulnerabilities = report?.vulnerabilities && typeof report.vulnerabilities === "object"
    ? report.vulnerabilities : {};
  return Object.entries(vulnerabilities).map(([packageName, item]) => {
    const via = Array.isArray(item?.via) ? item.via : [];
    const advisories = via.filter(value => value && typeof value === "object").map(value => ({
      title: value.title || "Untitled advisory",
      url: value.url || null,
      range: value.range || null,
      source: Number.isInteger(value.source) ? value.source : null,
      cwe: Array.isArray(value.cwe) ? value.cwe : [],
      cvss: value.cvss && typeof value.cvss === "object" ? {
        score: Number.isFinite(value.cvss.score) ? value.cvss.score : null,
        vectorString: value.cvss.vectorString || null
      } : null
    }));
    return {
      package: packageName,
      severity: item?.severity || "unknown",
      isDirect: Boolean(item?.isDirect),
      affectedRange: item?.range || null,
      installedLocations: Array.isArray(item?.nodes) ? item.nodes : [],
      advisoryIds: advisoryIds(via),
      inheritedFrom: via.filter(value => typeof value === "string"),
      advisories,
      fixAvailable: item?.fixAvailable ?? null
    };
  }).sort((a, b) => {
    const rank = { critical: 0, high: 1, moderate: 2, low: 3, info: 4, unknown: 5 };
    return (rank[a.severity] ?? 5) - (rank[b.severity] ?? 5) || a.package.localeCompare(b.package);
  });
}

function propagateAdvisoryIds(entries) {
  const byName = new Map(entries.map(entry => [entry.package, entry]));
  function resolve(name, visiting = new Set()) {
    if (visiting.has(name)) return [];
    const entry = byName.get(name);
    if (!entry) return [];
    const next = new Set([...entry.advisoryIds]);
    const path = new Set(visiting);
    path.add(name);
    for (const parent of entry.inheritedFrom || []) {
      for (const id of resolve(parent, path)) next.add(id);
    }
    return [...next].sort();
  }
  for (const entry of entries) {
    entry.rootCauseAdvisoryIds = resolve(entry.package);
    if (!entry.advisoryIds.length && entry.rootCauseAdvisoryIds.length) {
      entry.advisoryIds = [...entry.rootCauseAdvisoryIds];
    }
  }
  return entries;
}

function summarize(report, entries) {
  const counts = report?.metadata?.vulnerabilities || {};
  const result = {
    total: Number.isInteger(counts.total) ? counts.total : entries.length,
    critical: Number.isInteger(counts.critical) ? counts.critical : entries.filter(x => x.severity === "critical").length,
    high: Number.isInteger(counts.high) ? counts.high : entries.filter(x => x.severity === "high").length,
    moderate: Number.isInteger(counts.moderate) ? counts.moderate : entries.filter(x => x.severity === "moderate").length,
    low: Number.isInteger(counts.low) ? counts.low : entries.filter(x => x.severity === "low").length,
    info: Number.isInteger(counts.info) ? counts.info : entries.filter(x => x.severity === "info").length
  };
  return result;
}

function formatAuditLog(report, entries, service = {}) {
  const summary = summarize(report, entries);
  const lines = [
    "[SECURITY_AUDIT] " + JSON.stringify({
      event: "summary",
      ...summary,
      service: service.name || process.env.RENDER_SERVICE_NAME || null,
      serviceId: service.id || process.env.RENDER_SERVICE_ID || null,
      commit: process.env.RENDER_GIT_COMMIT || null,
      generatedAt: new Date().toISOString()
    })
  ];
  for (const entry of entries) {
    lines.push("[SECURITY_AUDIT] " + JSON.stringify({ event: "vulnerability", ...entry }));
  }
  if (!entries.length) lines.push("[SECURITY_AUDIT] " + JSON.stringify({ event: "clean", message: "No known vulnerabilities found by npm audit." }));
  return { lines, summary };
}

async function sendCriticalAlert(summary, entries, env, fetchImpl) {
  if (!env.RENDER_SERVICE_ID || !env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) return false;
  const urgent = entries;
  if (!urgent.length) return false;
  const rows = urgent.slice(0, 10).map(item => {
    const ids = item.advisoryIds.length ? item.advisoryIds.join(", ") : "ID غير متوفر";
    const paths = item.installedLocations.length ? item.installedLocations.slice(0, 3).join(", ") : "الموقع غير محدد";
    return "- " + item.severity.toUpperCase() + " | " + item.package + " | " + ids + "\n  المسار: " + paths + "\n  النطاق: " + (item.affectedRange || "غير محدد");
  });
  const message = [
    "تنبيه أمني تلقائي — Ibn Al Arab Store",
    "تم رصد ثغرات في الاعتماديات أثناء بناء Render؛ راجع التفاصيل أدناه وسجل Render الكامل.",
    "الإجمالي: " + summary.total + " | حرجة: " + summary.critical + " | عالية: " + summary.high,
    ...rows,
    urgent.length > 10 ? "وثّق السجل بقية النتائج في Render Logs." : "",
    "الخدمة: " + (env.RENDER_SERVICE_NAME || env.RENDER_SERVICE_ID),
    "المراجعة مطلوبة؛ لم يتم تطبيق أي تحديث تلقائي."
  ].filter(Boolean).join("\n");
  try {
    const response = await fetchImpl("https://api.telegram.org/bot" + env.TELEGRAM_BOT_TOKEN + "/sendMessage", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text: message, disable_web_page_preview: true }),
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) throw new Error("Telegram HTTP " + response.status);
    return true;
  } catch (error) {
    console.error("[SECURITY_AUDIT] " + JSON.stringify({
      event: "alert_delivery_failed",
      error: error?.message || "unknown"
    }));
    return false;
  }
}

async function runSecurityAudit(options = {}) {
  const env = options.env || process.env;
  const logger = options.logger || console;
  if (!env.RENDER_SERVICE_ID) {
    logger.log("[SECURITY_AUDIT] " + JSON.stringify({ event: "skipped", reason: "not_running_on_render" }));
    return { ok: true, skipped: true, entries: [] };
  }
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const spawn = options.spawnSync || spawnSync;

  if (env.RENDER_SERVICE_ID && env.RENDER !== "true" && env.RENDER_SERVICE_NAME === undefined) {
    // RENDER_SERVICE_ID is the deployment marker; no external alert is sent without Telegram credentials.
  }

  const command = env.npm_execpath ? process.execPath : "npm";
  const args = env.npm_execpath
    ? [env.npm_execpath, "audit", "--json", "--omit=dev"]
    : ["audit", "--json", "--omit=dev"];
  const result = spawn(command, args, { encoding: "utf8", maxBuffer: 20 * 1024 * 1024, timeout: 120000 });
  let report;
  try {
    report = JSON.parse(result.stdout || "");
  } catch {
    const diagnostic = (result.stderr || result.stdout || result.error?.message || "npm audit returned no JSON report").trim().slice(0, 2000);
    logger.error("[SECURITY_AUDIT] " + JSON.stringify({
      event: "scan_error",
      code: result.status ?? null,
      diagnostic
    }));
    return { ok: false, error: diagnostic, entries: [] };
  }

  const entries = propagateAdvisoryIds(normalizeAuditReport(report));
  for (const entry of entries) {
    const explainArgs = env.npm_execpath
      ? [env.npm_execpath, "explain", entry.package]
      : ["explain", entry.package];
    const explanation = spawn(command, explainArgs, { encoding: "utf8", maxBuffer: 2 * 1024 * 1024, timeout: 15000 });
    entry.dependencyTrace = (explanation.stdout || explanation.stderr || "").trim().slice(0, 6000) || null;
    const escapedName = entry.package.replace(/[.*+?^${}()|[\]\\]/g, "\\    entry.dependencyTrace = (explanation.stdout || explanation.stderr || "").trim().slice(0, 6000) || null;");
    const versionMatch = entry.dependencyTrace?.split("\\n", 1)[0]?.match(new RegExp("^" + escapedName + "@([^\\s]+)"));
    entry.installedVersion = versionMatch?.[1] || null;
  }
  const { lines, summary } = formatAuditLog(report, entries);
  for (const line of lines) logger.log(line);
  if (result.error) {
    logger.error("[SECURITY_AUDIT] " + JSON.stringify({ event: "scan_process_error", error: result.error.message }));
    return { ok: false, summary, entries };
  }
  await sendCriticalAlert(summary, entries, env, fetchImpl);
  return { ok: true, summary, entries };
}

module.exports = { advisoryIds, normalizeAuditReport, propagateAdvisoryIds, summarize, formatAuditLog, runSecurityAudit };

if (require.main === module) {
  const service = process.env.RENDER_SERVICE_ID;
  if (service) {
    const markerName = ("ibnalarab-security-audit-" + service + "-" + (process.env.RENDER_GIT_COMMIT || "unknown"))
      .replace(/[^a-zA-Z0-9._-]/g, "_") + ".lock";
    const markerPath = path.join(os.tmpdir(), markerName);
    try {
      const marker = fs.openSync(markerPath, "wx");
      fs.closeSync(marker);
    } catch (error) {
      if (error?.code === "EEXIST") {
        console.log("[SECURITY_AUDIT] " + JSON.stringify({ event: "duplicate_scan_skipped", serviceId: service, commit: process.env.RENDER_GIT_COMMIT || null }));
        process.exit(0);
      }
      console.error("[SECURITY_AUDIT] " + JSON.stringify({ event: "dedupe_guard_error", error: error?.message || "unknown" }));
    }
  }
  runSecurityAudit().then(result => {
    if (!result.ok && process.env.SECURITY_AUDIT_FAIL_BUILD === "true") process.exitCode = 2;
  }).catch(error => {
    console.error("[SECURITY_AUDIT] " + JSON.stringify({ event: "fatal_error", error: error?.message || "unknown" }));
    process.exitCode = 2;
  });
}
