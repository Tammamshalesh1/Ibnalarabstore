const test = require("node:test");
const assert = require("node:assert/strict");
const {
  SCHEDULE_INTERVAL_MINUTES,
  getCurrentScheduleSlot,
  getNextScheduleSlot,
  generateUniqueFacebookPost,
  similarityScore,
  findSimilarFacebookPost,
  getTopicForSlot,
  resetGenerationConversation,
  getGenerationConversation,
  buildBoundedGenerationMessages,
  estimateManusTokens
} = require("../facebook-auto-publisher.cjs");

const samplePost = "هل تحب أن تكون تجربتك الرقمية أوضح وأسهل؟ تصفّح تفاصيل الخدمات المتاحة في المتجر، واقرأ المتطلبات الظاهرة قبل تقديم الطلب. بهذه الخطوات تعرف الخيارات المناسبة لك وتتابع احتياجك بثقة وراحة، من دون استعجال أو التباس.";

function outputEvents(post, success = true, error = null) {
  return {
    ok: true,
    messages: [
      { type: "status_update", status_update: { agent_status: "stopped" } },
      {
        type: "structured_output_result",
        structured_output_result: {
          success,
          value: { post: success ? post : "" },
          error
        }
      }
    ]
  };
}

function stoppedWithoutOutput() {
  return {
    ok: true,
    messages: [{ type: "status_update", status_update: { agent_status: "stopped" } }]
  };
}

function httpResponse(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload
  };
}

function pickSequence(sequence, index, fallback) {
  if (!sequence?.length) return fallback;
  return sequence[Math.min(index, sequence.length - 1)];
}

function responseFor(spec) {
  if (spec && Object.hasOwn(spec, "httpStatus")) {
    return httpResponse(spec.payload, spec.httpStatus);
  }
  return httpResponse(spec);
}

function manusFetch({
  posts = [samplePost],
  calls = [],
  messageResponses,
  detailResponses,
  createStatus = 200,
  createPayload
} = {}) {
  let creates = 0;
  let messagePolls = 0;
  let detailPolls = 0;
  return async (url, options = {}) => {
    calls.push({ url, options });
    if (url === "https://api.manus.ai/v2/task.create") {
      creates++;
      return httpResponse(createPayload || { ok: true, task_id: "task-" + creates, request_id: "req-" + creates }, createStatus);
    }
    if (url.startsWith("https://api.manus.ai/v2/task.listMessages?")) {
      const taskId = new URL(url).searchParams.get("task_id");
      const postIndex = Number(taskId.split("-")[1]) - 1;
      const spec = pickSequence(messageResponses, messagePolls++, outputEvents(posts[postIndex] || samplePost));
      return responseFor(spec);
    }
    if (url.startsWith("https://api.manus.ai/v2/task.detail?")) {
      const spec = pickSequence(detailResponses, detailPolls++, {
        ok: true,
        task: { status: "stopped", has_running_background_jobs: false }
      });
      return responseFor(spec);
    }
    throw new Error("Unexpected Manus URL: " + url);
  };
}

test("publishing interval is fixed at 159 minutes", () => {
  assert.equal(SCHEDULE_INTERVAL_MINUTES, 159);
});

test("continuous schedule preserves an exact 159-minute interval across midnight", () => {
  const first = getNextScheduleSlot(new Date("2026-12-15T00:00:00.000Z"));
  const second = getNextScheduleSlot(new Date(first.at.getTime() + 1));
  assert.equal(second.at.getTime() - first.at.getTime(), 159 * 60 * 1000);
  assert.equal(getCurrentScheduleSlot(first.at).key, first.key);
  assert.equal(getCurrentScheduleSlot(new Date(first.at.getTime() + 60 * 1000)), null);
  assert.equal(getCurrentScheduleSlot(second.at).key, second.key);
});

test("next slot remains cadence-anchored after multiple days", () => {
  const now = new Date("2026-12-20T12:34:00.000Z");
  const next = getNextScheduleSlot(now);
  const following = getNextScheduleSlot(new Date(next.at.getTime() + 1));
  assert.equal(following.at.getTime() - next.at.getTime(), 159 * 60 * 1000);
  assert.ok(next.at.getTime() > now.getTime());
});

test("topic focus rotates across sequential publishing slots", () => {
  const topics = Array.from({ length: 8 }, (_, slot) => getTopicForSlot("2026-12-15", slot));
  assert.equal(new Set(topics).size, 8);
});

test("similarity utility remains symmetric and bounded", () => {
  const a = "خدمات التطبيقات الرقمية والشحن";
  const b = "شحن التطبيقات الرقمية والخدمات";
  assert.equal(similarityScore(a, b), similarityScore(b, a));
  assert.ok(similarityScore(a, b) >= 0 && similarityScore(a, b) <= 1);
  assert.equal(findSimilarFacebookPost("same text", ["same text"]).duplicate, true);
});

