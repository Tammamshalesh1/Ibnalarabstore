const test = require("node:test");
const assert = require("node:assert/strict");
const {
  getFacebookConfig,
  validateFacebookConfig,
  checkFacebookPage,
  getLatestFacebookPagePost,
  getRecentFacebookPagePosts,
  getFacebookPostCooldownMs,
  extractFacebookPostMessage,
  publishFacebookPagePost,
  publishFacebookPagePhotos
} = require("../facebook-page.cjs");

const { publishFacebookPagePhotoStory, publishFacebookPageVideoStory } = require("../facebook-page.cjs");

const env = {
  FACEBOOK_PAGE_ID: "123456789",
  FACEBOOK_PAGE_ACCESS_TOKEN: "test-page-token",
  FACEBOOK_GRAPH_API_VERSION: "v27.0"
};

test("Facebook config is read from environment and never requires Firebase", () => {
  assert.deepEqual(getFacebookConfig(env), {
    pageId: "123456789",
    pageAccessToken: "test-page-token",
    graphApiVersion: "v27.0"
  });
});

test("missing credentials fail closed", () => {
  assert.throws(() => validateFacebookConfig(getFacebookConfig({})), { code: "FACEBOOK_NOT_CONFIGURED" });
});

test("invalid Graph API version is rejected", () => {
  assert.throws(() => validateFacebookConfig({
    pageId: "123",
    pageAccessToken: "token",
    graphApiVersion: "latest"
  }), { code: "FACEBOOK_INVALID_API_VERSION" });
});

test("page identity check confirms the configured page", async (t) => {
  const originalFetch = global.fetch;
  t.after(() => { global.fetch = originalFetch; });
  global.fetch = async (url) => {
    assert.match(String(url), /graph\.facebook\.com\/v27\.0\/123456789/);
    return { ok: true, json: async () => ({ id: "123456789", name: "Demo Page" }) };
  };
  assert.deepEqual(await checkFacebookPage(env), { id: "123456789", name: "Demo Page" });
});

test("Meta Graph API failures expose safe diagnostic fields without leaking access tokens", async (t) => {
  const originalFetch = global.fetch;
  t.after(() => { global.fetch = originalFetch; });
  global.fetch = async () => ({
    ok: false,
    status: 403,
    json: async () => ({
      error: {
        message: "Invalid OAuth access token: test-page-token; access_token=test-page-token",
        type: "OAuthException",
        code: 190,
        error_subcode: 463
      }
    })
  });
  await assert.rejects(checkFacebookPage(env), error => {
    assert.equal(error.code, "FACEBOOK_API_ERROR");
    assert.equal(error.facebookOperation, "page_identity");
    assert.equal(error.facebookHttpStatus, 403);
    assert.equal(error.facebookCode, 190);
    assert.equal(error.facebookSubcode, 463);
    assert.equal(error.facebookType, "OAuthException");
    assert.match(error.facebookMessage, /\[REDACTED\]/);
    assert.doesNotMatch(error.facebookMessage, /test-page-token/);
    assert.equal(error.message, "Facebook Graph API request failed.");
    return true;
  });
});

test("Facebook post command parsing preserves paragraph and line breaks", () => {
  const message = extractFacebookPostMessage(
    "/fbpost\nعنوان المنشور\n\nالفقرة الأولى\nالسطر الثاني\n\nواتساب: 0536 630 38 97"
  );
  assert.equal(message, "عنوان المنشور\n\nالفقرة الأولى\nالسطر الثاني\n\nواتساب: 0536 630 38 97");
});

test("Facebook post command parsing supports bot mentions and keeps internal spacing", () => {
  assert.equal(
    extractFacebookPostMessage("/fbpost@IbnAlArabStoreBot  عنوان  مع  مسافات\nسطر جديد"),
    "عنوان  مع  مسافات\nسطر جديد"
  );
  assert.equal(extractFacebookPostMessage("not a Facebook command"), "");
});

