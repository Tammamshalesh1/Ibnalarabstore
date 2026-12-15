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

test("publishing schedule uses the five agreed Istanbul hours", () => {
  assert.deepEqual(SCHEDULE_HOURS, [9, 12, 15, 18, 21]);
});

test("Istanbul schedule slot is detected at the exact scheduled hour", () => {
  assert.deepEqual(
    getCurrentScheduleSlot(new Date("2026-12-15T06:00:00.000Z")),
    { dateKey: "2026-12-15", hour: 9, slotIndex: 0, key: "2026-12-15-9" }
  );
  assert.equal(getCurrentScheduleSlot(new Date("2026-12-15T06:01:00.000Z")).key, "2026-12-15-9");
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

test("OpenRouter generates a post and the next generation receives the prior conversation", async () => {
  resetGenerationConversation();
  const requests = [];
  const generated = [
    "هل ترغب بتنظيم مشترياتك الرقمية؟ ابدأ بقراءة وصف الخدمة بعناية، وتأكد من الخيارات والمتطلبات الظاهرة قبل إرسال الطلب. بهذه الخطوة البسيطة تصبح تجربتك أوضح وتساعدك على اختيار ما يناسب احتياجك دون استعجال.",
    "حافظ على أمان حساباتك الرقمية ولا تشارك كلمات المرور أو رموز التحقق مع أي شخص. استخدم دائماً قنوات التواصل الرسمية عند الحاجة للمساعدة، وراجع إعدادات الحماية بشكل دوري لتبقى تجربتك أكثر اطمئناناً."
  ];
  const fetchImpl = async (url, options) => {
    assert.equal(url, "https://openrouter.ai/api/v1/chat/completions");
    assert.equal(options.headers.Authorization, "Bearer openrouter-test-key");
    const body = JSON.parse(options.body);
    requests.push(body);
    return {
      ok: true,
      json: async () => ({ choices: [{ message: { content: JSON.stringify({ post: generated[requests.length - 1] }) } }] })
    };
  };
  const first = await generateUniqueFacebookPost({
    dateKey: "2026-12-15", slotIndex: 0, openRouterApiKey: "openrouter-test-key",
    fetchImpl
  });
  const second = await generateUniqueFacebookPost({
    dateKey: "2026-12-15", slotIndex: 1, openRouterApiKey: "openrouter-test-key",
    fetchImpl
  });
  assert.match(first, /واتساب حصراً/);
  assert.match(first, /0536 630 38 97/);
  assert.match(first, /https:\/\/ibnalarabstore-d92cf\.web\.app/);
  assert.match(requests[1].messages.map(message => message.content).join("\\n"), /هل ترغب بتنظيم مشترياتك الرقمية/);
  assert.match(requests[1].messages[0].content, /رسائل المساعد السابقة/);
  assert.match(requests[1].messages[2].content, /هل ترغب بتنظيم مشترياتك الرقمية/);
  assert.equal(getGenerationConversation().filter(message => message.role === "assistant").length, 2);
  assert.match(second, /حافظ على أمان حساباتك/);
});

test("OpenRouter free router uses low reasoning effort and enough output budget, and reports empty completions", async () => {
  resetGenerationConversation();
  let sentBody;
  const fetchImpl = async (_url, options) => {
    sentBody = JSON.parse(options.body);
    return {
      ok: true,
      json: async () => ({
        model: "example/free-model",
        usage: { completion_tokens: 1200 },
        choices: [{ finish_reason: "length", message: { content: null } }]
      })
    };
  };
  await assert.rejects(
    generateUniqueFacebookPost({
      dateKey: "2026-12-15", slotIndex: 0,
      openRouterApiKey: "openrouter-test-key", fetchImpl
    }),
    /finish_reason=length, model=example\/free-model, completion_tokens=1200/
  );
  assert.deepEqual(sentBody.reasoning, { effort: "low" });
  assert.deepEqual(sentBody.models, ["nvidia/nemotron-3.5-lightning:free", "z-ai/glm-5.3:free"]);
  assert.equal(sentBody.provider.allow_fallbacks, true);
  assert.equal(sentBody.max_tokens, 4096);
  assert.equal(getGenerationConversation().length, 0);
});

test("OpenRouter retries temporary 429 responses and honors Retry-After", async () => {
  resetGenerationConversation();
  let calls = 0;
  const delays = [];
  const post = "راجع وصف الخدمة والمتطلبات بهدوء قبل إرسال طلبك، فمعرفة التفاصيل تساعدك على اختيار الخدمة المناسبة وتنظيم تجربتك الرقمية بصورة أوضح وأكثر سهولة.";
  const result = await generateUniqueFacebookPost({
    dateKey: "2026-12-15", slotIndex: 1,
    openRouterApiKey: "openrouter-test-key",
    fetchImpl: async () => {
      calls++;
      if (calls < 3) {
        return {
          ok: false, status: 429,
          headers: { get: name => name.toLowerCase() === "retry-after" ? "2" : null },
          text: async () => JSON.stringify({ error: { code: "rate_limit_exceeded" } })
        };
      }
      return {
        ok: true,
        json: async () => ({ choices: [{ message: { content: JSON.stringify({ post }) } }] })
      };
    },
    sleepImpl: async ms => { delays.push(ms); }
  });
  assert.equal(calls, 3);
  assert.deepEqual(delays, [2000, 2000]);
  assert.match(result, /راجع وصف الخدمة والمتطلبات/);
});

test("OpenRouter retries transient timeouts before succeeding", async () => {
  resetGenerationConversation();
  let calls = 0;
  const delays = [];
  const post = "راجع تفاصيل الخدمة والمتطلبات قبل إرسال طلبك، فاختيار الخدمة المناسبة يبدأ بفهم المعلومات المتاحة وتنظيم احتياجك الرقمي بهدوء ووضوح.";
  const result = await generateUniqueFacebookPost({
    dateKey: "2026-12-15", slotIndex: 2,
    openRouterApiKey: "openrouter-test-key",
    fetchImpl: async (_url, options) => {
      calls++;
      assert.ok(options.signal);
      if (calls < 3) throw new DOMException("inference timed out", "TimeoutError");
      return {
        ok: true,
        json: async () => ({ choices: [{ message: { content: JSON.stringify({ post }) } }] })
      };
    },
    sleepImpl: async ms => { delays.push(ms); }
  });
  assert.equal(calls, 3);
  assert.deepEqual(delays, [1000, 2000]);
  assert.match(result, /راجع تفاصيل الخدمة والمتطلبات/);
});

test("OpenRouter accepts multipart text content from routed providers", async () => {
  resetGenerationConversation();
  const post = "احرص على مراجعة تفاصيل الخدمة قبل الطلب، وقارن الخيارات المتاحة بهدوء حتى تختار ما يناسب احتياجك. وضوح المتطلبات يساعدك على تجربة أفضل ويجنبك الالتباس أثناء تنفيذ طلبك.";
  const result = await generateUniqueFacebookPost({
    dateKey: "2026-12-15", slotIndex: 1,
    openRouterApiKey: "openrouter-test-key",     fetchImpl: async () => ({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: [{ type: "text", text: JSON.stringify({ post }) }] } }]
      })
    })
  });
  assert.match(result, /احرص على مراجعة تفاصيل الخدمة/);
});

