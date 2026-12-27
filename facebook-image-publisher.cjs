const fs = require("node:fs");
const path = require("node:path");

const IMAGE_SCHEDULE_HOUR = 15;
const MANUS_CREATE_TIMEOUT_MS = 10 * 60 * 1000;
const IMAGE_SCHEDULE_TIME_ZONE = "Europe/Istanbul";
const LOCAL_LOGO_PATH = path.join(__dirname, "platform", "public", "ibn-alarab-shipping-logo.webp");
const CATEGORIES = [
  { name: "رصيد MTN", visual: "mobile top-up, SIM card and telecom balance", colors: "green and deep charcoal" },
  { name: "رصيد Syriatel", visual: "mobile top-up, telecom balance and smartphone", colors: "red and dark graphite" },
  { name: "تطبيقات دردشه", visual: "chat bubbles and messaging on a smartphone", colors: "vibrant blue, violet and dark navy" },
  { name: "yaahlan chat يا اهلان شات", visual: "friendly chat and messaging app visual, abstract phone interface", colors: "warm cyan and purple" },
  { name: "8Ball Pool Coins", visual: "billiards table, eight ball and pool cues", colors: "emerald green and black" },
  { name: "FREE FIRE", visual: "mobile battle royale gaming atmosphere, generic action-game visual without copyrighted characters", colors: "orange, red and charcoal" },
  { name: "Jawaker", visual: "Arabic card and board game atmosphere, playing cards and game table", colors: "burgundy, cream and gold" },
  { name: "PUBG GLOBAL", visual: "mobile battle royale gaming landscape, generic tactical game atmosphere without copyrighted characters", colors: "sand, olive and dark graphite" }
];
const CATEGORY_NAME_ALIASES = {
  2: ["تطبيقات دردشة"],
  3: ["يا أهلان شات"],
  4: ["8Ball Pool"],
  5: ["Free Fire"],
  7: ["PUBG Global"]
};
function getCategory(index) {
  return CATEGORIES[((Number(index) % CATEGORIES.length) + CATEGORIES.length) % CATEGORIES.length];
}

function buildImagePrompt(category) {
  return [
    "Create exactly ONE polished, high-resolution Facebook feed promotional image for the digital services store ابن العرب ستور.",
    "STRICT ONE-SHOT GENERATION: use exactly one image-generation operation for this task. Do not create drafts, previews, alternate concepts, variants, collages, or multiple candidates. Do not retry, regenerate, revise, or ask for another generation. Plan the complete composition before generating, then produce the single final image in that one attempt. If a requirement cannot be met, stop and report failure instead of spending credits on another attempt.",
    "You must actually generate and attach exactly one final image file, not merely describe a prompt or return a URL. No other image attachments are allowed.",
    "Category: " + category.name + ". Visual subject: " + category.visual + ". Palette: " + category.colors + ".",
    "Use a distinctive premium commercial-art direction appropriate to this category. The eight categories must not all look identical; this category's palette and visual motifs should be clear.",
    "Composition: portrait 4:5 (1080x1350 target), suitable for a Facebook feed, crisp focal subject, professional lighting, clean visual hierarchy, ample negative space reserved at the upper-right for the original logo overlay. Keep the main subject fully inside frame with safe margins.",
    "Quality checklist to satisfy BEFORE the one generation: category must be immediately recognizable; palette must match the selected category; premium commercial finish; no clipping, malformed objects, confusing visual elements, or unintended text; strong contrast and legibility at phone-screen size.",
    "Branding: do NOT draw, invent, approximate, typeset, or include any logo or brand mark. The store's exact original logo will be composited afterward from its original asset.",
    "Do not include any words, letters, numbers, prices, discounts, phone numbers, URLs, watermarks, UI screenshots, fake product claims, or fake offers.",
    "Do not imitate copyrighted game characters, official game key art, or third-party logos. Use original generic visual elements that communicate the category.",
    "Return one finished image attachment only."
  ].join("\n\n");
}

