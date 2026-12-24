"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { createPublicStatsStream, normalizeDailyStats } = require("../public-stats-stream.cjs");

function createFakeDb() {
  const state = { listenerCount: 0, next: null, error: null, unsubscribeCount: 0 };
  const db = {
    collection(name) {
      assert.equal(name, "publicStats");
      return {
        doc(id) {
          assert.equal(id, "daily");
          return {
            onSnapshot(next, error) {
              state.listenerCount++;
              state.next = next;
              state.error = error;
              return () => { state.unsubscribeCount++; };
            }
          };
        }
      };
    }
  };
  return { db, state };
}

function createResponse(origin = "https://ibnalarabstore-d92cf.web.app") {
  const response = new EventEmitter();
  response.headers = {};
  response.chunks = [];
  response.writableEnded = false;
  response.destroyed = false;
  response.setHeader = (key, value) => { response.headers[key] = value; };
  response.flushHeaders = () => { response.flushed = true; };
  response.write = chunk => { response.chunks.push(String(chunk)); return true; };
  response.end = () => { response.writableEnded = true; response.emit("close"); };
  response.sendStatus = status => { response.statusCode = status; response.end(); return response; };
  response.status = status => { response.statusCode = status; return response; };
  response.json = body => { response.body = body; response.end(); return response; };
  response.text = () => response.chunks.join("");
  return response;
}

function createRequest(origin = "https://ibnalarabstore-d92cf.web.app") {
  const request = new EventEmitter();
  request.headers = origin ? { origin } : {};
  return request;
}

const allowedOrigin = "https://ibnalarabstore-d92cf.web.app";

test("normalizes the public stats payload without exposing extra Firestore fields", () => {
  assert.deepEqual(normalizeDailyStats({
    dateKey: "2026-12-25", deposits: "3", shipments: 2,
    depositAmountTry: "8190", shipmentAmounts: { TRY: "20", USD: 4, SYP: null },
    privateField: "must-not-leak"
  }), {
    dateKey: "2026-12-25", deposits: 3, shipments: 2, depositAmountTry: 8190,
    shipmentAmounts: { TRY: 20, USD: 4, SYP: 0 }
  });
});

test("uses one Firestore listener and sends initial plus subsequent snapshots to connected clients", () => {
  const { db, state } = createFakeDb();
  const stream = createPublicStatsStream({ db, heartbeatMs: 60_000, logger: { error() {} } });
  assert.equal(stream.start(), true);
  assert.equal(stream.start(), false);
  assert.equal(state.listenerCount, 1);

  state.next({ exists: true, data: () => ({ dateKey: "2026-12-25", deposits: 1, shipments: 2 }) });
  const reqA = createRequest();
  const resA = createResponse();
  stream.handle(reqA, resA, allowedOrigin);
  assert.match(resA.text(), /event: daily-stats/);
  assert.match(resA.text(), /"deposits":1/);

  const reqB = createRequest();
  const resB = createResponse();
  stream.handle(reqB, resB, allowedOrigin);
  state.next({ exists: true, data: () => ({ dateKey: "2026-12-25", deposits: 2, shipments: 3 }) });
  assert.match(resA.text(), /"deposits":2/);
  assert.match(resB.text(), /"shipments":3/);
  assert.equal(state.listenerCount, 1);

  resA.emit("close");
  resB.emit("close");
  stream.stop();
  assert.equal(state.unsubscribeCount, 1);
});

test("rejects an unexpected browser origin", () => {
  const { db } = createFakeDb();
  const stream = createPublicStatsStream({ db, logger: { error() {} } });
  const response = createResponse();
  stream.handle(createRequest("https://example.invalid"), response, allowedOrigin);
  assert.equal(response.statusCode, 403);
  assert.equal(response.headers["Content-Type"], undefined);
  stream.stop();
});
