const DEFAULT_GRAPH_API_VERSION = "v27.0";
const MAX_POST_LENGTH = 5000;

function getFacebookConfig(env = process.env) {
  return {
    pageId: String(env.FACEBOOK_PAGE_ID || "").trim(),
    pageAccessToken: String(env.FACEBOOK_PAGE_ACCESS_TOKEN || "").trim(),
    graphApiVersion: String(env.FACEBOOK_GRAPH_API_VERSION || DEFAULT_GRAPH_API_VERSION).trim()
  };
}

function validateFacebookConfig(config) {
  if (!config.pageId || !config.pageAccessToken) {
    const error = new Error("Facebook Page publishing is not configured.");
    error.code = "FACEBOOK_NOT_CONFIGURED";
    throw error;
  }
  if (!/^v\d+\.\d+$/.test(config.graphApiVersion)) {
    const error = new Error("Invalid Facebook Graph API version.");
    error.code = "FACEBOOK_INVALID_API_VERSION";
    throw error;
  }
}

function sanitizeFacebookErrorMessage(value, accessToken) {
  let message = String(value ?? "");
  if (accessToken) message = message.split(accessToken).join("[REDACTED]");
  return message
    .replace(/access_token(?:=|%3D)[^&\s]+/gi, "access_token=[REDACTED]")
    .replace(/Bearer\s+[^\s,;]+/gi, "Bearer [REDACTED]")
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{8,}\b/g, "[TOKEN]")
    .replace(/https?:\/\/[^\s]+/gi, "[URL]")
    .slice(0, 300);
}

async function facebookRequest(path, options = {}, env = process.env, operation = "graph_api") {
  const config = getFacebookConfig(env);
  validateFacebookConfig(config);
  const cleanPath = path.startsWith("/") ? path.slice(1) : path;
  const url = "https://graph.facebook.com/" + config.graphApiVersion + "/" + cleanPath;
  const response = await fetch(url, options);
  let payload;
  try {
    payload = await response.json();
  } catch {
    const error = new Error("Facebook returned an unreadable response.");
    error.code = "FACEBOOK_INVALID_RESPONSE";
    error.facebookOperation = operation;
    error.facebookHttpStatus = response.status || null;
    throw error;
  }
  if (!response.ok || payload?.error) {
    const metaError = payload?.error || {};
    const error = new Error("Facebook Graph API request failed.");
    error.code = "FACEBOOK_API_ERROR";
    error.facebookOperation = operation;
    error.facebookHttpStatus = response.status || null;
    error.facebookCode = metaError.code ?? null;
    error.facebookSubcode = metaError.error_subcode ?? null;
    error.facebookType = metaError.type ?? null;
    error.facebookMessage = sanitizeFacebookErrorMessage(metaError.message, config.pageAccessToken);
    throw error;
  }
  return payload;
}

async function checkFacebookPage(env = process.env) {
  const config = getFacebookConfig(env);
  validateFacebookConfig(config);
  const params = new URLSearchParams({
    fields: "id,name",
    access_token: config.pageAccessToken
  });
  const result = await facebookRequest(encodeURIComponent(config.pageId) + "?" + params.toString(), {}, env, "page_identity");
  if (String(result.id || "") !== config.pageId || !result.name) {
    const error = new Error("Facebook returned a different or incomplete Page identity.");
    error.code = "FACEBOOK_PAGE_MISMATCH";
    throw error;
  }
  return { id: String(result.id), name: String(result.name) };
}

