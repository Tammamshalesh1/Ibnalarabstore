const test = require("node:test");
const assert = require("node:assert/strict");
const {
  SCHEDULE_HOURS,
  getCurrentScheduleSlot,
  getNextScheduleSlot,
  generateUniqueFacebookPost,
  similarityScore,
  findSimilarFacebookPost,
  getTopicForSlot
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

test("similarity check detects near-duplicate Arabic posts", () => {
  const first = "اكتشف خدمات التطبيقات الرقمية في ابن العرب ستور وتصفح الخيارات المتاحة بسهولة";
  const copied = "اكتشف خدمات التطبيقات الرقمية في ابن العرب ستور وتصفح الخيارات المتاحة اليوم";
  assert.equal(findSimilarFacebookPost(copied, [{ message: first }], 0.5).duplicate, true);
});

test("different Arabic ideas are not treated as duplicates", () => {
  const first = "احم بيانات حسابك ولا تشارك كلمة المرور مع أي شخص";
  const second = "راجع تفاصيل الخدمة والسعر والمتطلبات قبل إرسال طلب الشراء";
  assert.equal(findSimilarFacebookPost(second, [{ message: first }], 0.48).duplicate, false);
});

test("similarity score is symmetric and bounded", () => {
  const a = "خدمات التطبيقات الرقمية والشحن";
  const b = "شحن التطبيقات الرقمية والخدمات";
  assert.equal(similarityScore(a, b), similarityScore(b, a));
  assert.ok(similarityScore(a, b) >= 0 && similarityScore(a, b) <= 1);
});

test("next preview slot uses Istanbul local time and advances to the next hour", () => {
  const next = getNextScheduleSlot(new Date("2026-12-15T06:30:00.000Z"));
  assert.equal(next.dateKey, "2026-12-15");
  assert.equal(next.hour, 12);
  assert.equal(next.slotIndex, 1);
  assert.equal(next.at.toISOString(), "2026-12-15T09:00:00.000Z");
});

test("Gemini generator creates a post, adds the fixed verified footer, and excludes prior page history", async () => {
  let requestBody;
  const fetchImpl = async (url, options) => {
    assert.equal(url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent");
    assert.equal(options.headers["x-goog-api-key"], "test-key");
    requestBody = JSON.parse(options.body);
    return {
      ok: true,
      json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify({
        post: "هل ترغب بتنظيم مشترياتك الرقمية؟ ابدأ بقراءة وصف الخدمة بعناية، وتأكد من الخيارات والمتطلبات الظاهرة قبل إرسال الطلب. بهذه الخطوة البسيطة تصبح تجربتك أوضح وتساعدك على اختيار ما يناسب احتياجك دون استعجال."
      }) }] } }] })
    };
  };
  const history = [{ message: "منشور سابق مختلف عن حماية الحساب وكلمة المرور ومشاركة البيانات الشخصية." }];
  const result = await generateUniqueFacebookPost({
    dateKey: "2026-12-15", slotIndex: 0, history, apiKey: "test-key", fetchImpl
  });
  assert.match(result, /واتساب حصراً/);
  assert.match(result, /0536 630 38 97/);
  assert.match(result, /https:\/\/ibnalarabstore-d92cf\.web\.app/);
  assert.match(requestBody.contents[0].parts[0].text, /آخر المنشورات المنشورة على الصفحة/);
  assert.equal(requestBody.generationConfig.responseMimeType, "application/json");
});

