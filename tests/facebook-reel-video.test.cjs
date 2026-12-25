const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const ffmpegPath = require("ffmpeg-static");
const {
  MAX_INPUT_BYTES,
  buildFacebookReelFfmpegArgs,
  normalizeFacebookReelVideo
} = require("../facebook-reel-video.cjs");

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", chunk => { stderr = (stderr + chunk.toString()).slice(-5000); });
    child.on("error", reject);
    child.on("close", code => code === 0 ? resolve(stderr) : reject(new Error("Command failed (" + code + "): " + stderr)));
  });
}

test("Reel normalization creates a fixed 9:16, 720p, 30fps H.264/AAC MP4 command", () => {
  const args = buildFacebookReelFfmpegArgs("/tmp/source.mp4", "/tmp/output.mp4");
  const joined = args.join(" ");
  assert.match(joined, /scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280,setsar=1,fps=30/);
  assert.match(joined, /libx264/);
  assert.match(joined, /-preset ultrafast/);
  assert.match(joined, /-threads 2/);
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

test("actual FFmpeg conversion handles a 40-second high-frame-rate phone video", { timeout: 300000 }, async () => {
  assert.ok(ffmpegPath, "ffmpeg-static binary must be installed");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "reel-normalize-test-"));
  const source = path.join(dir, "source.mp4");
  try {
    await run(ffmpegPath, [
      "-hide_banner", "-loglevel", "error", "-y",
      "-f", "lavfi", "-i", "testsrc=size=720x1624:rate=57",
      "-f", "lavfi", "-i", "sine=frequency=1000:sample_rate=44100",
      "-t", "40", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
      "-c:a", "aac", "-shortest", source
    ]);
    const original = await fs.readFile(source);
    const normalized = await normalizeFacebookReelVideo(original, "sample.mp4");
    assert.equal(normalized.filename, "sample-reel.mp4");
    assert.ok(normalized.buffer.length > 1000);
    const output = path.join(dir, normalized.filename);
    await fs.writeFile(output, normalized.buffer);
    const probe = await run(ffmpegPath, ["-hide_banner", "-i", output, "-f", "null", "-"]);
    assert.match(probe, /Video: h264/);
    assert.match(probe, /720x1280/);
    assert.match(probe, /30 fps/);
    assert.match(probe, /Audio: aac/);
    assert.match(probe, /48000 Hz|48 kHz/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});