test("page publishing preserves multiline text in the Graph API message field", async (t) => {
  const originalFetch = global.fetch;
  t.after(() => { global.fetch = originalFetch; });
  const multiline = "عنوان\n\nفقرة أولى\nالسطر الثاني";
  global.fetch = async (_url, options) => {
    const body = new URLSearchParams(options.body);
    assert.equal(body.get("message"), multiline);
    return { ok: true, json: async () => ({ id: "123456789_988" }) };
  };
  assert.deepEqual(await publishFacebookPagePost({ message: multiline }, env), { id: "123456789_988" });
});

test("page publishing sends a text post to the Page feed", async (t) => {
  const originalFetch = global.fetch;
  t.after(() => { global.fetch = originalFetch; });
  global.fetch = async (url, options) => {
    assert.match(String(url), /graph\.facebook\.com\/v27\.0\/123456789\/feed$/);
    assert.equal(options.method, "POST");
    const body = new URLSearchParams(options.body);
    assert.equal(body.get("message"), "Test post");
    assert.equal(body.get("access_token"), "test-page-token");
    return { ok: true, json: async () => ({ id: "123456789_987" }) };
  };
  assert.deepEqual(await publishFacebookPagePost({ message: "Test post" }, env), { id: "123456789_987" });
});

test("single-photo publishing creates a Page feed post and returns the feed post ID", async (t) => {
  const originalFetch = global.fetch;
  t.after(() => { global.fetch = originalFetch; });
  const calls = [];
  global.fetch = async (url, options = {}) => {
    const target = String(url);
    calls.push({ target, options });
    if (target.endsWith("/123456789/photos")) {
      assert.equal(options.method, "POST");
      assert.ok(options.body instanceof FormData);
      assert.equal(options.body.get("published"), "false");
      assert.equal(options.body.get("caption"), null);
      return { ok: true, json: async () => ({ id: "uploaded-photo-1" }) };
    }
    if (target.endsWith("/123456789/feed")) {
      assert.equal(options.method, "POST");
      const body = new URLSearchParams(options.body);
      assert.equal(body.get("message"), "Category caption");
      assert.equal(body.get("attached_media[0]"), JSON.stringify({ media_fbid: "uploaded-photo-1" }));
      return { ok: true, json: async () => ({ id: "123456789_999" }) };
    }
    throw new Error("Unexpected Facebook request: " + target);
  };
  const result = await publishFacebookPagePhotos({
    photos: [{ buffer: Buffer.from("jpeg"), contentType: "image/jpeg", filename: "category.jpg" }],
    message: "Category caption"
  }, env);
  assert.deepEqual(result, { id: "123456789_999", photoIds: ["uploaded-photo-1"] });
  assert.equal(calls.length, 2);
});

test("publishing rejects non-HTTPS links before making a request", async () => {
  await assert.rejects(
    publishFacebookPagePost({ message: "Test", link: "http://example.com" }, env),
    { code: "FACEBOOK_INVALID_LINK" }
  );
});

test("latest published Page post timestamp is read without posting", async (t) => {
  const originalFetch = global.fetch;
  t.after(() => { global.fetch = originalFetch; });
  global.fetch = async (url, options) => {
    assert.match(String(url), /123456789\/published_posts\?/);
    assert.equal(options.method, undefined);
    return { ok: true, json: async () => ({ data: [{ created_time: "2026-12-15T10:00:00+0000" }] }) };
  };
  const latest = await getLatestFacebookPagePost(env);
  assert.equal(latest.createdTime, "2026-12-15T10:00:00+0000");
  assert.equal(latest.timestamp, Date.parse("2026-12-15T10:00:00+0000"));
});

test("empty published Page history is allowed", async (t) => {
  const originalFetch = global.fetch;
  t.after(() => { global.fetch = originalFetch; });
  global.fetch = async () => ({ ok: true, json: async () => ({ data: [] }) });
  assert.equal(await getLatestFacebookPagePost(env), null);
});