async function readJson(response) {
  try { return await response.json(); } catch { return null; }
}

async function createManusImage({ apiKey, category, fetchImpl = globalThis.fetch, sleepImpl = ms => new Promise(resolve => setTimeout(resolve, ms)), pollIntervalMs = 5000, maxWaitMs = 10 * 60 * 1000, nowImpl = Date.now }) {
  if (!apiKey) throw new Error("MANUS_API_KEY is not configured.");
  if (typeof fetchImpl !== "function") throw new Error("Fetch is unavailable.");
  const headers = { "x-manus-api-key": apiKey, "Content-Type": "application/json" };
  const deadline = nowImpl() + maxWaitMs;
  let response;
  try {
    response = await fetchImpl("https://api.manus.ai/v2/task.create", {
      method: "POST",
      headers,
      body: JSON.stringify({
        title: "IbnAlArabStore category image - " + category.name,
        share_visibility: "private",
        agent_profile: "2.0-lite",
        message: { content: [{ type: "text", text: buildImagePrompt(category), visibility: "visible" }] }
      }),
      signal: AbortSignal.timeout(Math.max(1, Math.min(MANUS_CREATE_TIMEOUT_MS, deadline - nowImpl())))
    });
  } catch {
    throw new Error("Manus image task creation request failed before a response was received.");
  }
  const created = await readJson(response) || {};
  if (!response.ok || created.ok === false || !created.task_id) {
    const error = new Error("Manus rejected the image-generation task.");
    error.code = String(created.error?.code || "MANUS_IMAGE_CREATE_FAILED");
    throw error;
  }

  // Create exactly one billable task. Reconcile every apparent terminal/waiting
  // message with task.detail before deciding that work has ended.
  const taskId = String(created.task_id);
  let lastConfirmedWaiting = false;
  while (nowImpl() < deadline) {
    const remaining = Math.max(1, deadline - nowImpl());
    const listUrl = "https://api.manus.ai/v2/task.listMessages?task_id=" + encodeURIComponent(taskId) + "&order=desc&limit=200";
    let listResponse;
    try {
      listResponse = await fetchImpl(listUrl, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(Math.max(1, Math.min(15000, remaining)))
      });
    } catch {
      await sleepImpl(Math.min(pollIntervalMs, 3000, Math.max(0, deadline - nowImpl())));
      continue;
    }
    const payload = await readJson(listResponse);
    if (!listResponse.ok || !payload || payload.ok === false) {
      if (listResponse.status === 429 || listResponse.status >= 500) {
        await sleepImpl(Math.min(pollIntervalMs, 5000, Math.max(0, deadline - nowImpl())));
        continue;
      }
      throw new Error("Could not read Manus image task progress.");
    }

    const events = Array.isArray(payload.messages) ? payload.messages : [];
    const statusUpdates = events
      .filter(event => event.type === "status_update" && event.status_update?.agent_status)
      .map(event => String(event.status_update.agent_status));
    const observedTerminalStatus = statusUpdates.find(status => ["error", "waiting", "stopped"].includes(status));

    if (!observedTerminalStatus) {
      await sleepImpl(Math.min(pollIntervalMs, Math.max(0, deadline - nowImpl())));
      continue;
    }

    let detailResponse;
    try {
      detailResponse = await fetchImpl("https://api.manus.ai/v2/task.detail?task_id=" + encodeURIComponent(taskId), {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(Math.max(1, Math.min(15000, deadline - nowImpl())))
      });
    } catch {
      await sleepImpl(Math.min(pollIntervalMs, 3000, Math.max(0, deadline - nowImpl())));
      continue;
    }
    const detail = await readJson(detailResponse);
    if (!detailResponse.ok || !detail?.task || detail.ok === false) {
      if (detailResponse.status === 429 || detailResponse.status >= 500) {
        await sleepImpl(Math.min(pollIntervalMs, 3000, Math.max(0, deadline - nowImpl())));
        continue;
      }
      throw new Error("Could not verify Manus image task status.");
    }

    const task = detail.task;
    const authoritativeStatus = String(task.status || "");
    const backgroundJobsRunning = task.has_running_background_jobs === true;

    if (authoritativeStatus === "error") {
      throw new Error("Manus image-generation task failed.");
    }
    lastConfirmedWaiting = authoritativeStatus === "waiting" && task.has_running_background_jobs === false;
    if (authoritativeStatus !== "stopped" || backgroundJobsRunning || task.has_running_background_jobs !== false) {
      // A message-level "waiting"/"stopped" status can be transient while the
      // task or its image-generation background job is still active.
      await sleepImpl(Math.min(pollIntervalMs, Math.max(0, deadline - nowImpl())));
      continue;
    }

    const attachments = events.flatMap(event => event.type === "assistant_message" && Array.isArray(event.assistant_message?.attachments)
      ? event.assistant_message.attachments : []);
    const imageAttachments = attachments.filter(item => item.type === "image" && /^https:\/\//i.test(String(item.url || "")));
    if (imageAttachments.length !== 1) {
      throw new Error("Manus must return exactly one usable final image attachment; refusing to select from multiple candidates.");
    }
    const imageAttachment = imageAttachments[0];
    return {
      url: imageAttachment.url,
      filename: String(imageAttachment.filename || "category-image.png"),
      contentType: String(imageAttachment.content_type || "image/png")
    };
  }
  if (lastConfirmedWaiting) {
    throw new Error("Manus image task remained waiting for user input until the ten-minute deadline; refusing to publish.");
  }
  throw new Error("Manus image generation did not finish within the allowed time.");
}

