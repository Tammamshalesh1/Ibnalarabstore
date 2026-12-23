const test = require("node:test");
const assert = require("node:assert/strict");
const {
  MAX_INPUT_BYTES,
  buildFacebookReelFfmpegArgs,
  normalizeFacebookReelVideo
} = require("../facebook-reel-video.cjs");

test("Reel normalization creates a fixed 9:16, 720p, 30fps H.264/AAC MP4 command", () => {
  const args = buildFacebookReelFfmpegArgs("/tmp/source.mp4", "/tmp/output.mp4");
  const joined = args.join(" ");
  assert.match(joined, /scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280,setsar=1,fps=30/);
  assert.match(joined, /libx264/);
  assert.match(joined, /yuv420p/);
  assert.match(joined, /-r 30/);
  assert.match(joined, /-c:a aac/);
  assert.match(joined, /-ar 48000/);
  assert.match(joined, /-movflags \+faststart/);
  assert.equal(args.at(-1), "/tmp/output.mp4");
});

test("Reel normalization rejects empty and oversized input before invoking ffmpeg", async () => {
  await assert.rejects(normalizeFacebookReelVideo(Buffer.alloc(0), "clip.mp4"), {
    code: "FACEBOOK_REEL_NORMALIZE_INVALID_INPUT"
  });
  await assert.rejects(normalizeFacebookReelVideo(Buffer.alloc(MAX_INPUT_BYTES + 1), "clip.mp4"), {
    code: "FACEBOOK_REEL_NORMALIZE_INVALID_INPUT"
  });
});