async function getRecentFacebookPagePosts(env = process.env) {
  const config = getFacebookConfig(env);
  validateFacebookConfig(config);
  const params = new URLSearchParams({
    fields: "id,message,created_time,permalink_url",
    limit: "100",
    access_token: config.pageAccessToken
  });
  const result = await facebookRequest(encodeURIComponent(config.pageId) + "/published_posts?" + params.toString(), {}, env, "published_posts_history");
  if (!Array.isArray(result.data)) {
    const error = new Error("Facebook returned an invalid published-post history.");
    error.code = "FACEBOOK_INVALID_POST_HISTORY";
    throw error;
  }
  return result.data.map(post => {
    const createdTime = String(post?.created_time || "");
    const timestamp = Date.parse(createdTime);
    if (!createdTime || !Number.isFinite(timestamp)) {
      const error = new Error("Facebook returned a published post without a valid creation time.");
      error.code = "FACEBOOK_INVALID_POST_HISTORY";
      throw error;
    }
    return { id: String(post?.id || ""), message: String(post?.message || ""), createdTime, timestamp, permalinkUrl: String(post?.permalink_url || "") };
  });
}

async function getLatestFacebookPagePost(env = process.env) {
  const config = getFacebookConfig(env);
  validateFacebookConfig(config);
  const params = new URLSearchParams({
    fields: "created_time",
    limit: "1",
    access_token: config.pageAccessToken
  });
  const result = await facebookRequest(encodeURIComponent(config.pageId) + "/published_posts?" + params.toString(), {}, env, "latest_published_post");
  if (!Array.isArray(result.data)) {
    const error = new Error("Facebook returned an invalid published-post history.");
    error.code = "FACEBOOK_INVALID_POST_HISTORY";
    throw error;
  }
  if (result.data.length === 0) return null;
  const createdTime = String(result.data[0]?.created_time || "");
  const timestamp = Date.parse(createdTime);
  if (!createdTime || !Number.isFinite(timestamp)) {
    const error = new Error("Facebook returned a published post without a valid creation time.");
    error.code = "FACEBOOK_INVALID_POST_HISTORY";
    throw error;
  }
  return { createdTime, timestamp };
}

function getFacebookPostCooldownMs(value) {
  const parsed = Number(value);
  const configured = Number.isFinite(parsed) && parsed > 0 ? parsed : 30 * 60 * 1000;
  return Math.max(5 * 60 * 1000, configured);
}

function extractFacebookPostMessage(commandText) {
  const raw = String(commandText || "");
  const command = raw.match(/^\/fbpost(?:@\w+)?(?:[ \t]+|\r?\n|$)/i);
  if (!command) return "";
  // Trim only the outer edges; preserve all intentional spaces and line breaks.
  return raw.slice(command[0].length).trim();
}

async function publishFacebookPagePost({ message, link }, env = process.env) {
  const text = String(message || "").trim();
  const safeLink = link == null ? "" : String(link).trim();
  if (!text && !safeLink) {
    const error = new Error("Post text or a link is required.");
    error.code = "FACEBOOK_EMPTY_POST";
    throw error;
  }
  if (text.length > MAX_POST_LENGTH) {
    const error = new Error("Post text exceeds the 5000-character safety limit.");
    error.code = "FACEBOOK_POST_TOO_LONG";
    throw error;
  }
  if (safeLink) {
    let parsed;
    try { parsed = new URL(safeLink); } catch {
      const error = new Error("The post link is invalid.");
      error.code = "FACEBOOK_INVALID_LINK";
      throw error;
    }
    if (parsed.protocol !== "https:") {
      const error = new Error("Only HTTPS links are allowed in Facebook posts.");
      error.code = "FACEBOOK_INVALID_LINK";
      throw error;
    }
  }

  const config = getFacebookConfig(env);
  validateFacebookConfig(config);
  const body = new URLSearchParams({ access_token: config.pageAccessToken });
  if (text) body.set("message", text);
  if (safeLink) body.set("link", safeLink);
  const result = await facebookRequest(encodeURIComponent(config.pageId) + "/feed", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body
  }, env, "publish_post");
  if (!result.id) {
    const error = new Error("Facebook did not return a published post ID.");
    error.code = "FACEBOOK_MISSING_POST_ID";
    throw error;
  }
  return { id: String(result.id) };
}