function isValidImageAspectRatio(width, height) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return false;
  const ratio = width / height;
  return height > width && ratio >= 0.76 && ratio <= 0.84;
}

async function prepareTransparentLogo(logoBuffer, sharpImpl) {
  const sharp = sharpImpl || require("sharp");
  const decoded = await sharp(logoBuffer, { failOn: "error" }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { data, info } = decoded;
  const { width, height, channels } = info;
  if (!width || !height || channels !== 4) throw new Error("Official store logo could not be decoded as RGBA.");

  // The approved source artwork has a dark navy outer canvas, not an alpha
  // channel. Remove only navy pixels connected to the image edges. This keeps
  // the black plaque, gold lion, lettering, globe and other enclosed artwork.
  const isOuterNavy = index => {
    const r = data[index], g = data[index + 1], b = data[index + 2];
    return r < 105 && g < 125 && b < 175 && b >= g + 5 && b >= r + 12;
  };
  const total = width * height;
  const transparent = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0, tail = 0;
  const seed = pixel => {
    if (pixel < 0 || pixel >= total || transparent[pixel]) return;
    if (!isOuterNavy(pixel * 4)) return;
    transparent[pixel] = 1;
    queue[tail++] = pixel;
  };
  for (let x = 0; x < width; x++) {
    seed(x);
    seed((height - 1) * width + x);
  }
  for (let y = 0; y < height; y++) {
    seed(y * width);
    seed(y * width + width - 1);
  }
  while (head < tail) {
    const pixel = queue[head++];
    const x = pixel % width;
    if (x > 0) seed(pixel - 1);
    if (x + 1 < width) seed(pixel + 1);
    if (pixel >= width) seed(pixel - width);
    if (pixel + width < total) seed(pixel + width);
  }
  const removedRatio = tail / total;
  if (removedRatio < 0.03 || removedRatio > 0.97) {
    throw new Error("Official logo background removal did not pass its safety check (removed " + Math.round(removedRatio * 100) + "%).");
  }
  for (let pixel = 0; pixel < total; pixel++) {
    if (transparent[pixel]) data[pixel * 4 + 3] = 0;
  }
  return sharp(data, { raw: { width, height, channels: 4 } }).png().toBuffer();
}

async function downloadAndBrandImage({ imageUrl, fetchImpl = globalThis.fetch, sharpImpl }) {
  const sharp = sharpImpl || require("sharp");
  let imageResponse;
  try {
    imageResponse = await fetchImpl(imageUrl, { signal: AbortSignal.timeout(30000) });
  } catch (error) {
    const failure = new Error("Could not download the generated Manus image.");
    failure.code = "GENERATED_IMAGE_DOWNLOAD_FAILED";
    throw failure;
  }
  if (!imageResponse.ok) {
    const failure = new Error("Could not download the generated Manus image (HTTP " + imageResponse.status + ").");
    failure.code = "GENERATED_IMAGE_HTTP_" + imageResponse.status;
    throw failure;
  }

  let logoBuffer;
  try {
    logoBuffer = fs.readFileSync(LOCAL_LOGO_PATH);
  } catch {
    const failure = new Error("Could not read the bundled official store logo from the local repository.");
    failure.code = "OFFICIAL_LOGO_ASSET_MISSING";
    throw failure;
  }

  const imageBuffer = Buffer.from(await imageResponse.arrayBuffer());
  if (!imageBuffer.length || imageBuffer.length > 10 * 1024 * 1024 || !logoBuffer.length || logoBuffer.length > 5 * 1024 * 1024) {
    throw new Error("Generated image or official logo has an invalid file size.");
  }

  const metadata = await sharp(imageBuffer, { failOn: "error" }).metadata();
  if (!metadata.width || !metadata.height || metadata.width < 800 || metadata.height < 1000 ||
      !isValidImageAspectRatio(metadata.width, metadata.height)) {
    throw new Error("Generated image must be portrait 4:5 with at least 800x1000 pixels.");
  }
  const transparentLogo = await prepareTransparentLogo(logoBuffer, sharp);
  const logoWidth = Math.max(160, Math.round(metadata.width * 0.24));
  const brandedLogo = await sharp(transparentLogo, { failOn: "error" })
    .resize({ width: logoWidth, height: Math.round(metadata.height * 0.18), fit: "inside", withoutEnlargement: true })
    .png()
    .toBuffer();
  const brandedMetadata = await sharp(brandedLogo).metadata();
  const padding = Math.round(metadata.width * 0.035);
  const output = await sharp(imageBuffer, { failOn: "error" })
    .composite([{
      input: brandedLogo,
      left: Math.max(0, metadata.width - (brandedMetadata.width || logoWidth) - padding),
      top: padding
    }])
    .jpeg({ quality: 90, mozjpeg: true })
    .toBuffer();
  if (!output.length || output.length > 10 * 1024 * 1024) throw new Error("Branded image exceeds Facebook's supported size.");
  const finalMetadata = await sharp(output).metadata();
  if (finalMetadata.format !== "jpeg" || finalMetadata.width < 800 || finalMetadata.height < 1000 ||
      !isValidImageAspectRatio(finalMetadata.width, finalMetadata.height)) {
    throw new Error("Branded image did not pass final format, portrait 4:5 ratio, and dimension checks.");
  }
  return output;
}

function buildImageCaption(category) {
  return "✨ تعرّف على قسم " + category.name + " في متجر ابن العرب ستور.\n" +
    "تصفّح الخيارات والتفاصيل المتاحة داخل المتجر، وتأكد من متطلبات الخدمة قبل تقديم طلبك.\n" +
    "🌐 https://ibnalarabstore-d92cf.web.app";
}

async function claimDueImageSlot({ state, now = Date.now() }) {
  if (!state || typeof state !== "object") throw new Error("In-memory image scheduler state is required.");
  const local = getIstanbulParts(now);
  const attemptDay = [local.year, String(local.month).padStart(2, "0"), String(local.day).padStart(2, "0")].join("-");
  if (state.lastAttemptDay === attemptDay) return null;
  const categoryIndex = Number.isInteger(state.nextCategoryIndex) ? state.nextCategoryIndex : 0;
  const category = getCategory(categoryIndex);
  state.nextCategoryIndex = (categoryIndex + 1) % CATEGORIES.length;
  state.lastAttemptDay = attemptDay;
  state.lastAttemptAt = now;
  state.status = "generating";
  return { category, categoryIndex };
}

async function runFacebookImagePublisherTick({ state, env = process.env, bot, chatId, fetchImpl = globalThis.fetch, sharpImpl, publishPhotos, getRecentPosts, createImageImpl = createManusImage, brandImageImpl = downloadAndBrandImage, logger = console, now = Date.now }) {
  if (env.FACEBOOK_AUTO_IMAGE_PUBLISH_ENABLED !== "true") return { skipped: "disabled" };
  if (!state || !bot || !chatId) return { skipped: "missing_runtime_dependencies" };
  const slot = await claimDueImageSlot({ state, now: now() });
  if (!slot) return { skipped: "not_due" };
  let facebookPost = null;
  let publishStarted = false;
  let stage = "فحص إعدادات فيسبوك وسجل المنشورات";
  try {
    const facebookPage = require("./facebook-page.cjs");
    const config = facebookPage.getFacebookConfig(env);
    if (!config.pageId || !config.pageAccessToken) throw new Error("Facebook Page credentials are not configured.");
    const recentPosts = await (getRecentPosts || (() => facebookPage.getRecentFacebookPagePosts(env)))();
    const currentDay = getIstanbulDateKey(now());
    const latestCategoryPost = getLatestCategoryPost(recentPosts);
    if (latestCategoryPost && getIstanbulDateKey(latestCategoryPost.timestamp) === currentDay) {
      state.status = "published";
      state.lastPublishedAt = latestCategoryPost.timestamp;
      state.lastCategory = latestCategoryPost.category.name;
      state.nextCategoryIndex = (latestCategoryPost.categoryIndex + 1) % CATEGORIES.length;
      logger.log("Facebook category image already exists for the Istanbul day; duplicate generation skipped:", { category: latestCategoryPost.category.name });
      return { skipped: "already_published_today", category: latestCategoryPost.category.name };
    }
    if (latestCategoryPost) {
      slot.categoryIndex = (latestCategoryPost.categoryIndex + 1) % CATEGORIES.length;
      slot.category = CATEGORIES[slot.categoryIndex];
      state.nextCategoryIndex = slot.categoryIndex;
    }
    stage = "توليد الصورة عبر Manus";
    try {
      await bot.telegram.sendMessage(chatId, "🎨 بدأ توليد صورة قسم " + slot.category.name + " عبر Manus. سأرسل نتيجة مستقلة عند اكتمال التوليد والنشر.");
    } catch (notifyError) {
      logger.warn("Could not send image-generation-start notice:", notifyError.code || notifyError.message);
    }
    const generated = await createImageImpl({ apiKey: env.MANUS_API_KEY, category: slot.category, fetchImpl });
    stage = "تنزيل الصورة وإضافة الشعار الأصلي وفحص الجودة";
    try {
      await bot.telegram.sendMessage(chatId, "✅ اكتمل توليد صورة قسم " + slot.category.name + " عبر Manus. بدأت الآن إضافة الشعار الأصلي وفحوص الجودة قبل النشر.");
    } catch (notifyError) {
      logger.warn("Could not send image-generation-complete notice:", notifyError.code || notifyError.message);
    }
    const brandedBuffer = await brandImageImpl({ imageUrl: generated.url, fetchImpl, sharpImpl });
    const publish = publishPhotos || require("./facebook-page.cjs").publishFacebookPagePhotos;
    stage = "رفع الصورة ونشرها على فيسبوك";
    try {
      await bot.telegram.sendMessage(chatId, "📤 اكتملت إضافة الشعار وفحوص الجودة لصورة قسم " + slot.category.name + ". جاري النشر الآن على Facebook.");
    } catch (notifyError) {
      logger.warn("Could not send Facebook publishing-start notice:", notifyError.code || notifyError.message);
    }
    publishStarted = true;
    const result = await publish({
      photos: [{ buffer: brandedBuffer, contentType: "image/jpeg", filename: "ibn-alarab-" + slot.categoryIndex + ".jpg" }],
      message: buildImageCaption(slot.category)
    });
    const confirmedPosts = await (getRecentPosts || (() => require("./facebook-page.cjs").getRecentFacebookPagePosts(env)))();
    const confirmed = getLatestCategoryPost(confirmedPosts);
    if (!confirmed || confirmed.id !== String(result.id || "") || confirmed.categoryIndex !== slot.categoryIndex ||
        getIstanbulDateKey(confirmed.timestamp) !== getIstanbulDateKey(now()) ||
        !/^https:\/\/(?:www\.|m\.)?facebook\.com\//i.test(confirmed.permalinkUrl)) {
      const confirmationError = new Error("Facebook accepted the publish request but the post was not confirmed in page history.");
      confirmationError.code = "FACEBOOK_PUBLISH_NOT_CONFIRMED_IN_HISTORY";
      throw confirmationError;
    }
    facebookPost = { id: String(result.id), timestamp: confirmed.timestamp, permalinkUrl: confirmed.permalinkUrl };
    state.status = "published";
    state.lastPublishedAt = confirmed.timestamp;
    state.lastFacebookPostId = String(result.id || "");
    state.lastCategory = slot.category.name;
    try {
      await bot.telegram.sendMessage(chatId, "✅ تم نشر صورة قسم " + slot.category.name + " بعد التحقق من سجل فيسبوك.\nالصورة التالية غداً الساعة 3:00 عصراً بتوقيت تركيا.\n" + confirmed.permalinkUrl);
    } catch (notifyError) {
      logger.warn("Facebook image was published, but the Telegram success notice failed:", notifyError.code || notifyError.message);
    }
    logger.log("Facebook scheduled category image published:", { category: slot.category.name, postId: result.id });
    return { published: true, category: slot.category.name, postId: result.id };
  } catch (error) {
    if (!facebookPost && publishStarted) {
      try {
        const confirmedPosts = await (getRecentPosts || (() => require("./facebook-page.cjs").getRecentFacebookPagePosts(env)))();
        const confirmed = getLatestCategoryPost(confirmedPosts);
        if (confirmed && confirmed.categoryIndex === slot.categoryIndex && getIstanbulDateKey(confirmed.timestamp) === getIstanbulDateKey(now())) {
          facebookPost = { id: confirmed.id || "confirmed-from-facebook-history", timestamp: confirmed.timestamp, permalinkUrl: confirmed.permalinkUrl };
          state.status = "published";
          state.lastPublishedAt = confirmed.timestamp;
          state.lastFacebookPostId = "";
          state.lastCategory = slot.category.name;
          state.nextCategoryIndex = (slot.categoryIndex + 1) % CATEGORIES.length;
          logger.warn("FACEBOOK_CATEGORY_IMAGE_POST_CONFIRMED_AFTER_AMBIGUOUS_RESPONSE", { category: slot.category.name });
          try {
            await bot.telegram.sendMessage(chatId, "✅ تأكد نشر صورة قسم " + slot.category.name + " من سجل فيسبوك رغم انقطاع تأكيد العملية." + (confirmed.permalinkUrl ? "\n" + confirmed.permalinkUrl : ""));
          } catch (notifyError) {
            logger.warn("Facebook image was confirmed, but the Telegram notice failed:", notifyError.code || notifyError.message);
          }
          return { published: true, confirmedFromHistory: true, category: slot.category.name };
        }
      } catch (reconcileError) {
        state.status = "uncertain";
        state.lastFailureCode = "FACEBOOK_PUBLISH_OUTCOME_UNCERTAIN";
        logger.error("FACEBOOK_CATEGORY_IMAGE_PUBLISH_OUTCOME_UNCERTAIN", { category: slot.category.name, code: reconcileError.code || reconcileError.name || "HISTORY_CHECK_FAILED" });
        try {
          await bot.telegram.sendMessage(chatId, "⚠️ نتيجة نشر صورة " + slot.category.name + " غير مؤكدة بسبب انقطاع الاتصال، ولم أعد التوليد أو النشر. يلزم التحقق من صفحة فيسبوك قبل أي إعادة محاولة.");
        } catch (notifyError) {
          logger.warn("Could not notify admin about uncertain Facebook publish outcome:", notifyError.code || notifyError.message);
        }
        return { published: false, uncertain: true, category: slot.category.name, errorCode: state.lastFailureCode };
      }
      state.status = "uncertain";
      state.lastFailureCode = "FACEBOOK_PUBLISH_NOT_VISIBLE_YET";
      logger.error("FACEBOOK_CATEGORY_IMAGE_PUBLISH_NOT_CONFIRMED", { category: slot.category.name });
      try {
        await bot.telegram.sendMessage(chatId, "⚠️ لم يظهر تأكيد نشر صورة " + slot.category.name + " في سجل فيسبوك بعد محاولة النشر. لن أعيد التوليد تلقائياً؛ يلزم التحقق من الصفحة.");
      } catch (notifyError) {
        logger.warn("Could not notify admin about unconfirmed Facebook publish:", notifyError.code || notifyError.message);
      }
      return { published: false, uncertain: true, category: slot.category.name, errorCode: state.lastFailureCode };
    }
    if (facebookPost) {
      logger.error("FACEBOOK_CATEGORY_IMAGE_POSTED_STATE_WARNING", { category: slot.category.name, postId: facebookPost.id });
      return { published: true, stateRecorded: false, category: slot.category.name, postId: facebookPost.id };
    }
    state.status = "failed";
    state.lastFailureCode = String(error.code || error.name || "IMAGE_PUBLISH_FAILED").slice(0, 80);
    const errorDetail = String(error.message || error.code || error.name || "سبب غير معروف")
      .replace(/https?:\/\/\S+/g, "[رابط محجوب]")
      .replace(/(?:token|api[-_ ]?key|authorization)\s*[:=]\s*\S+/gi, "[بيانات اعتماد محجوبة]")
      .slice(0, 180);
    try {
      await bot.telegram.sendMessage(chatId,
        "⚠️ تعذّر إكمال صورة اليوم للقسم " + slot.category.name +
        ".\nالمرحلة التي توقفت عندها العملية: " + stage +
        ".\nالسبب: " + errorDetail +
        ".\nلم أعد تشغيل التوليد أو النشر تلقائياً لتجنب التكرار. الموعد المجدول التالي غداً الساعة 3:00 عصراً بتوقيت تركيا."
      );
    } catch (notifyError) {
      logger.warn("Could not notify admin about category image failure:", notifyError.code || notifyError.message);
    }
    logger.error("FACEBOOK_CATEGORY_IMAGE_FAILURE", {
      category: slot.category.name,
      stage,
      code: error.code || error.name || "UNKNOWN",
      detail: errorDetail
    });
    return { published: false, category: slot.category.name, errorCode: String(error.code || error.name || "UNKNOWN") };
  }
}

function getIstanbulParts(timestamp) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: IMAGE_SCHEDULE_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
  }).formatToParts(new Date(timestamp));
  return Object.fromEntries(parts.filter(part => part.type !== "literal").map(part => [part.type, Number(part.value)]));
}

