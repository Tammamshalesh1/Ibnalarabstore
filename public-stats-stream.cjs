"use strict";

function finiteNumber(value) {
  const number = Number(value || 0);
  return Number.isFinite(number) ? number : 0;
}

function normalizeDailyStats(data = {}) {
  const amounts = data.shipmentAmounts && typeof data.shipmentAmounts === "object"
    ? data.shipmentAmounts
    : {};
  return {
    dateKey: typeof data.dateKey === "string" ? data.dateKey : "",
    deposits: finiteNumber(data.deposits),
    shipments: finiteNumber(data.shipments),
    depositAmountTry: finiteNumber(data.depositAmountTry),
    shipmentAmounts: {
      TRY: finiteNumber(amounts.TRY),
      USD: finiteNumber(amounts.USD),
      SYP: finiteNumber(amounts.SYP)
    }
  };
}

function createPublicStatsStream({ db, logger = console, heartbeatMs = 15000 } = {}) {
  const clients = new Set();
  let latestSnapshot = null;
  let unsubscribe = null;
  let retryTimer = null;
  let started = false;
  let stopped = false;

  function writeEvent(response, eventName, payload) {
    if (response.writableEnded || response.destroyed) return;
    response.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
  }

  function broadcast(payload) {
    for (const response of clients) writeEvent(response, "daily-stats", payload);
  }

  function attachListener() {
    if (stopped || !db) return;
    try {
      unsubscribe = db.collection("publicStats").doc("daily").onSnapshot(snapshot => {
        latestSnapshot = normalizeDailyStats(snapshot.exists ? snapshot.data() : {});
        broadcast(latestSnapshot);
      }, error => {
        logger.error("Public daily stats Firestore listener failed:", error?.message || error);
        if (unsubscribe) unsubscribe();
        unsubscribe = null;
        if (!stopped && !retryTimer) {
          retryTimer = setTimeout(() => {
            retryTimer = null;
            attachListener();
          }, 5000);
          retryTimer.unref?.();
        }
      });
    } catch (error) {
      logger.error("Public daily stats Firestore listener could not start:", error?.message || error);
      if (!stopped && !retryTimer) {
        retryTimer = setTimeout(() => {
          retryTimer = null;
          attachListener();
        }, 5000);
        retryTimer.unref?.();
      }
    }
  }

  function start() {
    if (started || stopped || !db) return false;
    started = true;
    attachListener();
    return true;
  }

  function handle(req, res, allowedOrigin) {
    const requestOrigin = String(req.headers?.origin || "");
    if (requestOrigin && requestOrigin !== allowedOrigin) return res.sendStatus(403);
    if (!db) return res.status(503).json({ ok: false, error: "stats_unavailable" });

    res.setHeader("Access-Control-Allow-Origin", allowedOrigin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();
    res.write("retry: 3000\n\n");

    clients.add(res);
    if (latestSnapshot) writeEvent(res, "daily-stats", latestSnapshot);
    else res.write(": waiting for initial stats snapshot\n\n");

    const heartbeat = setInterval(() => {
      if (!res.writableEnded && !res.destroyed) res.write(": keep-alive\n\n");
    }, heartbeatMs);
    heartbeat.unref?.();

    let closed = false;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      clients.delete(res);
    };
    req.on("aborted", cleanup);
    res.on("close", cleanup);
    return res;
  }

  function stop() {
    stopped = true;
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
    if (unsubscribe) unsubscribe();
    unsubscribe = null;
    for (const response of clients) response.end();
    clients.clear();
  }

  return { start, handle, stop };
}

module.exports = { createPublicStatsStream, normalizeDailyStats };
