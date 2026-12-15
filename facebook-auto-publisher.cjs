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

async function requestOpenRouter({ apiKey, model, messages, fetchImpl }) {
  const response = await fetchImpl("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: "Bearer " + apiKey, "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      messages,
      temperature: 0.9,
      // Free routed models may spend the whole output budget on hidden reasoning.
      // Keep reasoning low/excluded and reserve enough tokens for the actual post.
      reasoning: { effort: "low", exclude: true },
      max_tokens: 1200,
      response_format: { type: "json_object" }
    }),
    signal: AbortSignal.timeout(30000)
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    let status = "";
    try { status = String(JSON.parse(detail).error?.code || JSON.parse(detail).error?.type || ""); } catch {}
    const error = new Error("OpenRouter content generation failed with HTTP " + response.status + (status ? " (" + status.slice(0, 100) + ")" : ""));
    error.httpStatus = response.status;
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

async function requestGeminiFallback({ apiKey, model, messages, fetchImpl }) {
  const systemInstruction = messages.find(message => message.role === "system")?.content || "";
  const contents = messages.filter(message => message.role !== "system").map(message => ({
    role: message.role === "assistant" ? "model" : "user",
    parts: [{ text: message.content }]
  }));
  const endpoint = "https://generativelanguage.googleapis.com/v1beta/models/" +
    encodeURIComponent(model) + ":generateContent";
  const response = await fetchImpl(endpoint, {
    method: "POST",
    headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemInstruction }] },
      contents,
      generationConfig: {
        temperature: 0.9,
        responseMimeType: "application/json",
        responseSchema: {
          type: "OBJECT",
          properties: { post: { type: "STRING" } },
          required: ["post"]
        }
      }
    }),
    signal: AbortSignal.timeout(30000)
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    let status = "";
    try { status = String(JSON.parse(detail).error?.status || ""); } catch {}
    throw new Error("Gemini fallback failed with HTTP " + response.status + (status ? " (" + status.slice(0, 100) + ")" : ""));
  }
  const payload = await response.json();
  const raw = payload.candidates?.[0]?.content?.parts?.map(part => part.text || "").join("").trim();
  if (!raw) throw new Error("Gemini fallback returned an empty completion.");
  return raw;
}

async function generateUniqueFacebookPost({
  dateKey, slotIndex,
  openRouterApiKey = process.env.OPENROUTER_API_KEY,
  openRouterModel = process.env.OPENROUTER_MODEL || "openai/gpt-oss-120b:free",
  geminiApiKey = process.env.GEMINI_API_KEY,
  geminiModel = process.env.GEMINI_MODEL || "gemini-3.8-flash",
  fetchImpl = globalThis.fetch
}) {
  if (typeof fetchImpl !== "function") throw new Error("Fetch is unavailable in this Node.js runtime.");
  if (!openRouterApiKey && !geminiApiKey) {
    throw new Error("AI credentials are not configured; set OPENROUTER_API_KEY (free OpenRouter models) or GEMINI_API_KEY.");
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

  let raw;
  let provider = "";
  let primaryError = null;
  if (openRouterApiKey) {
    try {
      raw = await requestOpenRouter({ apiKey: openRouterApiKey, model: openRouterModel, messages, fetchImpl });
      provider = "openrouter";
    } catch (error) {
      primaryError = error;
      if (!geminiApiKey) throw error;
    }
  }
  if (!raw && geminiApiKey) {
    try {
      raw = await requestGeminiFallback({ apiKey: geminiApiKey, model: geminiModel, messages, fetchImpl });
      provider = "gemini_fallback";
    } catch (fallbackError) {
      if (primaryError) {
        throw new Error("OpenRouter failed (" + primaryError.message + "); Gemini fallback failed (" + fallbackError.message + ").");
      }
      throw fallbackError;
    }
  }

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
