const SCHEDULE_INTERVAL_MINUTES = 159;
// Fixed Istanbul-time anchor: 2026-12-15 00:00 (UTC+03:00).
// Every later slot is calculated from this instant, never reset at midnight.
const SCHEDULE_ANCHOR_MS = Date.UTC(2026, 11, 14, 21, 0, 0);
const SCHEDULE_INTERVAL_MS = SCHEDULE_INTERVAL_MINUTES * 60 * 1000;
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
  "قراءة تفاصيل الخدمة والسعر والمتطلبات قبل الطلب",
  "متابعة الطلبات وتنظيم تجربة العميل",
  "خدمات تطبيقات الدردشة والخيارات الرقمية المتاحة دون ادعاء توفر خدمة بعينها",
  "شحن رصيد MTN وSYRIATELL وفق الخدمات الظاهرة فعلياً في المتجر دون وعود",
  "المحفظة داخل المتجر وضرورة التأكد من الرصيد قبل الشراء",
  "حماية الحساب وخصوصية بيانات العميل أثناء استخدام الخدمات الرقمية",
  "الإجابة عن سؤال شائع حول الطلب أو التواصل مع المتجر",
  "مساعدة العميل على اختيار الخدمة المناسبة لاحتياجه قبل الشراء",
  "خطوات مراجعة بيانات الطلب قبل تأكيده",
  "دعوة تفاعلية مرتبطة باحتياجات العملاء من خدمات المتجر"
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

function formatScheduleSlot(at, slotIndex) {
  const parts = getIstanbulParts(at);
  const dateKey = parts.year + "-" + parts.month + "-" + parts.day;
  const hour = Number(parts.hour);
  const minute = Number(parts.minute);
  return {
    dateKey, hour, minute, slotIndex,
    key: "facebook-slot-" + slotIndex,
    at
  };
}

function getCurrentScheduleSlot(date = new Date()) {
  const minuteTimestamp = Math.floor(date.getTime() / 60000) * 60000;
  const offset = minuteTimestamp - SCHEDULE_ANCHOR_MS;
  if (offset < 0 || offset % SCHEDULE_INTERVAL_MS !== 0) return null;
  return formatScheduleSlot(new Date(minuteTimestamp), offset / SCHEDULE_INTERVAL_MS);
}