test("Gemini generator retries a near-duplicate and accepts a genuinely different idea", async () => {
  const previous = "تصفح خدمات التطبيقات الرقمية في متجرنا وتعرف على كل الخيارات المتاحة بسهولة، وراجع وصف كل خدمة وتفاصيلها قبل أن ترسل طلبك حتى تختار ما يناسب احتياجك.";
  const responses = [
    "تصفح خدمات التطبيقات الرقمية في متجرنا وتعرف على كل الخيارات المتاحة بسهولة اليوم، وراجع وصف كل خدمة وتفاصيلها قبل أن ترسل طلبك حتى تختار ما يناسب احتياجك.",
    "حافظ على أمان حسابك ولا ترسل كلمة المرور أو رموز التحقق لأي شخص، واستخدم قنوات التواصل الرسمية عند حاجتك للمساعدة."
  ];
  let calls = 0;
  const fetchImpl = async () => ({
    ok: true,
    json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify({ post: responses[calls++] }) }] } }] })
  });
  const result = await generateUniqueFacebookPost({
    dateKey: "2026-12-15", slotIndex: 1, history: [{ message: previous }],
    apiKey: "test-key", fetchImpl, maxAttempts: 2
  });
  assert.equal(calls, 2);
  assert.match(result, /حافظ على أمان حسابك/);
});

test("Gemini generator fails closed when API credentials are absent", async () => {
  await assert.rejects(
    generateUniqueFacebookPost({ dateKey: "2026-12-15", slotIndex: 0, history: [], apiKey: "" }),
    /GEMINI_API_KEY/
  );
});

test("Gemini generator fails closed when all generated options duplicate existing page posts", async () => {
  const previous = "استخدم المتجر لتصفح خدمات التطبيقات الرقمية المتاحة ومراجعة الخيارات قبل الطلب، وخذ وقتك لقراءة تفاصيل كل خدمة ومتطلباتها حتى تتأكد من اختيارك الصحيح قبل المتابعة.";
  const fetchImpl = async () => ({
    ok: true,
    json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify({
      post: "استخدم المتجر لتصفح خدمات التطبيقات الرقمية المتاحة ومراجعة الخيارات قبل الطلب اليوم، وخذ وقتك لقراءة تفاصيل كل خدمة ومتطلباتها حتى تتأكد من اختيارك الصحيح قبل المتابعة."
    }) }] } }] })
  });
  await assert.rejects(
    generateUniqueFacebookPost({
      dateKey: "2026-12-15", slotIndex: 0, history: [{ message: previous }],
      apiKey: "test-key", fetchImpl, maxAttempts: 2
    }),
    /sufficiently distinct/
  );
});


test("Gemini generator retries temporary 503 responses and succeeds without publishing", async () => {
  let calls = 0;
  const delays = [];
  const fetchImpl = async () => {
    calls++;
    if (calls === 1) {
      return {
        ok: false,
        status: 503,
        headers: { get: () => null },
        text: async () => JSON.stringify({ error: { status: "UNAVAILABLE", message: "temporary overload" } })
      };
    }
    return {
      ok: true,
      json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify({
        post: "حافظ على تنظيم مشترياتك الرقمية من خلال مراجعة تفاصيل كل خدمة ومتطلباتها قبل إرسال الطلب. خذ وقتك في مقارنة الخيارات المتاحة داخل المتجر، وتأكد من اختيار ما يناسب احتياجك، ويمكنك التواصل معنا للاستفسار عن خطوات الاستخدام بطريقة واضحة وآمنة."
      }) }] } }] })
    };
  };
  const result = await generateUniqueFacebookPost({
    dateKey: "2026-12-15", slotIndex: 0, history: [], apiKey: "test-key",
    fetchImpl, sleepImpl: async ms => delays.push(ms), retryDelayMs: 10
  });
  assert.equal(calls, 2);
  assert.deepEqual(delays, [10]);
  assert.match(result, /واتساب حصراً/);
});

test("Gemini generator does not retry non-transient authentication errors", async () => {
  let calls = 0;
  await assert.rejects(
    generateUniqueFacebookPost({
      dateKey: "2026-12-15", slotIndex: 0, history: [], apiKey: "test-key",
      fetchImpl: async () => {
        calls++;
        return {
          ok: false, status: 401,
          headers: { get: () => null },
          text: async () => JSON.stringify({ error: { status: "UNAUTHENTICATED", message: "invalid key" } })
        };
      },
      sleepImpl: async () => { throw new Error("must not wait"); }
    }),
    /HTTP 401 \(UNAUTHENTICATED\)/
  );
  assert.equal(calls, 1);
});