function getLatestCategoryPost(recentPosts) {
  if (!Array.isArray(recentPosts)) return null;
  return recentPosts.reduce((latest, post) => {
    const message = String(post?.message || "");
    const categoryIndex = CATEGORIES.findIndex((category, index) =>
      [category.name, ...(CATEGORY_NAME_ALIASES[index] || [])].some(name =>
        message.startsWith("✨ تعرّف على قسم " + name + " في متجر ابن العرب ستور.")
      )
    );
    const timestamp = Number(post?.timestamp);
    if (categoryIndex < 0 || !Number.isFinite(timestamp)) return latest;
    if (!latest || timestamp > latest.timestamp) {
      return { id: String(post?.id || ""), categoryIndex, category: CATEGORIES[categoryIndex], timestamp, permalinkUrl: String(post?.permalinkUrl || "") };
    }
    return latest;
  }, null);
}

function getIstanbulDateKey(timestamp) {
  const local = getIstanbulParts(timestamp);
  return [local.year, String(local.month).padStart(2, "0"), String(local.day).padStart(2, "0")].join("-");
}

function getNextIstanbulThreePm(now = Date.now()) {
  const local = getIstanbulParts(now);
  const target = { year: local.year, month: local.month, day: local.day, hour: IMAGE_SCHEDULE_HOUR, minute: 0, second: 0 };
  if (local.hour >= IMAGE_SCHEDULE_HOUR) {
    const tomorrow = new Date(Date.UTC(local.year, local.month - 1, local.day + 1));
    target.year = tomorrow.getUTCFullYear();
    target.month = tomorrow.getUTCMonth() + 1;
    target.day = tomorrow.getUTCDate();
  }
  let candidate = Date.UTC(target.year, target.month - 1, target.day, target.hour);
  for (let i = 0; i < 3; i++) {
    const actual = getIstanbulParts(candidate);
    const desiredMinutes = Date.UTC(target.year, target.month - 1, target.day, target.hour) / 60000;
    const actualMinutes = Date.UTC(actual.year, actual.month - 1, actual.day, actual.hour, actual.minute, actual.second) / 60000;
    candidate += (desiredMinutes - actualMinutes) * 60000;
  }
  return candidate;
}

