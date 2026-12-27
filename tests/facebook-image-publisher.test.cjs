"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  IMAGE_SCHEDULE_HOUR,
  IMAGE_SCHEDULE_TIME_ZONE,
  MANUS_CREATE_TIMEOUT_MS,
  getNextIstanbulThreePm,
  CATEGORIES,
  getCategory,
  getLatestCategoryPost,
  buildImagePrompt,
  buildImageCaption,
  createManusImage,
  prepareTransparentLogo,
  claimDueImageSlot,
  isValidImageAspectRatio,
  runFacebookImagePublisherTick,
  startFacebookImagePublisher
} = require("../facebook-image-publisher.cjs");

test("image cadence is daily at 3 PM in Turkey and independent of text posts", () => {
  assert.equal(IMAGE_SCHEDULE_HOUR, 15);
  assert.equal(IMAGE_SCHEDULE_TIME_ZONE, "Europe/Istanbul");
  const beforeToday = Date.parse("2026-12-27T10:00:00Z");
  assert.equal(new Date(getNextIstanbulThreePm(beforeToday)).toISOString(), "2026-12-27T12:00:00.000Z");
  const afterToday = Date.parse("2026-12-27T13:00:00Z");
  assert.equal(new Date(getNextIstanbulThreePm(afterToday)).toISOString(), "2026-12-28T12:00:00.000Z");
});

test("one category image is selected per cycle and all store sections rotate", () => {
  assert.deepEqual(CATEGORIES.map(category => category.name), [
    "رصيد MTN", "رصيد Syriatel", "تطبيقات دردشه", "yaahlan chat يا اهلان شات",
    "8Ball Pool Coins", "FREE FIRE", "Jawaker", "PUBG GLOBAL"
  ]);
  const sequence = Array.from({ length: CATEGORIES.length }, (_, index) => getCategory(index).name);
  assert.equal(new Set(sequence).size, CATEGORIES.length);
  assert.equal(getCategory(8).name, getCategory(0).name);
});

test("category rotation recovers the next section from the newest Facebook category post after restart", () => {
  const recentPosts = [
    { message: "✨ تعرّف على قسم رصيد MTN في متجر ابن العرب ستور.", timestamp: Date.parse("2026-12-24T12:00:00Z") },
    { message: "ordinary text post", timestamp: Date.parse("2026-12-27T12:00:00Z") },
    { message: "✨ تعرّف على قسم تطبيقات دردشة في متجر ابن العرب ستور.", timestamp: Date.parse("2026-12-26T12:00:00Z") },
    { message: "✨ تعرّف على قسم رصيد Syriatel في متجر ابن العرب ستور.", timestamp: Date.parse("2026-12-25T12:00:00Z") },
    { message: "✨ تعرّف على قسم PUBG GLOBAL في متجر ابن العرب ستور.", timestamp: "invalid" }
  ];
  const latest = getLatestCategoryPost(recentPosts);
  assert.equal(latest.category.name, "تطبيقات دردشه");
  assert.equal(latest.categoryIndex, 2);
  assert.equal(latest.timestamp, Date.parse("2026-12-26T12:00:00Z"));
  assert.equal(getLatestCategoryPost([]), null);
});

test("Manus task creation waits up to ten minutes for its response", () => {
  assert.equal(MANUS_CREATE_TIMEOUT_MS, 10 * 60 * 1000);
});


test("Manus polling and backoff stay inside the same ten-minute deadline", async () => {
  let clock = 0;
  const sleeps = [];
  const fetchImpl = async (url, options = {}) => {
    assert.ok(options.signal, "each Manus request must have a bounded timeout");
    if (url.endsWith("/v2/task.create")) return new Response(JSON.stringify({ ok: true, task_id: "deadline-task" }), { status: 200 });
    if (url.includes("/v2/task.listMessages")) return new Response(JSON.stringify({ ok: true, messages: [{ type: "status_update", status_update: { agent_status: "running" } }] }), { status: 200 });
    throw new Error("Unexpected request: " + url);
  };
  await assert.rejects(createManusImage({
    apiKey: "test-key", category: getCategory(0), fetchImpl, maxWaitMs: 10000, pollIntervalMs: 8000,
    nowImpl: () => clock,
    sleepImpl: async ms => { sleeps.push(ms); clock += ms; }
  }), /did not finish within the allowed time/);
  assert.deepEqual(sleeps, [8000, 2000]);
  assert.equal(clock, 10000);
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


test("transparent logo preparation removes only the edge-connected navy canvas and preserves the dark brand plaque", async () => {
  const sharp = require("sharp");
  const width = 24, height = 12;
  const pixels = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      pixels[i] = 2; pixels[i + 1] = 12; pixels[i + 2] = 34; pixels[i + 3] = 255;
      if (x >= 8 && x <= 15 && y >= 3 && y <= 8) {
        pixels[i] = 5; pixels[i + 1] = 5; pixels[i + 2] = 7; pixels[i + 3] = 255;
      }
      if (x === 11 && y === 5) {
        pixels[i] = 220; pixels[i + 1] = 170; pixels[i + 2] = 55; pixels[i + 3] = 255;
      }
    }
  }
  const source = await sharp(pixels, { raw: { width, height, channels: 4 } }).webp().toBuffer();
  const output = await prepareTransparentLogo(source, sharp);
  const decoded = await sharp(output).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const alphaAt = (x, y) => decoded.data[(y * width + x) * 4 + 3];
  assert.equal(alphaAt(0, 0), 0);
  assert.equal(alphaAt(23, 11), 0);
  assert.equal(alphaAt(9, 4), 255);
  assert.equal(alphaAt(11, 5), 255);
});