async function publishFacebookPagePhotos({ photos, message }, env = process.env) {
  const items = Array.isArray(photos) ? photos : [];
  const text = String(message || "").trim();
  if (!items.length || items.length > 10) {
    const error = new Error("A photo post must contain between 1 and 10 images.");
    error.code = "FACEBOOK_INVALID_PHOTO_COUNT";
    throw error;
  }
  const config = getFacebookConfig(env);
  validateFacebookConfig(config);
  const uploaded = [];
  for (const [index, photo] of items.entries()) {
    const buffer = Buffer.isBuffer(photo?.buffer) ? photo.buffer : null;
    const contentType = String(photo?.contentType || "").toLowerCase();
    if (!buffer?.length || buffer.length > 10 * 1024 * 1024 ||
        !["image/jpeg", "image/png", "image/gif", "image/bmp", "image/tiff"].includes(contentType)) {
      const error = new Error("Each image must be a supported image file no larger than 10 MB.");
      error.code = "FACEBOOK_INVALID_PHOTO";
      throw error;
    }
    const form = new FormData();
    form.append("access_token", config.pageAccessToken);
    // Always stage photos unpublished, then create a real Page feed post below.
    // The /photos response ID is a photo ID, not the published feed post ID.
    form.append("published", "false");
    form.append("source", new Blob([buffer], { type: contentType }), String(photo.filename || ("photo-" + index)));
    const result = await facebookRequest(encodeURIComponent(config.pageId) + "/photos", {
      method: "POST",
      body: form
    }, env, "upload_page_photo");
    if (!result.id) {
      const error = new Error("Facebook did not return an uploaded photo ID.");
      error.code = "FACEBOOK_MISSING_PHOTO_ID";
      throw error;
    }
    uploaded.push(String(result.id));
  }
  const body = new URLSearchParams({ access_token: config.pageAccessToken });
  if (text) body.set("message", text);
  uploaded.forEach((id, index) => body.set("attached_media[" + index + "]", JSON.stringify({ media_fbid: id })));
  const result = await facebookRequest(encodeURIComponent(config.pageId) + "/feed", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body
  }, env, items.length === 1 ? "publish_single_photo_post" : "publish_multi_photo_post");
  if (!result.id) {
    const error = new Error("Facebook did not return a published photo post ID.");
    error.code = "FACEBOOK_MISSING_POST_ID";
    throw error;
  }
  return { id: String(result.id), photoIds: uploaded };
}

async function getFacebookPageReelStatus(videoId, env = process.env) {
  const config = getFacebookConfig(env);
  validateFacebookConfig(config);
  const params = new URLSearchParams({ fields: "status", access_token: config.pageAccessToken });
  const result = await facebookRequest(encodeURIComponent(String(videoId)) + "?" + params.toString(), {}, env, "check_reel_status");
  if (!result.status || typeof result.status !== "object") {
    const error = new Error("Facebook returned no Reel processing status.");
    error.code = "FACEBOOK_REEL_STATUS_MISSING";
    throw error;
  }
  return result.status;
}

function createFacebookReelStatusError(status, accessToken, videoId) {
  const uploading = status?.uploading_phase || {};
  const processing = status?.processing_phase || {};
  const publishing = status?.publishing_phase || {};
  const candidates = [
    uploading.error, uploading.errors, uploading.message,
    processing.error, processing.errors, processing.message,
    publishing.error, publishing.errors, publishing.message,
    status?.error, status?.errors, status?.message
  ].filter(value => value != null && value !== "");
  const details = candidates.length ? candidates : null;
  const error = new Error("Facebook could not process or publish this Reel.");
  error.code = "FACEBOOK_REEL_PROCESSING_FAILED";
  error.facebookVideoId = String(videoId || "");
  error.facebookVideoStatus = String(status?.video_status || "unknown");
  error.facebookUploadingStatus = String(uploading.status || "unknown");
  error.facebookProcessingStatus = String(processing.status || "unknown");
  error.facebookPublishingStatus = String(publishing.publish_status || publishing.status || "unknown");
  if (status?.processing_progress != null) error.facebookProcessingProgress = Number(status.processing_progress);
  if (details) error.facebookProcessingError = sanitizeFacebookErrorMessage(
    JSON.stringify(details),
    accessToken
  );
  error.facebookStatusSnapshot = sanitizeFacebookErrorMessage(JSON.stringify({
    video_status: status?.video_status ?? null,
    processing_progress: status?.processing_progress ?? null,
    uploading_phase: uploading,
    processing_phase: processing,
    publishing_phase: publishing
  }), accessToken);
  return error;
}