function startFacebookImagePublisher({ bot, chatId, env = process.env, logger = console, now = Date.now, setTimeoutImpl = setTimeout, clearTimeoutImpl = clearTimeout, runTick = runFacebookImagePublisherTick }) {
  if (env.FACEBOOK_AUTO_IMAGE_PUBLISH_ENABLED !== "true") {
    logger.log("Facebook category image publishing is disabled; set FACEBOOK_AUTO_IMAGE_PUBLISH_ENABLED=true after approval.");
    return null;
  }
  if (!bot || !chatId) {
    logger.warn("Facebook category image publisher was not started because Telegram admin notification is unavailable.");
    return null;
  }
  const state = { nextCategoryIndex: 0, nextRunAt: 0 };
  let timer = null;
  let stopped = false;
  let running = false;
  let catchUpCheckedDay = null;
  const schedule = () => {
    if (stopped || running) return;
    const currentTime = now();
    const currentDay = getIstanbulDateKey(currentTime);
    const local = getIstanbulParts(currentTime);
    const nextRunAt = local.hour >= IMAGE_SCHEDULE_HOUR && catchUpCheckedDay !== currentDay
      ? currentTime
      : getNextIstanbulThreePm(currentTime);
    timer = setTimeoutImpl(async () => {
      if (stopped || running) return;
      running = true;
      catchUpCheckedDay = getIstanbulDateKey(now());
      try {
        await runTick({ state, env, bot, chatId, logger });
      } catch (error) {
        logger.error("Facebook image daily scheduler failed:", error.code || error.message);
      } finally {
        running = false;
        schedule();
      }
    }, Math.max(1000, nextRunAt - now()));
    if (timer && typeof timer.unref === "function") timer.unref();
  };
  schedule();
  return () => {
    stopped = true;
    if (timer) clearTimeoutImpl(timer);
  };
}

module.exports = {
  IMAGE_SCHEDULE_HOUR,
  IMAGE_SCHEDULE_TIME_ZONE,
  MANUS_CREATE_TIMEOUT_MS,
  getNextIstanbulThreePm,
  CATEGORIES,
  getCategory,
  getLatestCategoryPost,
  buildImagePrompt,
  buildImageCaption,
  createManusImage,
  downloadAndBrandImage,
  prepareTransparentLogo,
  isValidImageAspectRatio,
  claimDueImageSlot,
  runFacebookImagePublisherTick,
  startFacebookImagePublisher
};
