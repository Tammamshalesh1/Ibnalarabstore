"use strict";

const IMAGE_INTERVAL_MS = 17 * 60 * 60 * 1000;
const LOGO_URL = "https://raw.githubusercontent.com/Tammamshalesh1/Ibnalarabstore/c9f62c10d9589142c89f76b297ddc2c6b8932f58/platform/public/ibn-alarab-shipping-logo.webp";
const CATEGORIES = [
  { name: "رصيد MTN", visual: "mobile top-up, SIM card and telecom balance", colors: "green and deep charcoal" },
  { name: "رصيد Syriatel", visual: "mobile top-up, telecom balance and smartphone", colors: "red and dark graphite" },
  { name: "تطبيقات دردشة", visual: "chat bubbles and messaging on a smartphone", colors: "vibrant blue, violet and dark navy" },
  { name: "يا أهلان شات", visual: "friendly chat and messaging app visual, abstract phone interface", colors: "warm cyan and purple" },
  { name: "8Ball Pool", visual: "billiards table, eight ball and pool cues", colors: "emerald green and black" },
  { name: "Free Fire", visual: "mobile battle royale gaming atmosphere, generic action-game visual without copyrighted characters", colors: "orange, red and charcoal" },
  { name: "Jawaker", visual: "Arabic card and board game atmosphere, playing cards and game table", colors: "burgundy, cream and gold" },
  { name: "PUBG Global", visual: "mobile battle royale gaming landscape, generic tactical game atmosphere without copyrighted characters", colors: "sand, olive and dark graphite" }
];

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

async function createManusImage({ apiKey, category, fetchImpl = globalThis.fetch, sleepImpl = ms => new Promise(resolve => setTimeout(resolve, ms)), pollIntervalMs = 5000, maxWaitMs = 10 * 60 * 1000 }) {
  if (!apiKey) throw new Error("MANUS_API_KEY is not configured.");
  if (typeof fetchImpl !== "function") throw new Error("Fetch is unavailable.");
  const headers = { "x-manus-api-key": apiKey, "Content-Type": "application/json" };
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
      signal: AbortSignal.timeout(20000)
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

  const taskId = String(created.task_id);
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    const listUrl = "https://api.manus.ai/v2/task.listMessages?task_id=" + encodeURIComponent(taskId) + "&order=desc&limit=200";
    let listResponse;
    try {
      listResponse = await fetchImpl(listUrl, { method: "GET", headers: { "x-manus-api-key": apiKey }, signal: AbortSignal.timeout(15000) });
    } catch {
      await sleepImpl(Math.min(pollIntervalMs, 3000));
      continue;
    }
    const payload = await readJson(listResponse);
    if (!listResponse.ok || !payload || payload.ok === false) {
      if (listResponse.status === 429 || listResponse.status >= 500) {
        await sleepImpl(Math.min(pollIntervalMs, 5000));
        continue;
      }
      throw new Error("Could not read Manus image task progress.");
    }

    const events = Array.isArray(payload.messages) ? payload.messages : [];
    const status = events.find(event => event.type === "status_update")?.status_update?.agent_status;
    if (status === "error") throw new Error("Manus image-generation task failed.");
    if (status === "waiting") throw new Error("Manus image task is waiting for user input; refusing to publish.");
    if (status === "stopped") {
      let detailResponse;
      try {
        detailResponse = await fetchImpl("https://api.manus.ai/v2/task.detail?task_id=" + encodeURIComponent(taskId), {
          method: "GET", headers: { "x-manus-api-key": apiKey }, signal: AbortSignal.timeout(15000)
        });
      } catch {
        await sleepImpl(Math.min(pollIntervalMs, 3000));
        continue;
      }
      const detail = await readJson(detailResponse);
      if (!detailResponse.ok || !detail?.task || detail.task.status !== "stopped" || detail.task.has_running_background_jobs !== false) {
        await sleepImpl(Math.min(pollIntervalMs, 1000));
        continue;
      }
      const attachments = events.flatMap(event => event.type === "assistant_message" && Array.isArray(event.assistant_message?.attachments)
        ? event.assistant_message.attachments : []);
      const imageAttachments = attachments.filter(item => item.type === "image" && /^https:\/\//i.test(String(item.url || "")));
      if (imageAttachments.length !== 1) throw new Error("Manus must return exactly one usable final image attachment; refusing to select from multiple candidates.");
      const imageAttachment = imageAttachments[0];
      return { url: imageAttachment.url, filename: String(imageAttachment.filename || "category-image.png"), contentType: String(imageAttachment.content_type || "image/png") };
    }
    await sleepImpl(pollIntervalMs);
  }
  throw new Error("Manus image generation did not finish within the allowed time.");
}

