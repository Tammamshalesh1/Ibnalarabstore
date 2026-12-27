"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  IMAGE_INTERVAL_MS,
  CATEGORIES,
  getCategory,
  buildImagePrompt,
  buildImageCaption,
  createManusImage,
  claimDueImageSlot,
  isValidImageAspectRatio
} = require("../facebook-image-publisher.cjs");

test("image cadence is exactly 17 hours and independent of the text-post cadence", () => {
  assert.equal(IMAGE_INTERVAL_MS, 17 * 60 * 60 * 1000);
  assert.equal(IMAGE_INTERVAL_MS, 61200000);
});

test("one category image is selected per cycle and all store sections rotate", () => {
  assert.equal(CATEGORIES.length, 8);
  const sequence = Array.from({ length: CATEGORIES.length }, (_, index) => getCategory(index).name);
  assert.equal(new Set(sequence).size, CATEGORIES.length);
  assert.equal(getCategory(8).name, getCategory(0).name);
});

test("Manus prompt requests one original image without a generated logo or fake text", () => {
  const prompt = buildImagePrompt(getCategory(0));
  assert.match(prompt, /exactly ONE/);
  assert.match(prompt, /must actually generate and attach exactly one final image file/);
  assert.match(prompt, /do NOT draw, invent, approximate/);
  assert.match(prompt, /STRICT ONE-SHOT GENERATION/);
  assert.match(prompt, /Do not retry, regenerate, revise/);
  assert.match(prompt, /exactly one final image file/);
  assert.match(prompt, /1080x1350 target/);
  assert.match(prompt, /Quality checklist to satisfy BEFORE the one generation/);
  assert.match(prompt, /prices, discounts, phone numbers, URLs/);
});

test("image validation enforces portrait 4:5 dimensions", () => {
  assert.equal(isValidImageAspectRatio(1080, 1350), true);
  assert.equal(isValidImageAspectRatio(1024, 1280), true);
  assert.equal(isValidImageAspectRatio(1080, 1920), false);
  assert.equal(isValidImageAspectRatio(1350, 1080), false);
  assert.equal(isValidImageAspectRatio(0, 1350), false);
});

test("category caption stays factual and points customers to the store", () => {
  const caption = buildImageCaption(getCategory(0));
  assert.match(caption, /رصيد MTN/);
  assert.match(caption, /ibnalarabstore-d92cf\.web\.app/);
  assert.doesNotMatch(caption, /خصم|عرض|سعر/);
});

test("one-shot Manus integration creates exactly one billable task and only polls that task", async () => {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, method: options.method || "GET" });
    if (url.endsWith("/v2/task.create")) {
      return new Response(JSON.stringify({ ok: true, task_id: "one-shot-task-123" }), { status: 200 });
    }
    if (url.includes("/v2/task.listMessages")) {
      return new Response(JSON.stringify({
        ok: true,
        messages: [
          { type: "status_update", status_update: { agent_status: "stopped" } },
          { type: "assistant_message", assistant_message: { attachments: [
            { type: "image", url: "https://files.manuscdn.com/final-image.png", filename: "final-image.png", content_type: "image/png" }
          ] } }
        ]
      }), { status: 200 });
    }
    if (url.includes("/v2/task.detail")) {
      return new Response(JSON.stringify({ ok: true, task: { status: "stopped", has_running_background_jobs: false } }), { status: 200 });
    }
    throw new Error("Unexpected Manus API request");
  };
  const result = await createManusImage({
    apiKey: "test-key",
    category: getCategory(0),
    fetchImpl,
    sleepImpl: async () => {}
  });
  assert.equal(result.url, "https://files.manuscdn.com/final-image.png");
  assert.equal(calls.filter(call => call.url.endsWith("/v2/task.create")).length, 1);
  assert.equal(calls.filter(call => call.url.includes("/v2/task.listMessages")).length, 1);
  assert.equal(calls.filter(call => call.url.includes("/v2/task.detail")).length, 1);
});


test("Manus task failure never creates a second task or retries generation", async () => {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, method: options.method || "GET" });
    if (url.endsWith("/v2/task.create")) {
      return new Response(JSON.stringify({ ok: true, task_id: "failed-once" }), { status: 200 });
    }
    if (url.includes("/v2/task.listMessages")) {
      return new Response(JSON.stringify({
        ok: true,
        messages: [{ type: "status_update", status_update: { agent_status: "error" } }]
      }), { status: 200 });
    }
    throw new Error("Unexpected request: " + url);
  };
  await assert.rejects(
    createManusImage({ apiKey: "test-key", category: getCategory(0), fetchImpl, sleepImpl: async () => {} }),
    /image-generation task failed/
  );
  assert.equal(calls.filter(call => call.url.endsWith("/v2/task.create")).length, 1);
});

test("Manus refuses multiple image candidates instead of choosing or regenerating", async () => {
  let createCount = 0;
  const fetchImpl = async url => {
    if (url.endsWith("/v2/task.create")) {
      createCount += 1;
      return new Response(JSON.stringify({ ok: true, task_id: "multiple-images" }), { status: 200 });
    }
    if (url.includes("/v2/task.listMessages")) {
      return new Response(JSON.stringify({ ok: true, messages: [
        { type: "status_update", status_update: { agent_status: "stopped" } },
        { type: "assistant_message", assistant_message: { attachments: [
          { type: "image", url: "https://files.manuscdn.com/a.png" },
          { type: "image", url: "https://files.manuscdn.com/b.png" }
        ] } }
      ] }), { status: 200 });
    }
    if (url.includes("/v2/task.detail")) {
      return new Response(JSON.stringify({ ok: true, task: { status: "stopped", has_running_background_jobs: false } }), { status: 200 });
    }
    throw new Error("Unexpected request: " + url);
  };
  await assert.rejects(
    createManusImage({ apiKey: "test-key", category: getCategory(0), fetchImpl, sleepImpl: async () => {} }),
    /exactly one usable final image attachment/
  );
  assert.equal(createCount, 1);
});

test("Firestore transaction claims one slot only and prevents duplicate generation", async () => {
  let state = {};
  const ref = { id: "facebookImageCadence" };
  const db = {
    collection(name) {
      assert.equal(name, "systemState");
      return { doc(id) { assert.equal(id, ref.id); return ref; } };
    },
    async runTransaction(callback) {
      const transaction = {
        async get() {
          return { exists: Object.keys(state).length > 0, data: () => ({ ...state }) };
        },
        set(_ref, value) { state = { ...state, ...value }; }
      };
      return callback(transaction);
    }
  };
  const admin = { firestore: { FieldValue: { serverTimestamp: () => "server-time" } } };
  const now = 1900000000000;
  const first = await claimDueImageSlot({ db, admin, now });
  const second = await claimDueImageSlot({ db, admin, now });
  assert.equal(first.category.name, "رصيد MTN");
  assert.equal(first.nextRunAt, now + IMAGE_INTERVAL_MS);
  assert.equal(second, null);
  assert.equal(state.status, "generating");
  assert.equal(state.nextCategoryIndex, 1);
});