function getNextScheduleSlot(date = new Date()) {
  const start = Math.ceil(date.getTime() / 60000) * 60000;
  const offset = start - SCHEDULE_ANCHOR_MS;
  const slotIndex = Math.max(0, Math.ceil(offset / SCHEDULE_INTERVAL_MS));
  const at = new Date(SCHEDULE_ANCHOR_MS + slotIndex * SCHEDULE_INTERVAL_MS);
  return formatScheduleSlot(at, slotIndex);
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
    "اكتب منشور فيسبوك واحداً وفق التعليمات والسياق التالي. لا تنفذ أي إجراءات خارجية ولا تنشر شيئاً. أعد نتيجة post فقط.",
    "تعليمات ثابتة:",
    "أنت كاتب منشورات تسويقية عربية لمتجر ابن العرب ستور. (لشحن تطبيقات الدردشة ورصيد MTN و SYRIATELL). التزم بالحقائق فقط.",
    "---",
    "طلب وتعليمات:",
    "أنت كاتب تسويق عربي محترف لصفحة متجر ابن العرب ستور، لشحن تطبيقات الدردشة ورصيد MTN و SYRIATELL.",
    "اكتب منشوراً عربياً باللهجة العربية البيضاء القريبة من الشامية، جذاباً وطبيعياً وغير متكلف، ويكون جاهزاً للنشر.",
    "الهوية والموضوع إلزاميان: كل منشور يجب أن يخدم ابن العرب ستور مباشرة، أو يعرّف بالمتجر وتجربة استخدامه، أو يشرح خدمة رقمية ذات صلة، أو يقدم فائدة عملية للعميل قبل الطلب أو أثناء استخدام الخدمة. اذكر ابن العرب ستور أو اربط الفكرة به بوضوح داخل متن المنشور.",
    "حافظ على الأساسيات الأصلية: ركّز على شحن تطبيقات الدردشة ورصيد MTN وSYRIATELL، وعلى الخدمات والأقسام الرقمية الموجودة فعلياً في المتجر. لا تدّعِ أن خدمة أو باقة محددة متاحة ما لم تكن معلومة مؤكدة؛ وجّه القارئ لمراجعة الخيارات الظاهرة داخل المتجر.",
    "ممنوع الخروج إلى الأخبار والسياسة والرياضة والترندات والمواضيع العامة أو أي موضوع لا يرتبط مباشرة بالمتجر وخدماته.",
    "منع التكرار إلزامي: اعتبر رسائل المساعد السابقة في هذه المحادثة منشورات سبق توليدها. لا تكرر فكرتها أو زاويتها أو افتتاحيتها أو ترتيب جملها أو خاتمتها، ولا تكتفِ بتبديل الكلمات. إذا تشابهت الفكرة المقترحة مع منشور سابق، اختر فكرة مختلفة فعلاً.",
    "نوّع بين التعريف بخدمة، وشرح خطوة، ونصيحة عملية، وإجابة سؤال شائع، وتوضيح طريقة الطلب، والتنبيه إلى مراجعة التفاصيل، والتوعية بأمان الحساب، ومنشور تفاعلي مرتبط باحتياج العميل. لا تجعل كل المنشورات إعلانات مباشرة، ولا تكرر النوع نفسه أو الموضوع نفسه في منشورات متقاربة.",
    "غيّر أسلوب البداية وبنية المنشور وزاوية المعالجة في كل مرة. اجعل لكل منشور فكرة واحدة واضحة وفائدة ملموسة، وتجنب الحشو والمبالغة والعبارات التسويقية الجاهزة.",
    "موضوع التركيز المقترح لهذا الموعد: " + getTopicForSlot(dateKey, slotIndex) + ". استخدمه كاقتراح فقط؛ إذا كان قريباً من فكرة منشور سابق في المحادثة فتجاوزه واختر موضوعاً آخر مرتبطاً بالمتجر.",
    "لا تخترع أسعاراً أو خصومات أو عروضاً أو ضمانات أو أوقات تنفيذ أو تجارب عملاء. لا تعد بسرعة التسليم أو توفر خدمة دون دليل مؤكد.",
    "وجّه المحتوى عند الحاجة إلى جمهور سوريا أو تركيا بحسب الخدمة والموضوع، ولا تخلط العملات أو تفاصيل البلدين ولا تفترض أن كل خدمة متاحة في البلدين.",
    "اختم بدعوة مناسبة ومتنوعة لزيارة المتجر أو مراجعة الخدمات أو الاستفسار، دون تكرار العبارة نفسها في كل منشور.",
    "لا تضع أرقام الهاتف أو رابط المتجر؛ ستتم إضافتها آلياً بعد النص.",
    "اكتب بين 50 و100 كلمة فقط، بفقرات واضحة وإيموجي باعتدال، وبلا هاشتاغات زائدة.",
    'أعد JSON فقط بالشكل: {"post":"نص المنشور"}، دون أي شرح أو نص خارج JSON.',
    "تاريخ وموعد النشر: " + dateKey + "، هذا هو الموعد المتسلسل رقم " + (Number(slotIndex) + 1) + " ضمن جدول ثابت كل ساعتين و39 دقيقة. لا تغيّر الموعد أو الفاصل الزمني."
  ].join("\n\n");
}

function getManusErrorCode(payload) {
  const value = payload?.error?.code || payload?.error?.error_type || "";
  const code = String(value).trim().replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 80);
  return code || null;
}

function getManusErrorMessage(payload) {
  const value = payload?.error?.message;
  if (typeof value !== "string" || !value.trim()) return null;
  return value.trim()
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/(?:sk-|Bearer\s+)[A-Za-z0-9._-]+/gi, "[redacted]")
    .slice(0, 180);
}

const MANUS_SAFE_INPUT_TOKEN_BUDGET = 3800;
const MAX_PRIOR_POSTS_IN_CONTEXT = 8;

function estimateManusTokens(text) {
  // Deliberately conservative for mixed Arabic/Latin text; Manus documents
  // an approximate 5,000-token request limit.
  return Math.ceil(String(text || "").length / 1.5);
}

function renderManusTranscript(messages) {
  return messages.map(message => {
    const role = message.role === "assistant" ? "منشور سابق ولّده النظام" :
      message.role === "system" ? "تعليمات ثابتة" : "طلب وتعليمات";
    return role + ":" + String.fromCharCode(10) + String(message.content || "");
  }).join(String.fromCharCode(10, 10) + "---" + String.fromCharCode(10, 10));
}

