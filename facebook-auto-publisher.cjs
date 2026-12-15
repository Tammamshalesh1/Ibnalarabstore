const SCHEDULE_HOURS = Object.freeze([9, 12, 15, 18, 21]);
const STORE_URL = "https://ibnalarabstore-d92cf.web.app";
const DAILY_ANGLES = [
  "💡 تذكير: اقرأ تفاصيل الخدمة والمتطلبات قبل إرسال الطلب.",
  "📌 خذ لحظة لمراجعة السعر والخيارات الظاهرة داخل المتجر.",
  "✨ سهّل على نفسك الوصول للخدمة المناسبة من خلال رابط المتجر.",
  "🧾 احتفظ بتفاصيل طلبك وتابع حالته من حسابك.",
  "🔎 تفقّد توفر الخدمة قبل تأكيد عملية الشراء.",
  "📱 تصفّح المتجر من هاتفك واختر القسم الذي تحتاجه.",
  "🤝 إذا احتجت توضيحاً، تواصل معنا عبر واتساب.",
  "🎯 اختيار الخدمة الصحيحة يبدأ بقراءة وصفها بعناية.",
  "🌐 رابط المتجر متاح لك في أي وقت لتصفح الخدمات.",
  "💬 يسعدنا استقبال استفساراتك عن الخدمات المعروضة.",
  "🛍️ قارن الخيارات المتاحة داخل القسم قبل الاختيار.",
  "🔐 لا تشارك بيانات حسابك مع أي شخص عند طلب الخدمة.",
  "📋 جهّز المعلومات المطلوبة للخدمة قبل إرسال الطلب.",
  "⭐ شارك تجربتك معنا حتى نواصل تحسين الخدمة.",
  "📲 أرسل رابط المتجر لمن يبحث عن خدمات رقمية.",
  "⏳ راجع الوقت التقديري الموضح للخدمة قبل الطلب.",
  "❤️ شكراً لثقتكم ومتابعتكم لابن العرب ستور."
];

const CONTACT_FOOTER = [
  "📞 للتواصل عبر واتساب حصراً:",
  "🇹🇷 داخل تركيا: 0536 630 38 97 | 0554 588 99 06",
  "🌍 خارج تركيا: +90 536 630 38 97 | +90 554 588 99 06",
  "🌐 " + STORE_URL,
  "❤️ ابن العرب ستور… خدماتك الرقمية أقرب وأسهل."
].join("\n");

