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

async function requestOpenRouter({
  apiKey, model, messages, fetchImpl,
  sleepImpl = ms => new Promise(resolve => setTimeout(resolve, ms))
}) {
  const endpoint = "https://openrouter.ai/api/v1/chat/completions";
  let response;
  let lastTransientError = null;
  // Free providers can be saturated or slow. Retry rate limits, temporary
  // server errors, timeouts and transient network failures with bounded backoff.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      response = await fetchImpl(endpoint, {
        method: "POST",
        headers: { Authorization: "Bearer " + apiKey, "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          models: [
            "nvidia/nemotron-3.5-lightning:free",
            "z-ai/glm-5.3:free"
          ],
          provider: { allow_fallbacks: true },
          messages,
          temperature: 0.8,
          reasoning: { effort: "low" },
          max_tokens: 4096,
          response_format: { type: "json_object" }
        }),
        // Free inference endpoints may take longer than 30 seconds under load.
        signal: AbortSignal.timeout(60000)
      });
      if (response.ok || (response.status !== 429 && response.status < 500) || attempt === 2) break;
      const retryAfter = response.headers?.get?.("retry-after");
      const retrySeconds = retryAfter && Number.isFinite(Number(retryAfter))
        ? Number(retryAfter)
        : 1 + attempt;
      const delayMs = Math.max(250, Math.min(10000, retrySeconds * 1000));
      await sleepImpl(delayMs);
    } catch (error) {
      lastTransientError = error;
      const transient = error?.name === "TimeoutError" ||
        error?.name === "AbortError" ||
        error?.code === "ECONNRESET" ||
        error?.code === "ETIMEDOUT" ||
        error?.code === "EAI_AGAIN" ||
        error?.code === "ECONNREFUSED";
      if (!transient || attempt === 2) throw error;
      await sleepImpl((attempt + 1) * 1000);
    }
  }
  if (!response && lastTransientError) throw lastTransientError;
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    let status = "";
    let providerMessage = "";
    try {
      const parsed = JSON.parse(detail);
      status = String(parsed.error?.code || parsed.error?.type || "");
      providerMessage = String(parsed.error?.message || "");
    } catch {
      providerMessage = String(detail || "");
    }
    const retryAfter = response.headers?.get?.("retry-after");
    const diagnostic = [status, providerMessage].filter(Boolean).join(": ").replace(/\s+/g, " ").slice(0, 220);
    const error = new Error(
      "OpenRouter content generation failed with HTTP " + response.status +
      (diagnostic ? " (" + diagnostic + ")" : "") +
      (retryAfter ? " [retry-after " + retryAfter + "s]" : "")
    );
    error.httpStatus = response.status;
    error.retryAfter = retryAfter || null;
    throw error;
  }
  const payload = await response.json();
  const choice = payload.choices?.[0];
  const message = choice?.message;
  const apiError = payload.error || choice?.error;
  if (apiError) {
    const code = String(apiError.code || apiError.metadata?.error_type || "provider_error").slice(0, 80);
    const error = new Error("OpenRouter generation error (" + code + "): " + String(apiError.message || "provider rejected request").slice(0, 240));
    error.httpStatus = Number(apiError.code) || null;
    throw error;
  }
  const content = typeof message?.content === "string"
    ? message.content.trim()
    : Array.isArray(message?.content)
      ? message.content.map(part => typeof part === "string" ? part : part?.text || "").join("").trim()
      : "";
  if (!content) {
    const reason = String(choice?.finish_reason || "unknown").slice(0, 60);
    const modelUsed = String(payload.model || "unknown").slice(0, 100);
    const tokens = Number(payload.usage?.completion_tokens || 0);
    throw new Error("OpenRouter returned no text (finish_reason=" + reason + ", model=" + modelUsed + ", completion_tokens=" + tokens + ").");
  }
  return content;
}

async function generateUniqueFacebookPost({
  dateKey, slotIndex,
  openRouterApiKey = process.env.OPENROUTER_API_KEY,
  openRouterModel = process.env.OPENROUTER_MODEL || "meta/muse-ember-1.1:free",
  fetchImpl = globalThis.fetch,
  sleepImpl = ms => new Promise(resolve => setTimeout(resolve, ms))
}) {
  if (typeof fetchImpl !== "function") throw new Error("Fetch is unavailable in this Node.js runtime.");
  if (!openRouterApiKey) {
    throw new Error("OpenRouter credentials are not configured; set OPENROUTER_API_KEY.");
  }

  const prompt = buildPrompt({ dateKey, slotIndex });
  const messages = [
    {
      role: "system",
      content: "أنت مولّد منشورات تسويقية عربية لمتجر ابن العرب ستور. اعتبر رسائل المساعد السابقة في سجل المحادثة منشورات سابقة، وابتعد عن تكرار أفكارها وصياغاتها. لا تفحص صفحة فيسبوك ولا تطلب سجل منشوراتها. التزم بالحقائق فقط وأعد JSON صالحاً."
    },
    ...generationConversation.map(message => ({ ...message })),
    { role: "user", content: prompt }
  ];

  const raw = await requestOpenRouter({ apiKey: openRouterApiKey, model: openRouterModel, messages, fetchImpl, sleepImpl });
  const provider = "openrouter";

  let parsed;
  try { parsed = JSON.parse(raw || "{}"); }
  catch { throw new Error(provider + " returned invalid JSON for the Facebook post."); }
  const body = String(parsed.post || "").trim();
  if (body.length < 100 || body.length > 3000) {
    throw new Error(provider + " generated a Facebook post outside the allowed length.");
  }

  // Add the successful exchange to the same AI conversation. The next request
  // receives it as context, so the model avoids repetition while composing.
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
  similarityScore,
  findSimilarFacebookPost,
  getTopicForSlot,
  buildPrompt,
  resetGenerationConversation,
  getGenerationConversation
};
