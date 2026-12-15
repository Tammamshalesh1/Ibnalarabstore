const SCHEDULE_HOURS = Object.freeze([9, 12, 15, 18, 21]);
const STORE_URL = "https://ibnalarabstore-d92cf.web.app";
const CONTACT_FOOTER = [
  "📞 للتواصل عبر واتساب حصراً:",
  "🇹🇷 داخل تركيا: 0536 630 38 97 | 0554 588 99 06",
  "🌍 خارج تركيا: +90 536 630 38 97 | +90 554 588 99 06",
  "🌐 " + STORE_URL,
  "❤️ ابن العرب ستور… خدماتك الرقمية أقرب وأسهل."
].join("\n");

const TOPIC_ROTATION = [
  "التعريف بخدمات المتجر وكيفية اكتشاف الأقسام",
  "شرح تجربة التسجيل والوصول إلى الحساب",
  "التوعية بمراجعة تفاصيل الخدمة والسعر والمتطلبات قبل الطلب",
  "متابعة الطلبات وتنظيم تجربة العميل",
  "خدمات التطبيقات الرقمية والباقات والألعاب دون ادعاء توفر خدمة بعينها",
  "المحفظة داخل المتجر وضرورة التأكد من الرصيد قبل الشراء",
  "نصائح الاستخدام الآمن وحماية بيانات الحساب",
  "دعوة العملاء للتواصل والاستفسار عبر واتساب"
];

// This is the model's generation conversation, not Facebook Page history.
// It intentionally stays in memory only: no Firestore reads/writes are needed.
const generationConversation = [];
const MAX_CONVERSATION_MESSAGES = 24;

function resetGenerationConversation() {
  generationConversation.length = 0;
}

function getGenerationConversation() {
  return generationConversation.map(message => ({ ...message }));
}

function getIstanbulParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Istanbul",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23"
  }).formatToParts(date);
  return Object.fromEntries(parts.filter(part => part.type !== "literal").map(part => [part.type, part.value]));
}

function getCurrentScheduleSlot(date = new Date()) {
  const parts = getIstanbulParts(date);
  const hour = Number(parts.hour);
  const slotIndex = SCHEDULE_HOURS.indexOf(hour);
  if (slotIndex < 0) return null;
  return { dateKey: parts.year + "-" + parts.month + "-" + parts.day, hour, slotIndex, key: parts.year + "-" + parts.month + "-" + parts.day + "-" + hour };
}

function getNextScheduleSlot(date = new Date()) {
  const start = Math.ceil(date.getTime() / 60000) * 60000;
  for (let minuteOffset = 0; minuteOffset <= 36 * 60; minuteOffset++) {
    const candidate = new Date(start + minuteOffset * 60000);
    const parts = getIstanbulParts(candidate);
    const hour = Number(parts.hour);
    const slotIndex = SCHEDULE_HOURS.indexOf(hour);
    if (Number(parts.minute) === 0 && slotIndex >= 0) {
      return {
        dateKey: parts.year + "-" + parts.month + "-" + parts.day,
        hour, slotIndex,
        key: parts.year + "-" + parts.month + "-" + parts.day + "-" + hour,
        at: candidate
      };
    }
  }
  throw new Error("Could not determine the next Istanbul Facebook publishing slot.");
}

function comparableText(value) {
  return String(value || "")
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/\+?90[\d\s()-]{8,}/g, " ")
    .replace(/\b0?5\d[\d\s()-]{8,}/g, " ")
    .replace(/\p{M}/gu, "")
    .replace(/[\u0640]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter(token => token.length > 2);
}

function similarityScore(left, right) {
  const a = new Set(comparableText(left));
  const b = new Set(comparableText(right));
  if (!a.size || !b.size) return 0;
  let intersection = 0;
  for (const token of a) if (b.has(token)) intersection++;
  return intersection / (a.size + b.size - intersection);
}

// Kept as a utility for legacy tests/tools only. Automatic generation no longer
// reads Facebook posts or compares generated text against the Page.
function findSimilarFacebookPost(message, history, threshold = 0.55) {
  let best = { duplicate: false, score: 0, post: null };
  for (const post of Array.isArray(history) ? history : []) {
    const priorMessage = typeof post === "string" ? post : post?.message;
    if (!priorMessage) continue;
    const score = similarityScore(message, priorMessage);
    if (score > best.score) best = { duplicate: score >= threshold, score, post };
  }
  return best;
}