async function publishFacebookPageReel(
  { buffer, message, filename },
  env = process.env,
  { pollIntervalMs = 3000, maxPollAttempts = 15 } = {}
) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0 || buffer.length > 20 * 1024 * 1024) {
    const error = new Error("The video must be non-empty and no larger than 20 MB.");
    error.code = "FACEBOOK_INVALID_VIDEO";
    throw error;
  }
  const config = getFacebookConfig(env);
  validateFacebookConfig(config);
  const startBody = new URLSearchParams({ access_token: config.pageAccessToken, upload_phase: "start" });
  const started = await facebookRequest(encodeURIComponent(config.pageId) + "/video_reels", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: startBody
  }, env, "start_reel_upload");
  const videoId = String(started.video_id || "");
  if (!videoId) {
    const error = new Error("Facebook did not return a Reel upload session.");
    error.code = "FACEBOOK_MISSING_VIDEO_ID";
    throw error;
  }
  const uploadUrl = started.upload_url || ("https://rupload.facebook.com/video-upload/" + config.graphApiVersion + "/" + encodeURIComponent(videoId));
  const uploadResponse = await fetch(uploadUrl, {
    method: "POST",
    headers: {
      Authorization: "OAuth " + config.pageAccessToken,
      offset: "0",
      file_size: String(buffer.length),
      "Content-Type": "application/octet-stream"
    },
    body: buffer
  });
  let uploadResult = {};
  try { uploadResult = await uploadResponse.json(); } catch {}
  if (!uploadResponse.ok || uploadResult.error || uploadResult.success === false) {
    const error = new Error("Facebook rejected the Reel video upload.");
    error.code = "FACEBOOK_REEL_UPLOAD_FAILED";
    error.facebookHttpStatus = uploadResponse.status || null;
    error.facebookMessage = sanitizeFacebookErrorMessage(uploadResult.error?.message || uploadResult.message, config.pageAccessToken);
    error.facebookCode = uploadResult.error?.code ?? null;
    throw error;
  }
  if (uploadResult.success !== true) {
    const error = new Error("Facebook did not confirm receipt of the complete Reel video.");
    error.code = "FACEBOOK_REEL_UPLOAD_UNCONFIRMED";
    throw error;
  }
  const finishBody = new URLSearchParams({
    access_token: config.pageAccessToken,
    video_id: videoId,
    upload_phase: "finish",
    video_state: "PUBLISHED"
  });
  if (message) finishBody.set("description", String(message).slice(0, 5000));
  const finished = await facebookRequest(encodeURIComponent(config.pageId) + "/video_reels", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: finishBody
  }, env, "publish_page_reel");
  if (finished.success !== true) {
    const error = new Error("Facebook did not confirm the Reel publishing request.");
    error.code = "FACEBOOK_REEL_PUBLISH_UNCONFIRMED";
    throw error;
  }

  for (let attempt = 0; attempt < maxPollAttempts; attempt += 1) {
    const status = await getFacebookPageReelStatus(videoId, env);
    const videoStatus = String(status.video_status || "").toLowerCase();
    const processingStatus = String(status.processing_phase?.status || "").toLowerCase();
    const publishingStatus = String(status.publishing_phase?.publish_status || "").toLowerCase();
    const publishingPhaseStatus = String(status.publishing_phase?.status || "").toLowerCase();
    if (["error", "upload_failed", "expired"].includes(videoStatus) ||
        processingStatus === "error" ||
        publishingStatus === "error" ||
        publishingPhaseStatus === "error") {
      throw createFacebookReelStatusError(status, config.pageAccessToken, videoId);
    }
    if (videoStatus === "ready" &&
        ["complete", "completed"].includes(processingStatus) &&
        publishingStatus === "published") {
      return { id: videoId, success: true, published: true, filename: String(filename || "video") };
    }
    if (attempt < maxPollAttempts - 1) {
      await new Promise(resolve => setTimeout(resolve, Math.max(0, pollIntervalMs)));
    }
  }
  const error = new Error("Facebook accepted the Reel but did not confirm that processing and publishing finished in time. Check the Page before retrying to avoid a duplicate.");
  error.code = "FACEBOOK_REEL_PROCESSING_TIMEOUT";
  error.facebookVideoId = videoId;
  throw error;
}

