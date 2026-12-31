"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const path = require("node:path");

test("Windows bridge fails closed when relay credentials are not configured", () => {
  const result = spawnSync(process.execPath, [path.join(__dirname, "bridge.cjs")], {
    encoding: "utf8",
    env: { PATH: process.env.PATH || "", SystemRoot: process.env.SystemRoot || "" },
    timeout: 5000,
    windowsHide: true
  });

  assert.equal(result.error, undefined);
  assert.notEqual(result.status, 0);
  assert.match(
    String(result.stderr || "") + String(result.stdout || ""),
    /YAH_PHONE_RELAY_WSS must use wss:\/\//
  );
});