test("Manus API v2 returns structured posts and receives previous generated conversation as context", async () => {
  resetGenerationConversation();
  const generated = [samplePost, "حافظ على أمان حساباتك الرقمية ولا تشارك كلمات المرور أو رموز التحقق مع أي شخص. استخدم قنوات التواصل الرسمية عند الحاجة للمساعدة، وراجع إعدادات الحماية بصورة دورية لتبقى تجربتك أكثر اطمئناناً."];
  const calls = [];
  const fetchImpl = manusFetch({ posts: generated, calls });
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
  const secondRequest = JSON.parse(createCalls[1].options.body);
  assert.match(secondRequest.message.content[0].text, /هل تحب أن تكون تجربتك الرقمية أوضح/);
  assert.match(secondRequest.message.content[0].text, /رسائل المساعد السابقة/);
  assert.equal(getGenerationConversation().filter(message => message.role === "assistant").length, 2);
  assert.match(second, /حافظ على أمان حساباتك/);
  assert.ok(calls.every(call => call.url.startsWith("https://api.manus.ai/")));
  assert.equal(calls.some(call => /openrouter|generativelanguage/i.test(call.url)), false);
});

test("task creation sends the required private structured-output schema", async () => {
  resetGenerationConversation();
  const calls = [];
  await generateUniqueFacebookPost({
    dateKey: "2026-12-15", slotIndex: 1, manusApiKey: "manus-test-key",
    fetchImpl: manusFetch({ calls }), pollIntervalMs: 0, sleepImpl: async () => {}
  });
  const createCall = calls.find(call => call.url.endsWith("/v2/task.create"));
  const body = JSON.parse(createCall.options.body);
  assert.equal(body.share_visibility, "private");
  assert.equal(body.agent_profile, "2.0-lite");
  assert.deepEqual(body.structured_output_schema, {
    type: "object",
    properties: { post: { type: "string" } },
    required: ["post"],
    additionalProperties: false
  });
  assert.match(createCall.options.body, /structured_output_schema/);
  const listCall = calls.find(call => call.url.includes("/v2/task.listMessages?"));
  assert.equal(new URL(listCall.url).searchParams.get("limit"), "200");
  const detailCall = calls.find(call => call.url.includes("/v2/task.detail?"));
  assert.equal(new URL(detailCall.url).searchParams.get("task_id"), "task-1");
  assert.equal(calls.some(call => call.url.includes("facebook.com")), false);
});

test("waits for background work and an explicit stopped status before accepting structured output", async () => {
  resetGenerationConversation();
  const calls = [];
  const details = [
    { ok: true, task: { status: "stopped", has_running_background_jobs: true } },
    { ok: true, task: { status: "stopped" } },
    { ok: true, task: { status: "stopped", has_running_background_jobs: false } }
  ];
  const post = await generateUniqueFacebookPost({
    dateKey: "2026-12-15", slotIndex: 0, manusApiKey: "manus-test-key",
    fetchImpl: manusFetch({ calls, detailResponses: details }),
    pollIntervalMs: 0, sleepImpl: async () => {}
  });
  assert.match(post, /هل تحب أن تكون تجربتك الرقمية أوضح/);
  assert.equal(calls.filter(call => call.url.includes("/v2/task.detail?")).length, 3);
});

test("continues polling when task.detail says the main task is still running", async () => {
  resetGenerationConversation();
  const details = [
    { ok: true, task: { status: "running", has_running_background_jobs: false } },
    { ok: true, task: { status: "stopped", has_running_background_jobs: false } }
  ];
  const calls = [];
  await generateUniqueFacebookPost({
    dateKey: "2026-12-15", slotIndex: 0, manusApiKey: "manus-test-key",
    fetchImpl: manusFetch({ calls, detailResponses: details }),
    pollIntervalMs: 0, sleepImpl: async () => {}
  });
  assert.equal(calls.filter(call => call.url.includes("/v2/task.detail?")).length, 2);
});

test("reports structured extraction failures without logging returned content", async () => {
  resetGenerationConversation();
  const calls = [];
  const fetchImpl = manusFetch({
    calls,
    messageResponses: [outputEvents("", false, "synthetic extraction detail")]
  });
  await assert.rejects(
    generateUniqueFacebookPost({
      dateKey: "2026-12-15", slotIndex: 0, manusApiKey: "manus-test-key",
      fetchImpl, pollIntervalMs: 0, sleepImpl: async () => {}
    }),
    error => {
      assert.equal(error.diagnostics.taskStatus, "stopped");
      assert.equal(error.diagnostics.hasStructuredOutput, true);
      assert.equal(error.diagnostics.extractionReason, "structured_output_unsuccessful");
      assert.equal(JSON.stringify(error.diagnostics).includes("synthetic extraction detail"), false);
      return true;
    }
  );
  assert.equal(getGenerationConversation().length, 0);
});

