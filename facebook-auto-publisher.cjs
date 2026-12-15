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

function buildPrompt({ dateKey, slotIndex, history }) {
  const recent = (Array.isArray(history) ? history : []).slice(0, 100).map((post, index) => ({
    number: index + 1,
    text: String(typeof post === "string" ? post : post?.message || "").slice(0, 1800)
  })).filter(post => post.text);
  return [
    "أنت كاتب تسويق عربي محترف لصفحة متجر ابن العرب ستور.",
    "اكتب منشوراً عربياً جديداً بالكامل باللهجة العربية البيضاء القريبة من الشامية، جذاباً وطبيعياً وغير متكلف.",
    "موضوع التركيز المقترح لهذا الموعد: " + getTopicForSlot(dateKey, slotIndex) + ".",
    "غيّر الفكرة والافتتاحية وبنية النص وطريقة الدعوة لاتخاذ إجراء، ولا تعِد صياغة أي منشور سابق فقط.",
    "لا تخترع أسعاراً أو خصومات أو عروضاً أو خدمات محددة أو ضمانات أو أوقات تنفيذ. لا تدّعِ توفر خدمة بعينها؛ اطلب من القارئ مراجعة المتاح داخل المتجر.",
    "لا تضع أرقام الهاتف أو رابط المتجر؛ ستتم إضافتها آلياً بعد النص.",
    "اكتب بين 70 و130 كلمة تقريباً، مع فقرات واضحة وإيموجي باعتدال.",
    "أعد JSON فقط بالشكل: {\"post\":\"نص المنشور\"}.",
    "تاريخ وموعد النشر: " + dateKey + "، الموعد رقم " + (Number(slotIndex) + 1) + " من خمسة.",
    "هذه آخر المنشورات المنشورة على الصفحة؛ تجنب تكرار النصوص والأفكار والزوايا نفسها:",
    JSON.stringify(recent)
  ].join("\n\n");
}

async function generateUniqueFacebookPost({
  dateKey, slotIndex, history = [],
  apiKey = process.env.GEMINI_API_KEY,
  model = process.env.GEMINI_MODEL || "gemini-3.8-flash",
  fetchImpl = globalThis.fetch,
  maxAttempts = 3,
  maxTransientRetries = 2,
  retryDelayMs = 1000,
  sleepImpl = ms => new Promise(resolve => setTimeout(resolve, ms))
}) {
  if (!apiKey) throw new Error("GEMINI_API_KEY is not configured; free Gemini content generation remains unavailable.");
  if (typeof fetchImpl !== "function") throw new Error("Fetch is unavailable in this Node.js runtime.");
  const prompt = buildPrompt({ dateKey, slotIndex, history });
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const endpoint = "https://generativelanguage.googleapis.com/v1beta/models/" +
      encodeURIComponent(model) + ":generateContent";
    const requestOptions = {
      method: "POST",
      headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: "أنت مولّد منشورات تسويقية. التزم بالحقائق المقدمة ولا تخترع معلومات." }]
        },
        contents: [{
          role: "user",
          parts: [{ text: prompt + (attempt > 1 ? "\n\nالمحاولة السابقة كانت متشابهة. ابتكر زاوية وفكرة مختلفتين جذرياً." : "") }]
        }],
        generationConfig: {
          temperature: 0.9,
          responseMimeType: "application/json",
          responseSchema: {
            type: "OBJECT",
            properties: { post: { type: "STRING" } },
            required: ["post"]
          }
        }
      })
    };
    let response;
    for (let retry = 0; ; retry++) {
      try {
        response = await fetchImpl(endpoint, { ...requestOptions, signal: AbortSignal.timeout(30000) });
      } catch (error) {
        if (retry >= maxTransientRetries) {
          throw new Error("Gemini network request failed after " + (retry + 1) + " attempts: " + String(error?.name || "NetworkError"));
        }
        await sleepImpl(retryDelayMs * Math.pow(2, retry));
        continue;
      }
      if (response.ok) break;
      const retryable = [408, 429, 500, 502, 503, 504].includes(response.status);
      if (!retryable || retry >= maxTransientRetries) {
        const detail = await response.text().catch(() => "");
        let safeDetail = "";
        try {
          const parsedError = JSON.parse(detail);
          safeDetail = String(parsedError.error?.status || parsedError.error?.message || "");
        } catch {
          safeDetail = "";
        }
        throw new Error("Gemini content generation failed with HTTP " + response.status +
          (safeDetail ? " (" + safeDetail.slice(0, 160) + ")" : ""));
      }
      const retryAfter = Number(response.headers?.get?.("retry-after"));
      const delay = Number.isFinite(retryAfter) && retryAfter > 0
        ? Math.min(retryAfter * 1000, 10000)
        : retryDelayMs * Math.pow(2, retry);
      await sleepImpl(delay);
    }
    const payload = await response.json();
    const raw = payload.candidates?.[0]?.content?.parts?.map(part => part.text || "").join("").trim();
    let parsed;
    try { parsed = JSON.parse(raw || "{}"); } catch { throw new Error("Gemini returned invalid JSON for the Facebook post."); }
    const body = String(parsed.post || "").trim();
    if (body.length < 100 || body.length > 3000) throw new Error("Gemini generated a Facebook post outside the allowed length.");
    const duplicate = findSimilarFacebookPost(body, history, 0.48);
    if (!duplicate.duplicate) return [body, "", CONTACT_FOOTER].join("\n");
  }
  throw new Error("Gemini could not generate a sufficiently distinct Facebook post after " + maxAttempts + " attempts.");
}

module.exports = {
  SCHEDULE_HOURS,
  getIstanbulParts,
  getCurrentScheduleSlot,
  getNextScheduleSlot,
  generateUniqueFacebookPost,
  similarityScore,
  findSimilarFacebookPost,
  getTopicForSlot
};