function buildBoundedGenerationMessages(prompt, history = generationConversation) {
  const systemMessage = {
    role: "system",
    content: "أنت كاتب منشورات تسويقية عربية لمتجر ابن العرب ستور. اعتبر المنشورات السابقة أدناه أفكاراً وصياغات سبق استخدامها؛ تجنب تكرارها أو إعادة صياغتها. لا تفحص صفحة فيسبوك ولا تطلب سجل منشوراتها. التزم بالحقائق فقط."
  };
  const userMessage = { role: "user", content: prompt };
  const priorPosts = history
    .filter(message => message?.role === "assistant" && typeof message.content === "string" && message.content.trim())
    .slice(-MAX_PRIOR_POSTS_IN_CONTEXT);
  const selected = [];
  const fitsBudget = messages => {
    const text = "اكتب منشور فيسبوك واحداً وفق التعليمات والسياق التالي. لا تنفذ أي إجراءات خارجية ولا تنشر شيئاً. أعد نتيجة post فقط." +
      String.fromCharCode(10, 10) + renderManusTranscript(messages);
    return estimateManusTokens(text) <= MANUS_SAFE_INPUT_TOKEN_BUDGET;
  };

  if (!fitsBudget([systemMessage, userMessage])) {
    throw createManusDiagnosticError("Manus prompt exceeds the safe request-size budget.", {
      taskStatus: "not_started",
      extractionReason: "prompt_exceeds_safe_budget"
    });
  }

  // Keep the newest complete prior posts that fit; discard old user prompts.
  for (const post of priorPosts.slice().reverse()) {
    const candidate = [{ role: "assistant", content: post.content }, ...selected];
    if (fitsBudget([systemMessage, ...candidate, userMessage])) selected.unshift({ role: "assistant", content: post.content });
    else break;
  }
  return [systemMessage, ...selected, userMessage];
}

function createManusDiagnosticError(message, diagnostics) {
  const error = new Error(message);
  error.diagnostics = {
    httpStatus: null,
    manusErrorCode: null,
    taskStatus: null,
    hasStructuredOutput: false,
    extractionReason: null,
    ...diagnostics
  };
  return error;
}