test("the repository's official store logo is converted to a transparent PNG without dropping its artwork", async () => {
  const sharp = require("sharp");
  const logoPath = path.join(__dirname, "..", "platform", "public", "ibn-alarab-shipping-logo.webp");
  const source = fs.readFileSync(logoPath);
  const output = await prepareTransparentLogo(source, sharp);
  const metadata = await sharp(output).metadata();
  assert.equal(metadata.format, "png");
  assert.equal(metadata.hasAlpha, true);
  const decoded = await sharp(output).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let transparentPixels = 0, opaquePixels = 0;
  for (let i = 3; i < decoded.data.length; i += 4) {
    if (decoded.data[i] === 0) transparentPixels++;
    if (decoded.data[i] > 200) opaquePixels++;
  }
  const total = decoded.info.width * decoded.info.height;
  assert.ok(transparentPixels / total > 0.03, "outer navy canvas should become transparent");
  assert.ok(opaquePixels / total > 0.05, "original logo artwork should remain visible");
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
          ] } },
          { type: "status_update", status_update: { agent_status: "running" } }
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
  assert.ok(calls.some(call => call.url.includes("order=desc&limit=200")));
  assert.equal(result.url, "https://files.manuscdn.com/final-image.png");
  assert.equal(calls.filter(call => call.url.endsWith("/v2/task.create")).length, 1);
  assert.equal(calls.filter(call => call.url.includes("/v2/task.listMessages")).length, 1);
  assert.equal(calls.filter(call => call.url.includes("/v2/task.detail")).length, 1);
});


test("treats a message-level waiting status as provisional while task.detail confirms work is still running", async () => {
  const calls = [];
  let polls = 0;
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, method: options.method || "GET" });
    if (url.endsWith("/v2/task.create")) {
      return new Response(JSON.stringify({ ok: true, task_id: "waiting-but-running" }), { status: 200 });
    }
    if (url.includes("/v2/task.listMessages")) {
      polls += 1;
      return new Response(JSON.stringify({
        ok: true,
        messages: polls === 1
          ? [{ type: "status_update", status_update: { agent_status: "waiting" } }]
          : [
              { type: "assistant_message", assistant_message: { attachments: [
                { type: "image", url: "https://files.manuscdn.com/final-after-wait.png", content_type: "image/png" }
              ] } },
              { type: "status_update", status_update: { agent_status: "stopped" } }
            ]
      }), { status: 200 });
    }
    if (url.includes("/v2/task.detail")) {
      const detail = polls === 1
        ? { status: "running", has_running_background_jobs: true }
        : { status: "stopped", has_running_background_jobs: false };
      return new Response(JSON.stringify({ ok: true, task: detail }), { status: 200 });
    }
    throw new Error("Unexpected request: " + url);
  };
  const result = await createManusImage({
    apiKey: "test-key", category: getCategory(0), fetchImpl,
    pollIntervalMs: 0, sleepImpl: async () => {}
  });
  assert.equal(result.url, "https://files.manuscdn.com/final-after-wait.png");
  assert.equal(calls.filter(call => call.url.endsWith("/v2/task.create")).length, 1);
  assert.equal(calls.filter(call => call.url.includes("/v2/task.detail")).length, 2);
});