test("invalid published Page history fails closed", async (t) => {
  const originalFetch = global.fetch;
  t.after(() => { global.fetch = originalFetch; });
  global.fetch = async () => ({ ok: true, json: async () => ({ data: [{ created_time: "not-a-date" }] }) });
  await assert.rejects(getLatestFacebookPagePost(env), { code: "FACEBOOK_INVALID_POST_HISTORY" });
});

test("post cooldown has a safe default and a five-minute minimum", () => {
  assert.equal(getFacebookPostCooldownMs(undefined), 30 * 60 * 1000);
  assert.equal(getFacebookPostCooldownMs("1000"), 5 * 60 * 1000);
  assert.equal(getFacebookPostCooldownMs("3600000"), 60 * 60 * 1000);
  assert.equal(getFacebookPostCooldownMs("invalid"), 30 * 60 * 1000);
});

test("recent published Page history returns messages and timestamps for deduplication", async (t) => {
  const originalFetch = global.fetch;
  t.after(() => { global.fetch = originalFetch; });
  global.fetch = async (url) => {
    assert.match(String(url), /fields=id%2Cmessage%2Ccreated_time%2Cpermalink_url/);
    assert.match(String(url), /limit=100/);
    return {
      ok: true,
      json: async () => ({ data: [
        { id: "post-1", message: "Post one", created_time: "2026-12-15T10:00:00+0000", permalink_url: "https://www.facebook.com/permalink.php?story_fbid=post-1" },
        { id: "post-2", message: "Post two", created_time: "2026-12-15T07:00:00+0000" }
      ] })
    };
  };
  const history = await getRecentFacebookPagePosts(env);
  assert.equal(history.length, 2);
  assert.equal(history[0].id, "post-1");
  assert.equal(history[0].permalinkUrl, "https://www.facebook.com/permalink.php?story_fbid=post-1");
  assert.equal(history[0].message, "Post one");
  assert.equal(history[0].timestamp, Date.parse("2026-12-15T10:00:00+0000"));
});

test("recent published Page history fails closed when Meta returns malformed data", async (t) => {
  const originalFetch = global.fetch;
  t.after(() => { global.fetch = originalFetch; });
  global.fetch = async () => ({ ok: true, json: async () => ({ data: [{ message: "Missing timestamp" }] }) });
  await assert.rejects(getRecentFacebookPagePosts(env), { code: "FACEBOOK_INVALID_POST_HISTORY" });
});


const { publishFacebookPageReel } = require("../facebook-page.cjs");

test("Reel publishing waits for Meta processing and published status before returning success", async (t) => {
  const originalFetch = global.fetch;
  t.after(() => { global.fetch = originalFetch; });
  const calls = [];
  global.fetch = async (url, options = {}) => {
    const target = String(url);
    calls.push({ target, options });
    if (target.includes("/video_reels") && new URLSearchParams(options.body).get("upload_phase") === "start") {
      return { ok: true, json: async () => ({ video_id: "reel-123", upload_url: "https://rupload.facebook.com/upload/reel-123" }) };
    }
    if (target.includes("rupload.facebook.com")) {
      assert.equal(options.headers.offset, "0");
      assert.equal(options.headers.file_size, "4");
      return { ok: true, json: async () => ({ success: true }) };
    }
    if (target.includes("/video_reels") && new URLSearchParams(options.body).get("upload_phase") === "finish") {
      assert.equal(new URLSearchParams(options.body).get("video_state"), "PUBLISHED");
      return { ok: true, json: async () => ({ success: true }) };
    }
    if (target.includes("/reel-123?")) {
      return { ok: true, json: async () => ({ id: "reel-123", status: {
        video_status: "ready",
        processing_phase: { status: "complete" },
        publishing_phase: { status: "complete", publish_status: "published" }
      } }) };
    }
    throw new Error("Unexpected Facebook request: " + target);
  };
  const result = await publishFacebookPageReel(
    { buffer: Buffer.from("test"), message: "Caption", filename: "clip.mp4" },
    env,
    { pollIntervalMs: 0, maxPollAttempts: 2 }
  );
  assert.deepEqual(result, { id: "reel-123", success: true, published: true, filename: "clip.mp4" });
  assert.equal(calls.filter(call => call.target.includes("/reel-123?")).length, 1);
});