async function publishFacebookPageVideo({ buffer, message, filename }, env = process.env) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0 || buffer.length > 20 * 1024 * 1024) {
    const error = new Error("The video must be non-empty and no larger than 20 MB.");
    error.code = "FACEBOOK_INVALID_VIDEO";
    throw error;
  }
  const config = getFacebookConfig(env);
  validateFacebookConfig(config);
  const form = new FormData();
  form.append("access_token", config.pageAccessToken);
  form.append("description", String(message || "").slice(0, MAX_POST_LENGTH));
  form.append("source", new Blob([buffer], { type: "video/mp4" }), String(filename || "video.mp4"));
  const result = await facebookRequest(encodeURIComponent(config.pageId) + "/videos", {
    method: "POST",
    body: form
  }, env, "publish_page_video");
  if (!result.id) {
    const error = new Error("Facebook did not return a published video ID.");
    error.code = "FACEBOOK_MISSING_VIDEO_ID";
    throw error;
  }
  return { id: String(result.id), success: true, filename: String(filename || "video") };
}


async function publishFacebookPagePhotoStory({ buffer, filename }, env = process.env) {
  if (!Buffer.isBuffer(buffer) || !buffer.length || buffer.length > 10 * 1024 * 1024) {
    const error = new Error("The Story photo must be non-empty and no larger than 10 MB.");
    error.code = "FACEBOOK_INVALID_STORY_PHOTO";
    throw error;
  }
  const config = getFacebookConfig(env);
  validateFacebookConfig(config);
  const typeBySignature = buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]))
    ? "image/png" : buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff
      ? "image/jpeg" : buffer.length >= 12 && buffer.toString("ascii",0,4) === "RIFF" && buffer.toString("ascii",8,12) === "WEBP"
        ? "image/webp" : "";
  if (!["image/jpeg","image/png","image/gif","image/bmp","image/tiff"].includes(typeBySignature)) {
    const error = new Error("The Story photo must be JPEG, PNG, GIF, BMP, or TIFF.");
    error.code = "FACEBOOK_INVALID_STORY_PHOTO_TYPE";
    throw error;
  }
  const form = new FormData();
  form.append("access_token", config.pageAccessToken);
  form.append("published", "false");
  form.append("source", new Blob([buffer], {type:typeBySignature}), String(filename || "story-photo"));
  const uploaded = await facebookRequest(encodeURIComponent(config.pageId)+"/photos", {method:"POST",body:form}, env, "upload_story_photo");
  if (!uploaded.id) {
    const error = new Error("Facebook did not return a staged Story photo ID.");
    error.code = "FACEBOOK_STORY_PHOTO_ID_MISSING";
    throw error;
  }
  const body = new URLSearchParams({access_token:config.pageAccessToken,photo_id:String(uploaded.id)});
  const published = await facebookRequest(encodeURIComponent(config.pageId)+"/photo_stories", {
    method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body
  }, env, "publish_photo_story");
  if (published.success !== true || !published.post_id) {
    const error = new Error("Facebook did not confirm publication of the photo Story.");
    error.code = "FACEBOOK_STORY_PUBLISH_UNCONFIRMED";
    throw error;
  }
  return {id:String(published.post_id),photoId:String(uploaded.id),success:true};
}