test("keeps polling when Manus reports waiting while background image work is still active", async () => {
  const calls = [];
  let polls = 0;
  const fetchImpl = async url => {
    calls.push(url);
    if (url.endsWith("/v2/task.create")) {
      return new Response(JSON.stringify({ ok: true, task_id: "waiting-with-background" }), { status: 200 });
    }
    if (url.includes("/v2/task.listMessages")) {
      polls += 1;
      return new Response(JSON.stringify({
        ok: true,
        messages: polls === 1
          ? [{ type: "status_update", status_update: { agent_status: "waiting" } }]
          : [
              { type: "status_update", status_update: { agent_status: "stopped" } },
              { type: "assistant_message", assistant_message: { attachments: [
                { type: "image", url: "https://files.manuscdn.com/background-finished.png" }
              ] } }
            ]
      }), { status: 200 });
    }
    if (url.includes("/v2/task.detail")) {
      const task = polls === 1
        ? { status: "waiting", has_running_background_jobs: true }
        : { status: "stopped", has_running_background_jobs: false };
      return new Response(JSON.stringify({ ok: true, task }), { status: 200 });
    }
    throw new Error("Unexpected request: " + url);
  };
  const result = await createManusImage({
    apiKey: "test-key", category: getCategory(0), fetchImpl,
    pollIntervalMs: 0, sleepImpl: async () => {}
  });
  assert.equal(result.url, "https://files.manuscdn.com/background-finished.png");
  assert.equal(calls.filter(url => url.endsWith("/v2/task.create")).length, 1);
});