function isValidImageAspectRatio(width, height) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return false;
  const ratio = width / height;
  return height > width && ratio >= 0.76 && ratio <= 0.84;
}

async function downloadAndBrandImage({ imageUrl, logoUrl = LOGO_URL, fetchImpl = globalThis.fetch, sharpImpl }) {
  const sharp = sharpImpl || require("sharp");
  const [imageResponse, logoResponse] = await Promise.all([
    fetchImpl(imageUrl, { signal: AbortSignal.timeout(30000) }),
    fetchImpl(logoUrl, { signal: AbortSignal.timeout(30000) })
  ]);
  if (!imageResponse.ok || !logoResponse.ok) throw new Error("Could not download the generated image or the official store logo.");
  const imageBuffer = Buffer.from(await imageResponse.arrayBuffer());
  const logoBuffer = Buffer.from(await logoResponse.arrayBuffer());
  if (!imageBuffer.length || imageBuffer.length > 10 * 1024 * 1024 || !logoBuffer.length || logoBuffer.length > 5 * 1024 * 1024) {
    throw new Error("Generated image or official logo has an invalid file size.");
  }

  const metadata = await sharp(imageBuffer, { failOn: "error" }).metadata();
  if (!metadata.width || !metadata.height || metadata.width < 800 || metadata.height < 1000 ||
      !isValidImageAspectRatio(metadata.width, metadata.height)) {
    throw new Error("Generated image must be portrait 4:5 with at least 800x1000 pixels.");
  }
  const logoMetadata = await sharp(logoBuffer, { failOn: "error" }).metadata();
  if (!logoMetadata.width || !logoMetadata.height) throw new Error("Official logo image is invalid.");

  const logoWidth = Math.max(160, Math.round(metadata.width * 0.24));
  const brandedLogo = await sharp(logoBuffer, { failOn: "error" })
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

async function claimDueImageSlot({ db, admin, now = Date.now() }) {
  const ref = db.collection("systemState").doc("facebookImageCadence");
  return db.runTransaction(async transaction => {
    const snapshot = await transaction.get(ref);
    const state = snapshot.exists ? snapshot.data() : {};
    const nextRunAt = Number(state.nextRunAt || 0);
    if (nextRunAt > now) return null;
    const categoryIndex = Number.isInteger(state.nextCategoryIndex) ? state.nextCategoryIndex : 0;
    const category = getCategory(categoryIndex);
    transaction.set(ref, {
      nextRunAt: now + IMAGE_INTERVAL_MS,
      lastAttemptAt: now,
      status: "generating",
      currentCategoryIndex: categoryIndex,
      nextCategoryIndex: (categoryIndex + 1) % CATEGORIES.length,
      currentCategory: category.name,
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    }, { merge: true });
    return { category, categoryIndex, nextRunAt: now + IMAGE_INTERVAL_MS };
  });
}

async function runFacebookImagePublisherTick({ db, admin, env = process.env, bot, chatId, fetchImpl = globalThis.fetch, sharpImpl, publishPhotos, logger = console }) {
  if (env.FACEBOOK_AUTO_IMAGE_PUBLISH_ENABLED !== "true") return { skipped: "disabled" };
  if (!db || !admin || !bot || !chatId) return { skipped: "missing_runtime_dependencies" };
  const slot = await claimDueImageSlot({ db, admin });
  if (!slot) return { skipped: "not_due" };
  let facebookPost = null;
  try {
    const config = require("./facebook-page.cjs").getFacebookConfig(env);
    if (!config.pageId || !config.pageAccessToken) throw new Error("Facebook Page credentials are not configured.");
    const generated = await createManusImage({ apiKey: env.MANUS_API_KEY, category: slot.category, fetchImpl });
    const brandedBuffer = await downloadAndBrandImage({
      imageUrl: generated.url,
      // The approved original logo is immutable; runtime environment overrides are not accepted.
      logoUrl: LOGO_URL,
      fetchImpl,
      sharpImpl
    });
    const publish = publishPhotos || require("./facebook-page.cjs").publishFacebookPagePhotos;
    const result = await publish({
      photos: [{ buffer: brandedBuffer, contentType: "image/jpeg", filename: "ibn-alarab-" + slot.categoryIndex + ".jpg" }],
      message: buildImageCaption(slot.category)
    });
    facebookPost = result;
    await db.collection("systemState").doc("facebookImageCadence").set({
      status: "published",
      lastPublishedAt: Date.now(),
      lastFacebookPostId: String(result.id || ""),
      lastCategory: slot.category.name,
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    }, { merge: true });
    try {
      await bot.telegram.sendMessage(chatId, "✅ تم توليد ونشر صورة قسم " + slot.category.name + " بنجاح.\n" +
        "الصورة التالية بعد 17 ساعة.\n" +
        "https://www.facebook.com/" + encodeURIComponent(String(result.id || "")));
    } catch (notifyError) {
      logger.warn("Facebook image was published, but the Telegram success notice failed:", notifyError.code || notifyError.message);
    }
    logger.log("Facebook scheduled category image published:", { category: slot.category.name, postId: result.id });
    return { published: true, category: slot.category.name, postId: result.id };
  } catch (error) {
    if (facebookPost) {
      logger.error("FACEBOOK_CATEGORY_IMAGE_POSTED_STATE_WARNING", { category: slot.category.name, postId: facebookPost.id, code: error.code || error.name || "STATE_WRITE_FAILED" });
      try {
        await bot.telegram.sendMessage(chatId, "⚠️ فيسبوك أكد نشر صورة قسم " + slot.category.name + "، لكن تعذر حفظ حالة النشر بالكامل. لن أعيد نشرها تلقائياً. تحقق من المنشور: https://www.facebook.com/" + encodeURIComponent(String(facebookPost.id || "")));
      } catch (notifyError) {
        logger.warn("Could not send post-published state warning:", notifyError.code || notifyError.message);
      }
      return { published: true, stateRecorded: false, category: slot.category.name, postId: facebookPost.id };
    }
    await db.collection("systemState").doc("facebookImageCadence").set({
      status: "failed",
      lastFailureCode: String(error.code || error.name || "IMAGE_PUBLISH_FAILED").slice(0, 80),
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    }, { merge: true });
    try {
      await bot.telegram.sendMessage(chatId, "⚠️ لم يتم نشر صورة القسم في هذه الدورة. أوقفت إعادة المحاولة التلقائية لهذه الدورة منعاً لتكرار مهام Manus أو المنشورات. ستبقى الدورة التالية بعد 17 ساعة.");
    } catch (notifyError) {
      logger.warn("Could not notify admin about category image failure:", notifyError.code || notifyError.message);
    }
    logger.error("FACEBOOK_CATEGORY_IMAGE_FAILURE", { category: slot.category.name, code: error.code || error.name || "UNKNOWN" });
    return { published: false, category: slot.category.name, errorCode: String(error.code || error.name || "UNKNOWN") };
  }
}

function startFacebookImagePublisher({ db, admin, bot, chatId, env = process.env, logger = console }) {
  if (env.FACEBOOK_AUTO_IMAGE_PUBLISH_ENABLED !== "true") {
    logger.log("Facebook category image publishing is disabled; set FACEBOOK_AUTO_IMAGE_PUBLISH_ENABLED=true after approval.");
    return null;
  }
  if (!db || !admin || !bot || !chatId) {
    logger.warn("Facebook category image publisher was not started because Firestore or Telegram admin notification is unavailable.");
    return null;
  }
  let timer = null;
  let stopped = false;
  let running = false;
  let nextRunAt = 0;

  const schedule = async () => {
    if (stopped || running) return;
    try {
      if (!nextRunAt) {
        const snapshot = await db.collection("systemState").doc("facebookImageCadence").get();
        nextRunAt = snapshot.exists ? Number(snapshot.get("nextRunAt") || 0) : Date.now();
      }
      const delay = Math.max(1000, Math.min(IMAGE_INTERVAL_MS, nextRunAt - Date.now()));
      timer = setTimeout(async () => {
        if (stopped || running) return;
        running = true;
        try {
          await runFacebookImagePublisherTick({ db, admin, env, bot, chatId, logger });
          const snapshot = await db.collection("systemState").doc("facebookImageCadence").get();
          nextRunAt = snapshot.exists ? Number(snapshot.get("nextRunAt") || (Date.now() + IMAGE_INTERVAL_MS)) : Date.now() + IMAGE_INTERVAL_MS;
        } catch (error) {
          logger.error("Facebook image cadence scheduler failed:", error.code || error.message);
          nextRunAt = Date.now() + IMAGE_INTERVAL_MS;
        } finally {
          running = false;
          await schedule();
        }
      }, delay);
      if (typeof timer.unref === "function") timer.unref();
    } catch (error) {
      logger.error("Could not initialize Facebook image cadence:", error.code || error.message);
    }
  };

  schedule().catch(error => logger.error("Facebook image cadence initialization failed:", error.code || error.message));
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}

module.exports = {
  IMAGE_INTERVAL_MS,
  CATEGORIES,
  getCategory,
  buildImagePrompt,
  buildImageCaption,
  createManusImage,
  downloadAndBrandImage,
  isValidImageAspectRatio,
  claimDueImageSlot,
  runFacebookImagePublisherTick,
  startFacebookImagePublisher
};
