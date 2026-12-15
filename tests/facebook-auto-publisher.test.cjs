const test = require("node:test");
const assert = require("node:assert/strict");
const {
  SCHEDULE_HOURS,
  getCurrentScheduleSlot,
  getNextScheduleSlot,
  generateUniqueFacebookPost,
  similarityScore,
  findSimilarFacebookPost,
  getTopicForSlot,
  resetGenerationConversation,
  getGenerationConversation
} = require("../facebook-auto-publisher.cjs");

function manusFetch(posts, calls = []) {
  let taskNumber = 0;
  return async (url, options = {}) => {
    calls.push({ url, options });
    if (url === "https://api.manus.ai/v2/task.create") {
      taskNumber++;
      const request = JSON.parse(options.body);
      return {
        ok: true, status: 200,
        json: async () => ({ ok: true, task_id: "task-" + taskNumber, request_id: "req-" + taskNumber })
      };
    }
    if (url.startsWith("https://api.manus.ai/v2/task.listMessages?")) {
      const taskId = new URL(url).searchParams.get("task_id");
      const index = Number(taskId.split("-")[1]) - 1;
      return {
        ok: true, status: 200,
        json: async () => ({
          ok: true,
          messages: [
            { type: "status_update", status_update: { agent_status: "stopped" } },
            { type: "structured_output_result", structured_output_result: { success: true, value: { post: posts[index] } } }
          ]
        })
      };
    }
    throw new Error("Unexpected Manus URL: " + url);
  };
}

test("publishing schedule uses the five agreed Istanbul hours", () => {
  assert.deepEqual(SCHEDULE_HOURS, [9, 12, 15, 18, 21]);
});

test("Istanbul schedule slot is detected at the exact scheduled hour", () => {
  assert.deepEqual(
    getCurrentScheduleSlot(new Date("2026-12-15T06:00:00.000Z")),
    { dateKey: "2026-12-15", hour: 9, slotIndex: 0, key: "2026-12-15-9" }
  );
  assert.equal(getCurrentScheduleSlot(new Date("2026-12-15T06:01:00.000Z")).key, "2026-12-15-9");
  assert.equal(getNextScheduleSlot(new Date("2026-12-15T06:01:00.000Z")).hour, 12);
});

test("topic focus rotates across daily publishing slots", () => {
  const topics = SCHEDULE_HOURS.map((_, slot) => getTopicForSlot("2026-12-15", slot));
  assert.equal(new Set(topics).size, 5);
});

test("similarity utility remains symmetric and bounded", () => {
  const a = "خدمات التطبيقات الرقمية والشحن";
  const b = "شحن التطبيقات الرقمية والخدمات";
  assert.equal(similarityScore(a, b), similarityScore(b, a));
  assert.ok(similarityScore(a, b) >= 0 && similarityScore(a, b) <= 1);
  assert.equal(findSimilarFacebookPost("same text", ["same text"]).duplicate, true);
});

test("Manus API v2 generates posts and receives previous generated conversation as context", async () => {
  resetGenerationConversation();
  const generated = [
    "هل ترغب بتنظيم مشترياتك الرقمية؟ ابدأ بقراءة وصف الخدمة بعناية، وتأكد من الخيارات والمتطلبات الظاهرة قبل إرسال الطلب. بهذه الخطوة البسيطة تصبح تجربتك أوضح وتساعدك على اختيار ما يناسب احتياجك دون استعجال.",
    "حافظ على أمان حساباتك الرقمية ولا تشارك كلمات المرور أو رموز التحقق مع أي شخص. استخدم دائماً قنوات التواصل الرسمية عند الحاجة للمساعدة، وراجع إعدادات الحماية بشكل دوري لتبقى تجربتك أكثر اطمئناناً."
  ];
  const calls = [];
  const fetchImpl = manusFetch(generated, calls);
  const first = await generateUniqueFacebookPost({
    dateKey: "2026-12-15", slotIndex: 0, manusApiKey: "manus-test-key",
    fetchImpl, pollIntervalMs: 0, sleepImpl: async () => {}
  });
  const second = await generateUniqueFacebookPost({
    dateKey: "2026-12-15", slotIndex: 1, manusApiKey: "manus-test-key",
    fetchImpl, pollIntervalMs: 0, sleepImpl: async () => {}
  });
  assert.match(first, /واتساب حصراً/);
  assert.match(first, /0536 630 38 97/);
  assert.match(first, /https:\/\/ibnalarabstore-d92cf\.web\.app/);
  const createCalls = calls.filter(call => call.url.endsWith("/v2/task.create"));
  assert.equal(createCalls.length, 2);
  assert.equal(createCalls[0].options.headers["x-manus-api-key"], "manus-test-key");
  assert.equal(createCalls[1].options.headers["x-manus-api-key"], "manus-test-key");
  const secondPrompt = JSON.parse(createCalls[1].options.body).message.content[0].text;
  assert.match(secondPrompt, /هل ترغب بتنظيم مشترياتك الرقمية/);
  assert.match(secondPrompt, /رسائل المساعد السابقة/);
  assert.equal(getGenerationConversation().filter(message => message.role === "assistant").length, 2);
  assert.match(second, /حافظ على أمان حساباتك/);
  assert.ok(calls.every(call => call.url.startsWith("https://api.manus.ai/")));
  assert.equal(calls.some(call => /openrouter|generativelanguage/i.test(call.url)), false);
});