test("does not report waiting as failure before the full ten-minute deadline", async () => {
  const calls = [];
  let clock = 0;
  const sleeps = [];
  const fetchImpl = async url => {
    calls.push(url);
    if (url.endsWith("/v2/task.create")) {
      return new Response(JSON.stringify({ ok: true, task_id: "genuinely-waiting" }), { status: 200 });
    }
    if (url.includes("/v2/task.listMessages")) {
      return new Response(JSON.stringify({ ok: true, messages: [
        { type: "status_update", status_update: { agent_status: "waiting" } }
      ] }), { status: 200 });
    }
    if (url.includes("/v2/task.detail")) {
      return new Response(JSON.stringify({ ok: true, task: {
        status: "waiting", has_running_background_jobs: false
      } }), { status: 200 });
    }
    throw new Error("Unexpected request: " + url);
  };
  await assert.rejects(
    createManusImage({
      apiKey: "test-key", category: getCategory(0), fetchImpl,
      maxWaitMs: 10000, pollIntervalMs: 6000,
      nowImpl: () => clock,
      sleepImpl: async ms => { sleeps.push(ms); clock += ms; }
    }),
    /remained waiting for user input until the ten-minute deadline/
  );
  assert.deepEqual(sleeps, [6000, 4000]);
  assert.equal(clock, 10000);
  assert.equal(calls.filter(url => url.endsWith("/v2/task.create")).length, 1);
  assert.equal(calls.filter(url => url.includes("/v2/task.detail")).length, 2);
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
    if (url.includes("/v2/task.detail")) {
      return new Response(JSON.stringify({
        ok: true, task: { status: "error", has_running_background_jobs: false }
      }), { status: 200 });
    }
    throw new Error("Unexpected request: " + url);
  };
  await assert.rejects(
    createManusImage({ apiKey: "test-key", category: getCategory(0), fetchImpl, sleepImpl: async () => {} }),
    /image-generation task failed/
  );
  assert.equal(calls.filter(call => call.url.endsWith("/v2/task.create")).length, 1);
  assert.equal(calls.filter(call => call.url.includes("/v2/task.detail")).length, 1);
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

test("in-memory scheduler claims at most one image attempt per Turkey calendar day", async () => {
  const state = {};
  const first = await claimDueImageSlot({ state, now: Date.parse("2026-12-27T12:00:00Z") });
  const duplicate = await claimDueImageSlot({ state, now: Date.parse("2026-12-27T13:00:00Z") });
  const nextDay = await claimDueImageSlot({ state, now: Date.parse("2026-12-28T12:00:00Z") });
  assert.equal(first.category.name, "رصيد MTN");
  assert.equal(duplicate, null);
  assert.equal(nextDay.category.name, "رصيد Syriatel");
  assert.equal(state.nextCategoryIndex, 2);
});

test("a failed daily publishing cycle is not retried on the same Turkey day", async () => {
  const state = {};
  const notices = [];
  const bot = { telegram: { sendMessage: async (_chatId, message) => notices.push(message) } };
  const args = {
    state, bot, chatId: "admin",
    env: { FACEBOOK_AUTO_IMAGE_PUBLISH_ENABLED: "true" },
    logger: { log() {}, warn() {}, error() {} }
  };
  const first = await runFacebookImagePublisherTick(args);
  assert.equal(first.published, false);
  assert.equal(state.status, "failed");
  assert.equal(notices.length, 1);
  assert.match(notices[0], /المرحلة التي توقفت عندها العملية: فحص إعدادات فيسبوك وسجل المنشورات/);
  assert.match(notices[0], /Facebook Page credentials are not configured/);
  assert.match(notices[0], /لم أعد تشغيل التوليد أو النشر تلقائياً/);
});


test("direct Facebook publish response is not success until the exact post appears in page history", async () => {
  const state = {};
  const now = Date.parse("2026-12-27T12:10:00Z");
  const notices = [];
  let historyReads = 0;
  const result = await runFacebookImagePublisherTick({
    state,
    bot: { telegram: { sendMessage: async (_chatId, message) => notices.push(message) } },
    chatId: "admin",
    now: () => now,
    env: { FACEBOOK_AUTO_IMAGE_PUBLISH_ENABLED: "true", FACEBOOK_PAGE_ID: "page-123", FACEBOOK_PAGE_ACCESS_TOKEN: "page-token" },
    getRecentPosts: async () => (++historyReads === 1 ? [] : [{
      id: "confirmed-post-456",
      permalinkUrl: "https://www.facebook.com/permalink.php?story_fbid=confirmed-post-456",
      message: "✨ تعرّف على قسم رصيد MTN في متجر ابن العرب ستور.\\nتصفّح الخيارات والتفاصيل المتاحة داخل المتجر.",
      timestamp: now
    }]),
    createImageImpl: async () => ({ url: "https://image.example/final.png" }),
    brandImageImpl: async () => Buffer.from("image"),
    publishPhotos: async () => ({ id: "confirmed-post-456" }),
    logger: { log() {}, warn() {}, error() {} }
  });
  assert.equal(result.published, true);
  assert.equal(historyReads, 2);
  assert.equal(state.status, "published");
  assert.match(notices[3], /بعد التحقق من سجل فيسبوك/);
  assert.match(notices[3], /https:\/\/www\.facebook\.com\/permalink\.php\?story_fbid=confirmed-post-456/);
});

test("successful publish response without a matching history entry is never reported as success", async () => {
  const state = {};
  const now = Date.parse("2026-12-27T12:10:00Z");
  const notices = [];
  const result = await runFacebookImagePublisherTick({
    state,
    bot: { telegram: { sendMessage: async (_chatId, message) => notices.push(message) } },
    chatId: "admin",
    now: () => now,
    env: { FACEBOOK_AUTO_IMAGE_PUBLISH_ENABLED: "true", FACEBOOK_PAGE_ID: "page-123", FACEBOOK_PAGE_ACCESS_TOKEN: "page-token" },
    getRecentPosts: async () => [],
    createImageImpl: async () => ({ url: "https://image.example/final.png" }),
    brandImageImpl: async () => Buffer.from("image"),
    publishPhotos: async () => ({ id: "not-visible-yet" }),
    logger: { log() {}, warn() {}, error() {} }
  });
  assert.equal(result.uncertain, true);
  assert.equal(state.status, "uncertain");
  assert.equal(notices.some(message => /تم نشر صورة/.test(message)), false);
  assert.match(notices.at(-1), /لن أعيد التوليد تلقائياً/);
});

test("ambiguous Facebook publish response is reconciled against the page history without regenerating", async () => {
  const state = {};
  const now = Date.parse("2026-12-27T12:10:00Z");
  const notices = [];
  let historyReads = 0;
  let generationCalls = 0;
  const publishedPost = {
    message: "✨ تعرّف على قسم رصيد MTN في متجر ابن العرب ستور.\\nتصفّح الخيارات والتفاصيل المتاحة داخل المتجر.",
    timestamp: now
  };
  const result = await runFacebookImagePublisherTick({
    state,
    bot: { telegram: { sendMessage: async (_chatId, message) => notices.push(message) } },
    chatId: "admin",
    now: () => now,
    env: { FACEBOOK_AUTO_IMAGE_PUBLISH_ENABLED: "true", FACEBOOK_PAGE_ID: "page-123", FACEBOOK_PAGE_ACCESS_TOKEN: "page-token" },
    getRecentPosts: async () => (++historyReads === 1 ? [] : [publishedPost]),
    createImageImpl: async () => { generationCalls += 1; return { url: "https://image.example/final.png" }; },
    brandImageImpl: async () => Buffer.from("image"),
    publishPhotos: async () => { throw new Error("connection reset after Meta accepted the post"); },
    logger: { log() {}, warn() {}, error() {} }
  });
  assert.deepEqual(result, { published: true, confirmedFromHistory: true, category: "رصيد MTN" });
  assert.equal(historyReads, 2);
  assert.equal(generationCalls, 1);
  assert.equal(state.status, "published");
  assert.equal(state.lastCategory, "رصيد MTN");
  assert.equal(notices.length, 4);
  assert.match(notices[0], /بدأ توليد صورة قسم رصيد MTN عبر Manus/);
  assert.match(notices[1], /اكتمل توليد صورة قسم رصيد MTN عبر Manus/);
  assert.match(notices[2], /جاري النشر الآن على Facebook/);
  assert.match(notices[3], /تأكد نشر صورة قسم رصيد MTN من سجل فيسبوك/);
});

test("ambiguous Facebook publish response fails closed when history cannot be checked", async () => {
  const state = {};
  const now = Date.parse("2026-12-27T12:10:00Z");
  const result = await runFacebookImagePublisherTick({
    state,
    bot: { telegram: { sendMessage: async () => {} } },
    chatId: "admin",
    now: () => now,
    env: { FACEBOOK_AUTO_IMAGE_PUBLISH_ENABLED: "true", FACEBOOK_PAGE_ID: "page-123", FACEBOOK_PAGE_ACCESS_TOKEN: "page-token" },
    getRecentPosts: async () => [],
    createImageImpl: async () => ({ url: "https://image.example/final.png" }),
    brandImageImpl: async () => Buffer.from("image"),
    publishPhotos: async () => { throw new Error("connection reset"); },
    logger: { log() {}, warn() {}, error() {} }
  });
  assert.equal(result.uncertain, true);
  assert.equal(state.status, "uncertain");
  assert.equal(state.lastFailureCode, "FACEBOOK_PUBLISH_NOT_VISIBLE_YET");
});

test("restart recovery detects an already-published category image and skips another Manus generation", async () => {
  const state = {};
  const notices = [];
  let generationOrPublishCalls = 0;
  const now = Date.parse("2026-12-27T12:10:00Z");
  const bot = { telegram: { sendMessage: async (_chatId, message) => notices.push(message) } };
  const result = await runFacebookImagePublisherTick({
    state,
    bot,
    chatId: "admin",
    now: () => now,
    env: {
      FACEBOOK_AUTO_IMAGE_PUBLISH_ENABLED: "true",
      FACEBOOK_PAGE_ID: "page-123",
      FACEBOOK_PAGE_ACCESS_TOKEN: "page-token"
    },
    getRecentPosts: async () => [{
      message: "✨ تعرّف على قسم رصيد MTN في متجر ابن العرب ستور.\nتصفّح الخيارات والتفاصيل المتاحة داخل المتجر.",
      timestamp: now - 60_000
    }],
    publishPhotos: async () => { generationOrPublishCalls += 1; return { id: "unexpected" }; },
    fetchImpl: async () => { generationOrPublishCalls += 1; throw new Error("Manus must not be called"); },
    logger: { log() {}, warn() {}, error() {} }
  });
  assert.deepEqual(result, { skipped: "already_published_today", category: "رصيد MTN" });
  assert.equal(state.status, "published");
  assert.equal(state.lastCategory, "رصيد MTN");
  assert.equal(state.nextCategoryIndex, 1);
  assert.equal(generationOrPublishCalls, 0);
  assert.equal(notices.length, 0);
});

test("scheduler catches up once after 3 PM Turkey time when the service starts late", async () => {
  let currentTime = Date.parse("2026-12-27T13:10:00Z");
  const scheduled = [];
  const calls = [];
  const setTimeoutImpl = (callback, delay) => {
    const timer = { callback, delay, unref() {} };
    scheduled.push(timer);
    return timer;
  };
  const stop = startFacebookImagePublisher({
    bot: { telegram: { sendMessage: async () => {} } },
    chatId: "admin",
    env: { FACEBOOK_AUTO_IMAGE_PUBLISH_ENABLED: "true" },
    now: () => currentTime,
    setTimeoutImpl,
    clearTimeoutImpl() {},
    logger: { log() {}, warn() {}, error() {} },
    runTick: async () => { calls.push(currentTime); return { skipped: "already_published_today" }; }
  });
  assert.equal(scheduled.length, 1);
  assert.equal(scheduled[0].delay, 1000);
  await scheduled[0].callback();
  assert.equal(calls.length, 1);
  assert.equal(scheduled.length, 2);
  assert.equal(scheduled[1].delay, getNextIstanbulThreePm(currentTime) - currentTime);
  stop();
});