test("rejects empty or non-string structured post values", async () => {
  for (const post of ["", 17, null]) {
    resetGenerationConversation();
    const calls = [];
    await assert.rejects(
      generateUniqueFacebookPost({
        dateKey: "2026-12-15", slotIndex: 0, manusApiKey: "manus-test-key",
        fetchImpl: manusFetch({ calls, messageResponses: [outputEvents(post)] }),
        pollIntervalMs: 0, sleepImpl: async () => {}
      }),
      error => error.diagnostics.extractionReason === "structured_output_post_empty_or_invalid"
    );
  }
});

test("waits until the deadline rather than accepting stopped without structured output", async () => {
  resetGenerationConversation();
  let creates = 0;
  const calls = [];
  const fetchImpl = manusFetch({
    calls,
    messageResponses: [stoppedWithoutOutput()]
  });
  await assert.rejects(
    generateUniqueFacebookPost({
      dateKey: "2026-12-15", slotIndex: 0, manusApiKey: "manus-test-key",
      fetchImpl: async (url, options) => {
        if (url.endsWith("/v2/task.create")) creates++;
        return fetchImpl(url, options);
      },
      maxWaitMs: 8, pollIntervalMs: 1,
      sleepImpl: ms => new Promise(resolve => setTimeout(resolve, Math.max(1, ms)))
    }),
    error => {
      assert.equal(error.diagnostics.taskStatus, "stopped");
      assert.equal(error.diagnostics.hasStructuredOutput, false);
      assert.equal(error.diagnostics.extractionReason, "structured_output_missing_after_stop");
      return true;
    }
  );
  assert.equal(creates, 1);
});

test("reports API create status and error code without echoing the API response", async () => {
  resetGenerationConversation();
  await assert.rejects(
    generateUniqueFacebookPost({
      dateKey: "2026-12-15", slotIndex: 0, manusApiKey: "manus-test-key",
      fetchImpl: manusFetch({
        createStatus: 401,
        createPayload: { ok: false, error: { code: "unauthenticated", message: "sensitive response detail" } }
      })
    }),
    error => {
      assert.equal(error.diagnostics.httpStatus, 401);
      assert.equal(error.diagnostics.manusErrorCode, "unauthenticated");
      assert.equal(error.diagnostics.extractionReason, "task_create_rejected");
      assert.equal(JSON.stringify(error.diagnostics).includes("sensitive response detail"), false);
      return true;
    }
  );
});

test("reports task.detail HTTP errors safely", async () => {
  resetGenerationConversation();
  await assert.rejects(
    generateUniqueFacebookPost({
      dateKey: "2026-12-15", slotIndex: 0, manusApiKey: "manus-test-key",
      fetchImpl: manusFetch({
        detailResponses: [{
          httpStatus: 403,
          payload: { ok: false, error: { code: "forbidden", message: "private response detail" } }
        }]
      }),
      pollIntervalMs: 0, sleepImpl: async () => {}
    }),
    error => {
      assert.equal(error.diagnostics.httpStatus, 403);
      assert.equal(error.diagnostics.manusErrorCode, "forbidden");
      assert.equal(error.diagnostics.taskStatus, "stopped");
      assert.equal(error.diagnostics.extractionReason, "task_detail_http_error");
      assert.equal(JSON.stringify(error.diagnostics).includes("private response detail"), false);
      return true;
    }
  );
});

test("retries transient task.detail failures before reading the final result", async () => {
  resetGenerationConversation();
  const calls = [];
  await generateUniqueFacebookPost({
    dateKey: "2026-12-15", slotIndex: 0, manusApiKey: "manus-test-key",
    fetchImpl: manusFetch({
      calls,
      detailResponses: [
        { httpStatus: 503, payload: { ok: false, error: { code: "temporary_unavailable" } } },
        { ok: true, task: { status: "stopped", has_running_background_jobs: false } }
      ]
    }),
    pollIntervalMs: 0, sleepImpl: async () => {}
  });
  assert.equal(calls.filter(call => call.url.includes("/v2/task.detail?")).length, 2);
});