test("Reel publishing returns Meta processing failure details instead of false success", async (t) => {
  const originalFetch = global.fetch;
  t.after(() => { global.fetch = originalFetch; });
  global.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target.includes("/video_reels") && new URLSearchParams(options.body).get("upload_phase") === "start") {
      return { ok: true, json: async () => ({ video_id: "reel-bad", upload_url: "https://rupload.facebook.com/upload/reel-bad" }) };
    }
    if (target.includes("rupload.facebook.com")) return { ok: true, json: async () => ({ success: true }) };
    if (target.includes("/video_reels")) return { ok: true, json: async () => ({ success: true }) };
    if (target.includes("/reel-bad?")) return { ok: true, json: async () => ({ status: {
      video_status: "error",
      processing_phase: { status: "error", error: { message: "Unsupported video encoding" } },
      publishing_phase: { status: "error", publish_status: "error" }
    } }) };
    throw new Error("Unexpected Facebook request: " + target);
  };
  await assert.rejects(
    publishFacebookPageReel({ buffer: Buffer.from("test") }, env, { pollIntervalMs: 0, maxPollAttempts: 1 }),
    error => {
      assert.equal(error.code, "FACEBOOK_REEL_PROCESSING_FAILED");
      assert.equal(error.facebookVideoStatus, "error");
      assert.equal(error.facebookProcessingStatus, "error");
      assert.match(error.facebookProcessingError, /Unsupported video encoding/);
      return true;
    }
  );
});

test("Reel publishing times out without claiming success while Meta is still processing", async (t) => {
  const originalFetch = global.fetch;
  t.after(() => { global.fetch = originalFetch; });
  global.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target.includes("/video_reels") && new URLSearchParams(options.body).get("upload_phase") === "start") {
      return { ok: true, json: async () => ({ video_id: "reel-pending", upload_url: "https://rupload.facebook.com/upload/reel-pending" }) };
    }
    if (target.includes("rupload.facebook.com")) return { ok: true, json: async () => ({ success: true }) };
    if (target.includes("/video_reels")) return { ok: true, json: async () => ({ success: true }) };
    if (target.includes("/reel-pending?")) return { ok: true, json: async () => ({ status: {
      video_status: "processing",
      processing_phase: { status: "in_progress" },
      publishing_phase: { status: "not_started", publish_status: "not_published" }
    } }) };
    throw new Error("Unexpected Facebook request: " + target);
  };
  await assert.rejects(
    publishFacebookPageReel({ buffer: Buffer.from("test") }, env, { pollIntervalMs: 0, maxPollAttempts: 1 }),
    { code: "FACEBOOK_REEL_PROCESSING_TIMEOUT" }
  );
});


test("Reel processing failure preserves the video ID and all Meta phase diagnostics", async (t) => {
  const originalFetch = global.fetch;
  t.after(() => { global.fetch = originalFetch; });
  global.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target.includes("/video_reels") && new URLSearchParams(options.body).get("upload_phase") === "start") {
      return { ok: true, json: async () => ({ video_id: "reel-diagnostic-456", upload_url: "https://rupload.facebook.com/upload/reel-diagnostic-456" }) };
    }
    if (target.includes("rupload.facebook.com")) return { ok: true, json: async () => ({ success: true }) };
    if (target.includes("/video_reels")) return { ok: true, json: async () => ({ success: true }) };
    if (target.includes("/reel-diagnostic-456?")) return { ok: true, json: async () => ({ status: {
      video_status: "error",
      processing_progress: 100,
      uploading_phase: { status: "complete" },
      processing_phase: { status: "complete", errors: [{ message: "Video format rejected" }] },
      publishing_phase: { status: "not_started", publish_status: "not_published" }
    } }) };
    throw new Error("Unexpected Facebook request: " + target);
  };
  await assert.rejects(
    publishFacebookPageReel({ buffer: Buffer.from("test") }, env, { pollIntervalMs: 0, maxPollAttempts: 1 }),
    error => {
      assert.equal(error.code, "FACEBOOK_REEL_PROCESSING_FAILED");
      assert.equal(error.facebookVideoId, "reel-diagnostic-456");
      assert.equal(error.facebookUploadingStatus, "complete");
      assert.equal(error.facebookProcessingStatus, "complete");
      assert.equal(error.facebookPublishingStatus, "not_published");
      assert.match(error.facebookProcessingError, /Video format rejected/);
      assert.match(error.facebookStatusSnapshot, /reel-diagnostic-456|video_status/);
      return true;
    }
  );
});