const TOPICS = [
  {
    titles: ["خدماتك الرقمية صارت أقرب", "كل احتياجاتك الرقمية بمكان واحد", "خلّي خدماتك الرقمية أسهل", "ابن العرب ستور بانتظارك"],
    bodies: [
      "إذا كنت تبحث عن طريقة مرتبة للوصول إلى خدمات رقمية وشحن تطبيقات وألعاب، تعرّف على ابن العرب ستور.",
      "بدل ما تتشتت بين أكثر من مكان، اكتشف الخدمات المتاحة في متجر واحد وتابع طلباتك من حسابك.",
      "من شحن التطبيقات إلى خدمات الألعاب والباقات، بتقدر تتصفح الخيارات المتاحة وتختار الخدمة المناسبة.",
      "خطوة بسيطة بتوصلك لمجموعة من الخدمات الرقمية. افتح المتجر وتعرّف على الأقسام والخدمات المتوفرة."
    ],
    ctas: ["سجّل اليوم وتصفّح الخدمات المتاحة.", "افتح المتجر وشوف الخيارات بنفسك.", "ابدأ من الرابط وتعرّف على خدماتنا."]
  },
  {
    titles: ["شو ممكن تلاقي بابن العرب ستور؟", "تطبيقاتك وخدماتك الرقمية", "خدمات رقمية بواجهة واحدة", "اكتشف أقسام المتجر"],
    bodies: [
      "المتجر يضم خيارات لخدمات التطبيقات الرقمية، ويمكنك مراجعة تفاصيل كل خدمة قبل إرسال طلبك.",
      "تصفّح أقسام الخدمات الرقمية واختر ما يناسب احتياجك، مع إمكانية متابعة طلباتك من حسابك.",
      "إذا كانت خدمتك المطلوبة متاحة، ستجد تفاصيلها داخل المتجر قبل إتمام الطلب.",
      "خصصنا المتجر ليسهّل عليك الوصول إلى خدمات متنوعة من مكان واحد، مع عرض تفاصيل الخدمة وخياراتها."
    ],
    ctas: ["ادخل وتعرّف على الأقسام المتاحة.", "احفظ رابط المتجر لوقت حاجتك.", "شارك الرابط مع شخص قد يستفيد من خدماتنا."]
  },
  {
    titles: ["للألعاب والباقات الرقمية", "جاهز لخدمتك الرقمية القادمة؟", "خيارات شحن الألعاب", "خدمات الألعاب في ابن العرب ستور"],
    bodies: [
      "تبحث عن خدمة مرتبطة بلعبتك؟ تصفّح قسم الألعاب والباقات وتأكد من تفاصيل الخدمة وتوفرها قبل الطلب.",
      "خيارات الألعاب والباقات الرقمية موجودة ضمن خدمات المتجر بحسب التوفر. راجع تفاصيل كل خيار بسهولة.",
      "قبل إرسال طلب شحن لعبة، تأكد من اختيار الخدمة الصحيحة وإدخال بيانات الحساب المطلوبة كما تظهر لك.",
      "خلّي طلبات الألعاب منظمة: اختَر الخدمة، راجع المتطلبات، ثم تابع حالة الطلب من حسابك."
    ],
    ctas: ["تصفّح الخدمات المتاحة الآن.", "افتح المتجر وتأكد من الخيارات الحالية.", "استخدم الرابط للوصول إلى قسم الخدمات."]
  },
  {
    titles: ["تابع طلباتك بكل سهولة", "حسابك ومحفظتك في المتجر", "خلّي طلباتك منظمة", "تجربة استخدام أوضح"],
    bodies: [
      "من حسابك في المتجر يمكنك متابعة طلباتك والاطلاع على تفاصيلها، لتبقى معلوماتك مرتبة في مكان واحد.",
      "راجع رصيد محفظتك وطلباتك من حسابك، وتأكد دائماً من توفر الرصيد المطلوب قبل تأكيد أي طلب.",
      "قبل تنفيذ أي عملية، اقرأ تفاصيل الخدمة والسعر والمتطلبات الظاهرة أمامك حتى ترسل طلبك بالمعلومات الصحيحة.",
      "نحرص أن تكون خطوات التصفح والطلب واضحة: اختر الخدمة، راجع التفاصيل، ثم تابع الطلب من حسابك."
    ],
    ctas: ["سجّل دخولك واطّلع على حسابك.", "جرّب تصفّح المتجر وتعرّف على طريقة الطلب.", "ابدأ بزيارة المتجر من الرابط."]
  },
  {
    titles: ["أهلاً فيك بابن العرب ستور", "خلي الرابط عندك", "متجرك للخدمات الرقمية", "نحن أقرب لخدمتك"],
    bodies: [
      "سواء كنت تزورنا لأول مرة أو تعرف المتجر من قبل، يسعدنا وجودك. تصفّح الخدمات المتاحة واختر ما يناسبك.",
      "احتفظ برابط ابن العرب ستور حتى تصل بسهولة إلى الخدمات الرقمية عندما تحتاج إليها.",
      "هدفنا أن نوفر لك تجربة واضحة للوصول إلى الخدمات الرقمية ومراجعة تفاصيل الطلب من حسابك.",
      "إذا عندك استفسار عن خدمة معروضة في المتجر، تواصل معنا عبر واتساب وسنساعدك بالمعلومات المتاحة."
    ],
    ctas: ["زورنا اليوم وشاركنا رأيك.", "أرسل الرابط لمن يبحث عن خدمات رقمية.", "تواصل معنا عبر واتساب عند الحاجة."]
  }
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
  const minute = Number(parts.minute);
  const slotIndex = SCHEDULE_HOURS.indexOf(hour);
  if (minute !== 0 || slotIndex < 0) return null;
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

function dayNumber(dateKey) {
  const [year, month, day] = String(dateKey).split("-").map(Number);
  if (!year || !month || !day) throw new Error("Invalid Istanbul schedule date.");
  return Math.floor(Date.UTC(year, month - 1, day) / 86400000);
}

function buildDailyFacebookPost(dateKey, slotIndex) {
  const slot = Number(slotIndex);
  if (!Number.isInteger(slot) || slot < 0 || slot >= SCHEDULE_HOURS.length) throw new Error("Invalid Facebook post slot.");
  const day = dayNumber(dateKey);
  const topic = TOPICS[(day + slot) % TOPICS.length];
  const title = topic.titles[(day + slot * 3) % topic.titles.length];
  const body = topic.bodies[(day * 3 + slot * 2) % topic.bodies.length];
  const cta = topic.ctas[(day + slot * 2) % topic.ctas.length];
  const greetings = ["✨", "📣", "🌟", "💡", "🚀"];
  return [
    greetings[(day + slot) % greetings.length] + " " + title,
    "",
    body,
    "",
    cta,
    "",
    CONTACT_FOOTER
  ].join("\n");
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

function findSimilarFacebookPost(message, history, threshold = 0.68) {
  let best = { duplicate: false, score: 0, post: null };
  for (const post of Array.isArray(history) ? history : []) {
    const priorMessage = typeof post === "string" ? post : post?.message;
    if (!priorMessage) continue;
    const score = similarityScore(message, priorMessage);
    if (score > best.score) best = { duplicate: score >= threshold, score, post };
  }
  return best;
}

module.exports = {
  SCHEDULE_HOURS,
  getIstanbulParts,
  getCurrentScheduleSlot,
  getNextScheduleSlot,
  buildDailyFacebookPost,
  similarityScore,
  findSimilarFacebookPost
};