test("retries a transient messages response without creating another task", async () => {
  resetGenerationConversation();
  const calls = [];
  const fetchImpl = manusFetch({
    calls,
    messageResponses: [
      { httpStatus: 503, payload: { ok: false, error: { code: "temporary_unavailable" } } },
      outputEvents(samplePost)
    ]
  });
  await generateUniqueFacebookPost({
    dateKey: "2026-12-15", slotIndex: 0, manusApiKey: "manus-test-key",
    fetchImpl, pollIntervalMs: 0, sleepImpl: async () => {}
  });
  assert.equal(calls.filter(call => call.url.endsWith("/v2/task.create")).length, 1);
  assert.equal(calls.filter(call => call.url.includes("/v2/task.listMessages?")).length, 2);
});

test("fails closed when Manus is waiting for user input", async () => {
  resetGenerationConversation();
  await assert.rejects(
    generateUniqueFacebookPost({
      dateKey: "2026-12-15", slotIndex: 0, manusApiKey: "manus-test-key",
      fetchImpl: manusFetch({
        messageResponses: [{
          ok: true,
          messages: [{ type: "status_update", status_update: { agent_status: "waiting" } }]
        }]
      }),
      pollIntervalMs: 0, sleepImpl: async () => {}
    }),
    error => error.diagnostics.extractionReason === "task_waiting_for_input" &&
      error.diagnostics.taskStatus === "waiting"
  );
});

test("task errors are classified without including upstream message text", async () => {
  resetGenerationConversation();
  await assert.rejects(
    generateUniqueFacebookPost({
      dateKey: "2026-12-15", slotIndex: 0, manusApiKey: "manus-test-key",
      fetchImpl: manusFetch({
        messageResponses: [{
          ok: true,
          messages: [
            { type: "status_update", status_update: { agent_status: "error" } },
            { type: "error_message", error_message: { error_type: "agent_failure", content: "private agent detail" } }
          ]
        }]
      }),
      pollIntervalMs: 0, sleepImpl: async () => {}
    }),
    error => {
      assert.equal(error.diagnostics.manusErrorCode, "agent_failure");
      assert.equal(error.diagnostics.taskStatus, "error");
      assert.equal(error.diagnostics.extractionReason, "manus_task_error");
      assert.equal(JSON.stringify(error.diagnostics).includes("private agent detail"), false);
      return true;
    }
  );
});

test("does not retry task.create after an ambiguous response", async () => {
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
    /task creation request failed/
  );
  assert.equal(creates, 1);
});

test("deadline does not create a duplicate task", async () => {
  resetGenerationConversation();
  let creates = 0;
  const calls = [];
  await assert.rejects(
    generateUniqueFacebookPost({
      dateKey: "2026-12-15", slotIndex: 0, manusApiKey: "manus-test-key",
      maxWaitMs: 0,
      fetchImpl: async (url, options) => {
        calls.push({ url, options });
        if (url.endsWith("/v2/task.create")) {
          creates++;
          return httpResponse({ ok: true, task_id: "task-deadline" });
        }
        throw new Error("Polling should not start");
      }
    }),
    error => error.diagnostics.extractionReason === "task_deadline_exceeded"
  );
  assert.equal(creates, 1);
});

test("bounds Manus context and keeps recent generated posts without replaying old prompts", () => {
  resetGenerationConversation();
  const history = [];
  for (let index = 0; index < 24; index++) {
    history.push({ role: "user", content: "قديم جداً لا ترسله " + String(index).repeat(250) });
    history.push({ role: "assistant", content: "منشور سابق " + String(index).repeat(900) });
  }
  const messages = buildBoundedGenerationMessages("تعليمات المنشور الحالي " + "جديد ".repeat(120), history);
  const includedPosts = messages.filter(message => message.role === "assistant");
  const fullText = messages.map(message => message.content).join("\n");
  assert.ok(messages.every(message => message.role !== "user" || message.content.startsWith("تعليمات المنشور الحالي")));
  assert.ok(includedPosts.length > 0);
  assert.ok(includedPosts.length < 8);
  assert.ok(includedPosts[includedPosts.length - 1].content.includes("23".repeat(10)));
  assert.ok(estimateManusTokens(fullText) < 3800);
});

test("rejects a current prompt that cannot fit the safe Manus request budget", () => {
  assert.throws(
    () => buildBoundedGenerationMessages("طويل ".repeat(7000), []),
    error => error.diagnostics.extractionReason === "prompt_exceeds_safe_budget"
  );
});

test("generation fails clearly when MANUS_API_KEY is missing", async () => {
  resetGenerationConversation();
  let calls = 0;
  await assert.rejects(
    generateUniqueFacebookPost({
      dateKey: "2026-12-15", slotIndex: 0, manusApiKey: "",
      fetchImpl: async () => { calls++; throw new Error("Must not call Manus"); }
    }),
    /MANUS_API_KEY/
  );
  assert.equal(calls, 0);
});