test("photo Story stages an unpublished photo then publishes it through photo_stories", async (t) => {
  const originalFetch = global.fetch;
  t.after(() => { global.fetch = originalFetch; });
  const calls = [];
  global.fetch = async (url, options = {}) => {
    const target = String(url); calls.push({target,options});
    if (target.endsWith("/123456789/photos")) {
      assert.equal(options.method,"POST");
      assert.ok(options.body instanceof FormData);
      assert.equal(options.body.get("published"),"false");
      return {ok:true,json:async()=>({id:"staged-photo-1"})};
    }
    if (target.endsWith("/123456789/photo_stories")) {
      const body = new URLSearchParams(options.body);
      assert.equal(body.get("photo_id"),"staged-photo-1");
      return {ok:true,json:async()=>({success:true,post_id:"story-post-1"})};
    }
    throw new Error("Unexpected request "+target);
  };
  const png=Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,1]);
  assert.deepEqual(await publishFacebookPagePhotoStory({buffer:png,filename:"story.png"},env),{
    id:"story-post-1",photoId:"staged-photo-1",success:true
  });
  assert.equal(calls.length,2);
});

test("photo Story refuses invalid media before contacting Meta", async () => {
  await assert.rejects(publishFacebookPagePhotoStory({buffer:Buffer.from("not-image")},env),{
    code:"FACEBOOK_INVALID_STORY_PHOTO_TYPE"
  });
});

test("video Story uses start, upload and finish and requires Meta post ID", async (t) => {
  const originalFetch = global.fetch;
  t.after(() => { global.fetch = originalFetch; });
  const calls=[];
  global.fetch=async(url,options={})=>{
    const target=String(url); calls.push({target,options});
    if(target.endsWith("/123456789/video_stories")){
      const body=new URLSearchParams(options.body);
      if(body.get("upload_phase")==="start") return {ok:true,json:async()=>({video_id:"story-video-1",upload_url:"https://rupload.facebook.com/story-video-1"})};
      assert.equal(body.get("upload_phase"),"finish");
      assert.equal(body.get("video_id"),"story-video-1");
      return {ok:true,json:async()=>({success:true,post_id:"video-story-post-1"})};
    }
    if(target==="https://rupload.facebook.com/story-video-1"){
      assert.equal(options.headers.offset,"0");
      assert.equal(options.headers.file_size,"4");
      return {ok:true,json:async()=>({success:true})};
    }
    throw new Error("Unexpected request "+target);
  };
  assert.deepEqual(await publishFacebookPageVideoStory({buffer:Buffer.from("clip"),filename:"clip.mp4",durationSeconds:30},env),{
    id:"video-story-post-1",videoId:"story-video-1",success:true,filename:"clip.mp4"
  });
  assert.equal(calls.length,3);
});

test("video Story rejects missing or over-60-second duration before contacting Meta", async () => {
  await assert.rejects(publishFacebookPageVideoStory({buffer:Buffer.from("clip")},env),{
    code:"FACEBOOK_INVALID_STORY_VIDEO_DURATION"
  });
  await assert.rejects(publishFacebookPageVideoStory({buffer:Buffer.from("clip"),durationSeconds:61},env),{
    code:"FACEBOOK_INVALID_STORY_VIDEO_DURATION"
  });
});