async function publishFacebookPageVideoStory({ buffer, filename, durationSeconds }, env = process.env) {
  if (!Buffer.isBuffer(buffer) || !buffer.length || buffer.length > 20 * 1024 * 1024) {
    const error = new Error("The Story video must be non-empty and no larger than 20 MB.");
    error.code = "FACEBOOK_INVALID_STORY_VIDEO";
    throw error;
  }
  const duration = Number(durationSeconds);
  if (!Number.isFinite(duration) || duration <= 0 || duration > 60) {
    const error = new Error("A Facebook Page video Story must be between 1 and 60 seconds.");
    error.code = "FACEBOOK_INVALID_STORY_VIDEO_DURATION";
    throw error;
  }
  const config = getFacebookConfig(env);
  validateFacebookConfig(config);
  const startBody = new URLSearchParams({access_token:config.pageAccessToken,upload_phase:"start"});
  const started = await facebookRequest(encodeURIComponent(config.pageId)+"/video_stories", {
    method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:startBody
  }, env, "start_video_story");
  const videoId = String(started.video_id || "");
  if (!videoId) {
    const error = new Error("Facebook did not return a video Story upload session.");
    error.code = "FACEBOOK_STORY_VIDEO_ID_MISSING";
    throw error;
  }
  const uploadUrl = started.upload_url || ("https://rupload.facebook.com/video-upload/"+config.graphApiVersion+"/"+encodeURIComponent(videoId));
  const uploadResponse = await fetch(uploadUrl, {
    method:"POST",
    headers:{Authorization:"OAuth "+config.pageAccessToken,offset:"0",file_size:String(buffer.length),"Content-Type":"application/octet-stream"},
    body:buffer
  });
  let uploadResult = {};
  try { uploadResult = await uploadResponse.json(); } catch {}
  if (!uploadResponse.ok || uploadResult.error || uploadResult.success !== true) {
    const error = new Error("Facebook did not confirm receipt of the complete Story video.");
    error.code = "FACEBOOK_STORY_VIDEO_UPLOAD_FAILED";
    error.facebookHttpStatus = uploadResponse.status || null;
    error.facebookMessage = sanitizeFacebookErrorMessage(uploadResult.error?.message || uploadResult.message,config.pageAccessToken);
    throw error;
  }
  const finishBody = new URLSearchParams({access_token:config.pageAccessToken,video_id:videoId,upload_phase:"finish"});
  const finished = await facebookRequest(encodeURIComponent(config.pageId)+"/video_stories", {
    method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:finishBody
  }, env, "publish_video_story");
  if (finished.success !== true || !finished.post_id) {
    const error = new Error("Facebook did not confirm publication of the video Story.");
    error.code = "FACEBOOK_STORY_PUBLISH_UNCONFIRMED";
    error.facebookVideoId = videoId;
    throw error;
  }
  return {id:String(finished.post_id),videoId,success:true,filename:String(filename || "video")};
}

module.exports = {
  DEFAULT_GRAPH_API_VERSION,
  MAX_POST_LENGTH,
  getFacebookConfig,
  validateFacebookConfig,
  checkFacebookPage,
  getLatestFacebookPagePost,
  getRecentFacebookPagePosts,
  getFacebookPostCooldownMs,
  extractFacebookPostMessage,
  publishFacebookPagePost,
  publishFacebookPagePhotos,
  getFacebookPageReelStatus,
  publishFacebookPageReel,
  publishFacebookPageVideo,
  publishFacebookPagePhotoStory,
  publishFacebookPageVideoStory
};