function getTopicForSlot(dateKey, slotIndex) {
  const [year, month, day] = String(dateKey).split("-").map(Number);
  const dayNumber = Math.floor(Date.UTC(year, month - 1, day) / 86400000);
  return TOPIC_ROTATION[(dayNumber + Number(slotIndex)) % TOPIC_ROTATION.length];
}

function buildPrompt({ dateKey, slotIndex }) {
  return [
    "أنت كاتب تسويق عربي محترف لصفحة متجر ابن العرب ستور.",
    "اكتب منشوراً عربياً جديداً بالكامل باللهجة العربية البيضاء القريبة من الشامية، جذاباً وطبيعياً وغير متكلف.",
    "مهم جداً: اقرأ رسائل المساعد السابقة في هذه المحادثة؛ إنها منشورات تم توليدها سابقاً. لا تكرر أياً منها، ولا تعِد صياغتها، ولا تستخدم نفس الفكرة أو الافتتاحية أو ترتيب الحجج أو الدعوة للتفاعل. اختر فكرة وزاوية وبنية وافتتاحية جديدة فعلاً.",
    "موضوع التركيز المقترح لهذا الموعد: " + getTopicForSlot(dateKey, slotIndex) + ". يمكنك اختيار زاوية مختلفة إذا كانت الموضوعات السابقة في المحادثة قريبة منها.",
    "لا تخترع أسعاراً أو خصومات أو عروضاً أو خدمات محددة أو ضمانات أو أوقات تنفيذ. لا تدّعِ توفر خدمة بعينها؛ اطلب من القارئ مراجعة المتاح داخل المتجر.",
    "لا تضع أرقام الهاتف أو رابط المتجر؛ ستتم إضافتها آلياً بعد النص.",
    "اكتب بين 70 و130 كلمة تقريباً، مع فقرات واضحة وإيموجي باعتدال.",
    "أعد JSON فقط بالشكل: {\"post\":\"نص المنشور\"}.",
    "تاريخ وموعد النشر: " + dateKey + "، الموعد رقم " + (Number(slotIndex) + 1) + " من خمسة."
  ].join("\n\n");
}

async function requestManusTask({
  apiKey, messages, fetchImpl,
  sleepImpl = ms => new Promise(resolve => setTimeout(resolve, ms)),
  pollIntervalMs = 2000,
  maxWaitMs = 150000
}) {
  const endpoint = "https://api.manus.ai";
  const transcript = messages.map(message => {
    const role = message.role === "assistant" ? "منشور سابق ولّده النظام" :
      message.role === "system" ? "تعليمات ثابتة" : "طلب وتعليمات";
    return role + ":\n" + String(message.content || "");
  }).join("\n\n---\n\n");

  // Do not retry task.create: if the response is lost after Manus accepted it,
  // retrying could create and charge for a duplicate task.
  const createResponse = await fetchImpl(endpoint + "/v2/task.create", {
    method: "POST",
    headers: {
      "x-manus-api-key": apiKey,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      title: "IbnAlArabStore Facebook post",
      share_visibility: "private",
      message: {
        content: [
          {
            type: "text",
            text: "اكتب منشور فيسبوك واحداً وفق التعليمات والسياق التالي. لا تنفذ أي إجراءات خارجية ولا تنشر شيئاً. أعد نتيجة post فقط.\n\n" + transcript,
            visibility: "visible"
          }
        ]
      },
      structured_output_schema: {
        type: "object",
        properties: { post: { type: "string" } },
        required: ["post"],
        additionalProperties: false
      }
    }),
    signal: AbortSignal.timeout(20000)
  });

  const createPayload = await createResponse.json().catch(() => ({}));
  if (!createResponse.ok || createPayload.ok === false) {
    const detail = String(createPayload.error?.message || createPayload.error?.code || "").slice(0, 220);
    const error = new Error("Manus task creation failed with HTTP " + createResponse.status + (detail ? ": " + detail : ""));
    error.httpStatus = createResponse.status;
    throw error;
  }
  const taskId = createPayload.task_id;
  if (!taskId) throw new Error("Manus API did not return a task_id.");

  const deadline = Date.now() + maxWaitMs;
  let lastStatus = "running";
  let lastError = "";
  while (Date.now() < deadline) {
    let response;
    try {
      const url = endpoint + "/v2/task.listMessages?task_id=" + encodeURIComponent(taskId) + "&order=asc&limit=100";
      response = await fetchImpl(url, {
        method: "GET",
        headers: { "x-manus-api-key": apiKey },
        signal: AbortSignal.timeout(15000)
      });
    } catch (error) {
      const transient = error?.name === "TimeoutError" || error?.name === "AbortError" ||
        ["ECONNRESET", "ETIMEDOUT", "EAI_AGAIN", "ECONNREFUSED"].includes(error?.code);
      if (!transient) throw error;
      await sleepImpl(Math.min(pollIntervalMs, 3000));
      continue;
    }

    if (!response.ok) {
      if (response.status === 429 || response.status >= 500) {
        await sleepImpl(Math.min(pollIntervalMs, 5000));
        continue;
      }
      const detail = await response.text().catch(() => "");
      throw new Error("Manus task polling failed with HTTP " + response.status + (detail ? ": " + detail.slice(0, 180) : ""));
    }

    const payload = await response.json();
    if (payload.ok === false) {
      throw new Error("Manus task polling failed: " + String(payload.error?.message || payload.error?.code || "unknown error").slice(0, 220));
    }
    const events = Array.isArray(payload.messages) ? payload.messages : [];
    const structured = events.find(event => event.type === "structured_output_result")?.structured_output_result;
    if (structured) {
      if (!structured.success) throw new Error("Manus could not extract the Facebook post: " + String(structured.error || "structured output failed").slice(0, 180));
      return structured.value;
    }

    for (const event of events) {
      if (event.type === "error_message") lastError = String(event.error_message?.content || "Manus task failed");
      if (event.type === "status_update") lastStatus = String(event.status_update?.agent_status || lastStatus);
    }
    if (lastStatus === "error") throw new Error("Manus task failed: " + lastError.slice(0, 220));
    if (lastStatus === "waiting") throw new Error("Manus task is waiting for user input; refusing to publish an incomplete result.");
    if (lastStatus === "stopped") {
      const assistantText = events
        .filter(event => event.type === "assistant_message")
        .map(event => String(event.assistant_message?.content || ""))
        .filter(Boolean)
        .join("\n");
      const match = assistantText.match(/\{[\s\S]*\}/);
      if (match) {
        try {
          const parsed = JSON.parse(match[0]);
          if (typeof parsed.post === "string" && parsed.post.trim()) return parsed;
        } catch {}
      }
      // Structured output may arrive in the next event page after stopped.
      await sleepImpl(Math.min(pollIntervalMs, 1000));
      continue;
    }
    await sleepImpl(pollIntervalMs);
  }

  const timeoutError = new Error("Manus task " + taskId + " did not finish within " + maxWaitMs + "ms; it was not submitted again.");
  timeoutError.taskId = taskId;
  throw timeoutError;
}