test("OpenRouter failure does not call Gemini even if a legacy Gemini key is supplied", async () => {
  resetGenerationConversation();
  const urls = [];
  await assert.rejects(
    generateUniqueFacebookPost({
      dateKey: "2026-12-15", slotIndex: 2,
      openRouterApiKey: "openrouter-test-key", geminiApiKey: "legacy-gemini-key",
      fetchImpl: async (url) => {
        urls.push(url);
        return { ok: false, status: 429, text: async () => JSON.stringify({ error: { code: "rate_limit_exceeded" } }) };
      },
      sleepImpl: async () => {}
    }),
    /OpenRouter content generation failed with HTTP 429/
  );
  assert.equal(urls.length, 3);
  assert.ok(urls.every(url => url.includes("openrouter.ai")));
  assert.equal(urls.some(url => url.includes("generativelanguage.googleapis.com")), false);
});

test("generation fails clearly when no free API credentials are configured", async () => {
  resetGenerationConversation();
  await assert.rejects(
    generateUniqueFacebookPost({ dateKey: "2026-12-15", slotIndex: 0, openRouterApiKey: "" }),
    /OPENROUTER_API_KEY/
  );
});

test("generation does not read Facebook history or perform a separate duplicate rejection", async () => {
  resetGenerationConversation();
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return {
      ok: true,
      json: async () => ({ choices: [{ message: { content: JSON.stringify({
        post: "اكتشف طريقة أكثر تنظيماً لمتابعة احتياجاتك الرقمية، وابدأ بمراجعة المعلومات المتاحة لكل خدمة قبل إرسال الطلب. قراءة التفاصيل تساعدك على فهم الخطوات واختيار ما يناسبك بهدوء."
      }) } }] })
    };
  };
  await generateUniqueFacebookPost({
    dateKey: "2026-12-15", slotIndex: 3,
    openRouterApiKey: "openrouter-test-key", fetchImpl
  });
  assert.equal(calls, 1);
  assert.equal(getGenerationConversation().filter(message => message.role === "assistant").length, 1);
});