test("Manus task is private and requests a structured post result", async () => {
  resetGenerationConversation();
  const calls = [];
  const post = "راجع وصف الخدمة والمتطلبات بهدوء قبل إرسال طلبك، فمعرفة التفاصيل تساعدك على اختيار الخدمة المناسبة وتنظيم تجربتك الرقمية بصورة أوضح وأكثر سهولة.";
  await generateUniqueFacebookPost({
    dateKey: "2026-12-15", slotIndex: 1, manusApiKey: "manus-test-key",
    fetchImpl: manusFetch([post], calls), pollIntervalMs: 0, sleepImpl: async () => {}
  });
  const body = JSON.parse(calls.find(call => call.url.endsWith("/v2/task.create")).options.body);
  assert.equal(body.share_visibility, "private");
  assert.equal(body.structured_output_schema.properties.post.type, "string");
  assert.deepEqual(body.structured_output_schema.required, ["post"]);
  assert.equal(body.structured_output_schema.additionalProperties, false);
});

test("Manus task creation is not retried after an ambiguous response", async () => {
  resetGenerationConversation();
  let creates = 0;
  await assert.rejects(
    generateUniqueFacebookPost({
      dateKey: "2026-12-15", slotIndex: 0, manusApiKey: "manus-test-key",
      fetchImpl: async url => {
        if (url.endsWith("/v2/task.create")) {
          creates++;
          throw new DOMException("connection lost", "TimeoutError");
        }
        throw new Error("Unexpected polling");
      }
    }),
    /connection lost/
  );
  assert.equal(creates, 1);
});

test("Manus task timeout reports its task ID without creating a second task", async () => {
  resetGenerationConversation();
  let creates = 0;
  await assert.rejects(
    generateUniqueFacebookPost({
      dateKey: "2026-12-15", slotIndex: 0, manusApiKey: "manus-test-key",
      maxWaitMs: 0,
      fetchImpl: async url => {
        if (url.endsWith("/v2/task.create")) {
          creates++;
          return { ok: true, status: 200, json: async () => ({ ok: true, task_id: "task-timeout" }) };
        }
        throw new Error("Polling should not start");
      }
    }),
    error => error.taskId === "task-timeout" && /was not submitted again/.test(error.message)
  );
  assert.equal(creates, 1);
});

test("generation fails clearly when MANUS_API_KEY is missing", async () => {
  resetGenerationConversation();
  await assert.rejects(
    generateUniqueFacebookPost({ dateKey: "2026-12-15", slotIndex: 0, manusApiKey: "" }),
    /MANUS_API_KEY/
  );
});

test("Manus errors and incomplete results do not add conversation messages", async () => {
  resetGenerationConversation();
  await assert.rejects(
    generateUniqueFacebookPost({
      dateKey: "2026-12-15", slotIndex: 0, manusApiKey: "manus-test-key",
      fetchImpl: async url => url.endsWith("/v2/task.create")
        ? { ok: true, status: 200, json: async () => ({ ok: true, task_id: "task-bad" }) }
        : { ok: true, status: 200, json: async () => ({ ok: true, messages: [
            { type: "status_update", status_update: { agent_status: "error" } },
            { type: "error_message", error_message: { content: "agent failed" } }
          ] }) },
      pollIntervalMs: 0, sleepImpl: async () => {}
    }),
    /Manus task failed: agent failed/
  );
  assert.equal(getGenerationConversation().length, 0);
});