async function generateUniqueFacebookPost({
  dateKey, slotIndex,
  manusApiKey = process.env.MANUS_API_KEY,
  fetchImpl = globalThis.fetch,
  sleepImpl = ms => new Promise(resolve => setTimeout(resolve, ms)),
  pollIntervalMs = 2000,
  maxWaitMs = 150000
}) {
  if (typeof fetchImpl !== "function") throw new Error("Fetch is unavailable in this Node.js runtime.");
  if (!manusApiKey) throw new Error("Manus credentials are not configured; set MANUS_API_KEY in Render.");

  const prompt = buildPrompt({ dateKey, slotIndex });
  const messages = [
    {
      role: "system",
      content: "أنت كاتب منشورات تسويقية عربية لمتجر ابن العرب ستور. اعتبر رسائل المساعد السابقة منشورات تم توليدها سابقاً، وابتعد عن تكرار أفكارها وصياغاتها. لا تفحص صفحة فيسبوك ولا تطلب سجل منشوراتها. التزم بالحقائق فقط."
    },
    ...generationConversation.map(message => ({ ...message })),
    { role: "user", content: prompt }
  ];

  const parsed = await requestManusTask({
    apiKey: manusApiKey, messages, fetchImpl, sleepImpl, pollIntervalMs, maxWaitMs
  });
  const body = String(parsed?.post || "").trim();
  if (body.length < 100 || body.length > 3000) {
    throw new Error("Manus generated a Facebook post outside the allowed length.");
  }

  generationConversation.push(
    { role: "user", content: prompt },
    { role: "assistant", content: body }
  );
  while (generationConversation.length > MAX_CONVERSATION_MESSAGES) generationConversation.shift();

  return [body, "", CONTACT_FOOTER].join("\n");
}

module.exports = {

  SCHEDULE_HOURS,
  getIstanbulParts,
  getCurrentScheduleSlot,
  getNextScheduleSlot,
  generateUniqueFacebookPost,
  requestManusTask,
  similarityScore,
  findSimilarFacebookPost,
  getTopicForSlot,
  buildPrompt,
  resetGenerationConversation,
  getGenerationConversation
};