async function readJsonResponse(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

async function requestManusTask({
  apiKey, messages, fetchImpl,
  sleepImpl = ms => new Promise(resolve => setTimeout(resolve, ms)),
  pollIntervalMs = 2000,
  maxWaitMs = 150000
}) {
  const endpoint = "https://api.manus.ai";
  let lastHttpStatus = null;
  let lastManusErrorCode = null;
  let lastManusErrorMessage = null;
  let lastStatus = "running";
  let hasStructuredOutput = false;
  let lastExtractionReason = null;
  const diagnostics = () => ({
    httpStatus: lastHttpStatus,
    manusErrorCode: lastManusErrorCode,
    manusErrorMessage: lastManusErrorMessage,
    taskStatus: lastStatus,
    hasStructuredOutput,
    extractionReason: lastExtractionReason
  });
  const transcript = renderManusTranscript(messages);
  const requestText = "اكتب منشور فيسبوك واحداً وفق التعليمات والسياق التالي. لا تنفذ أي إجراءات خارجية ولا تنشر شيئاً. أعد نتيجة post فقط." +
    String.fromCharCode(10, 10) + transcript;
  const estimatedInputTokens = estimateManusTokens(requestText);
  if (estimatedInputTokens > MANUS_SAFE_INPUT_TOKEN_BUDGET) {
    lastStatus = "not_started";
    lastExtractionReason = "request_exceeds_safe_budget";
    throw createManusDiagnosticError("Manus request exceeded the safe input budget before submission.", {
      ...diagnostics(),
      estimatedInputTokens
    });
  }

    // Do not retry task.create: if the response is lost after Manus accepted it,
  // retrying could create and charge for a duplicate task.
  let createResponse;
  try {
    createResponse = await fetchImpl(endpoint + "/v2/task.create", {
      method: "POST",
      headers: {
        "x-manus-api-key": apiKey,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        title: "IbnAlArabStore Facebook post",
        share_visibility: "private",
        agent_profile: "2.0-lite",
        message: {
          content: [
            {
              type: "text",
              text: requestText,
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
  } catch {
    lastExtractionReason = "task_create_transport_error";
    throw createManusDiagnosticError("Manus task creation request failed before a response was received.", diagnostics());
  }

  lastHttpStatus = createResponse.status;
  const createPayload = await readJsonResponse(createResponse) || {};
  lastManusErrorCode = getManusErrorCode(createPayload);
  lastManusErrorMessage = getManusErrorMessage(createPayload);
  if (!createResponse.ok || createPayload.ok === false) {
    lastStatus = "create_failed";
    lastExtractionReason = "task_create_rejected";
    throw createManusDiagnosticError("Manus task creation failed.", diagnostics());
  }
  const taskId = createPayload.task_id;
  if (!taskId) {
    lastStatus = "create_failed";
    lastExtractionReason = "task_id_missing";
    throw createManusDiagnosticError("Manus API did not return a task_id.", diagnostics());
  }

  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    let response;
    try {
      const url = endpoint + "/v2/task.listMessages?task_id=" + encodeURIComponent(taskId) + "&order=asc&limit=200";
      response = await fetchImpl(url, {
        method: "GET",
        headers: { "x-manus-api-key": apiKey },
        signal: AbortSignal.timeout(15000)
      });
    } catch (error) {
      const transient = error?.name === "TimeoutError" || error?.name === "AbortError" ||
        ["ECONNRESET", "ETIMEDOUT", "EAI_AGAIN", "ECONNREFUSED"].includes(error?.code);
      if (!transient) {
        lastHttpStatus = null;
        lastExtractionReason = "task_poll_transport_error";
        throw createManusDiagnosticError("Manus task polling request failed.", diagnostics());
      }
      lastHttpStatus = null;
      await sleepImpl(Math.min(pollIntervalMs, 3000));
      continue;
    }

    lastHttpStatus = response.status;
    const payload = await readJsonResponse(response);
    lastManusErrorCode = getManusErrorCode(payload);
    if (!response.ok) {
      if (response.status === 429 || response.status >= 500) {
        await sleepImpl(Math.min(pollIntervalMs, 5000));
        continue;
      }
      lastExtractionReason = "task_poll_http_error";
      throw createManusDiagnosticError("Manus task polling failed.", diagnostics());
    }

    if (!payload) {
      lastExtractionReason = "task_poll_invalid_json";
      throw createManusDiagnosticError("Manus task polling returned an unreadable response.", diagnostics());
    }
    if (payload.ok === false) {
      lastExtractionReason = "task_poll_api_error";
      throw createManusDiagnosticError("Manus task polling failed.", diagnostics());
    }
    const events = Array.isArray(payload.messages) ? payload.messages : [];
    let structuredOutput = null;
    for (const event of events) {
      if (event.type === "error_message") {
        lastManusErrorCode = getManusErrorCode({ error: { error_type: event.error_message?.error_type } });
      }
      if (event.type === "status_update") lastStatus = String(event.status_update?.agent_status || lastStatus);
      if (event.type === "structured_output_result") {
        hasStructuredOutput = true;
        structuredOutput = event.structured_output_result || null;
      }
    }
    if (lastStatus === "error") {
      lastExtractionReason = "manus_task_error";
      throw createManusDiagnosticError("Manus task failed.", diagnostics());
    }
    if (lastStatus === "waiting") {
      lastExtractionReason = "task_waiting_for_input";
      throw createManusDiagnosticError("Manus task is waiting for user input; refusing to publish an incomplete result.", diagnostics());
    }
    if (lastStatus === "stopped") {
      let detailResponse;
      try {
        const detailUrl = endpoint + "/v2/task.detail?task_id=" + encodeURIComponent(taskId);
        detailResponse = await fetchImpl(detailUrl, {
          method: "GET",
          headers: { "x-manus-api-key": apiKey },
          signal: AbortSignal.timeout(15000)
        });
      } catch (error) {
        const transient = error?.name === "TimeoutError" || error?.name === "AbortError" ||
          ["ECONNRESET", "ETIMEDOUT", "EAI_AGAIN", "ECONNREFUSED"].includes(error?.code);
        if (!transient) {
          lastHttpStatus = null;
          lastExtractionReason = "task_detail_transport_error";
          throw createManusDiagnosticError("Manus task detail request failed.", diagnostics());
        }
        lastHttpStatus = null;
        lastExtractionReason = "task_detail_temporarily_unavailable";
        await sleepImpl(Math.min(pollIntervalMs, 3000));
        continue;
      }

      lastHttpStatus = detailResponse.status;
      const detailPayload = await readJsonResponse(detailResponse);
      lastManusErrorCode = getManusErrorCode(detailPayload);
      if (!detailResponse.ok || !detailPayload || detailPayload.ok === false) {
        if (detailResponse.status === 429 || detailResponse.status >= 500) {
          lastExtractionReason = "task_detail_temporarily_unavailable";
          await sleepImpl(Math.min(pollIntervalMs, 5000));
          continue;
        }
        lastExtractionReason = "task_detail_http_error";
        throw createManusDiagnosticError("Manus task detail request failed.", diagnostics());
      }

      const task = detailPayload.task || {};
      if (task.status) lastStatus = String(task.status);
      if (lastStatus === "error") {
        lastExtractionReason = "manus_task_error";
        throw createManusDiagnosticError("Manus task failed.", diagnostics());
      }
      if (lastStatus === "waiting") {
        lastExtractionReason = "task_waiting_for_input";
        throw createManusDiagnosticError("Manus task is waiting for user input; refusing to publish an incomplete result.", diagnostics());
      }
      if (task.status !== "stopped") {
        lastExtractionReason = task.status ? "task_not_stopped" : "task_status_unknown";
        await sleepImpl(Math.min(pollIntervalMs, 1000));
        continue;
      }
      if (task.has_running_background_jobs !== false) {
        lastExtractionReason = task.has_running_background_jobs === true
          ? "background_jobs_running"
          : "background_job_status_unknown";
        await sleepImpl(Math.min(pollIntervalMs, 1000));
        continue;
      }

      if (!structuredOutput) {
        lastExtractionReason = "structured_output_missing_after_stop";
        await sleepImpl(Math.min(pollIntervalMs, 1000));
        continue;
      }
      if (structuredOutput.success !== true) {
        lastExtractionReason = "structured_output_unsuccessful";
        throw createManusDiagnosticError("Manus structured output extraction failed.", diagnostics());
      }
      const post = structuredOutput.value?.post;
      if (typeof post !== "string" || !post.trim()) {
        lastExtractionReason = "structured_output_post_empty_or_invalid";
        throw createManusDiagnosticError("Manus structured output did not contain a non-empty post.", diagnostics());
      }
      lastExtractionReason = null;
      return { post: post.trim() };
    }
    await sleepImpl(pollIntervalMs);
  }

  if (lastStatus === "stopped" && !hasStructuredOutput && !lastExtractionReason) {
    lastExtractionReason = "structured_output_missing_after_stop";
  }
  if (lastStatus === "stopped" && !hasStructuredOutput && lastExtractionReason === "background_jobs_running") {
    lastExtractionReason = "background_jobs_still_running_at_deadline";
  }
  throw createManusDiagnosticError("Manus task did not produce a complete result within the allowed time; it was not submitted again.", {
    ...diagnostics(),
    extractionReason: lastExtractionReason || "task_deadline_exceeded"
  });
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
  const messages = buildBoundedGenerationMessages(prompt);

  const parsed = await requestManusTask({
    apiKey: manusApiKey, messages, fetchImpl, sleepImpl, pollIntervalMs, maxWaitMs
  });
  const body = String(parsed?.post || "").trim();
  if (body.length < 100 || body.length > 3000) {
    throw createManusDiagnosticError("Manus generated a Facebook post outside the allowed length.", {
      taskStatus: "stopped",
      hasStructuredOutput: true,
      extractionReason: "post_length_out_of_range"
    });
  }

  generationConversation.push(
    { role: "user", content: prompt },
    { role: "assistant", content: body }
  );
  while (generationConversation.length > MAX_CONVERSATION_MESSAGES) generationConversation.shift();

  return [body, "", CONTACT_FOOTER].join("\n");
}

module.exports = {

  SCHEDULE_INTERVAL_MINUTES,
  getIstanbulParts,
  getCurrentScheduleSlot,
  getNextScheduleSlot,
  generateUniqueFacebookPost,
  requestManusTask,
  similarityScore,
  findSimilarFacebookPost,
  getTopicForSlot,
  buildPrompt,
  estimateManusTokens,
  buildBoundedGenerationMessages,
  resetGenerationConversation,
  getGenerationConversation
};
