const { spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");

const MAX_INPUT_BYTES = 20 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 20 * 1024 * 1024;
// Normalization now runs outside the Telegram webhook request. Allow slower
// Render CPU instances more time, while using ultrafast encoding to avoid
// timing out on real phone-recorded videos.
const PROCESS_TIMEOUT_MS = 240 * 1000;

function buildFacebookReelFfmpegArgs(inputPath, outputPath) {
  return [
    "-hide_banner", "-loglevel", "error", "-y",
    "-i", inputPath,
    "-map", "0:v:0", "-map", "0:a?",
    "-vf", "scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280,setsar=1,fps=30",
    "-c:v", "libx264", "-preset", "ultrafast", "-threads", "2",
    "-profile:v", "high", "-level:v", "4.0",
    "-pix_fmt", "yuv420p", "-r", "30", "-vsync", "cfr",
    "-b:v", "2500k", "-maxrate", "3000k", "-bufsize", "6000k",
    "-c:a", "aac", "-b:a", "128k", "-ar", "48000", "-ac", "2",
    "-movflags", "+faststart",
    outputPath
  ];
}

async function normalizeFacebookReelVideo(buffer, filename, options = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0 || buffer.length > MAX_INPUT_BYTES) {
    const error = new Error("لا يمكن تصحيح الفيديو: الملف فارغ أو يتجاوز 20 ميغابايت.");
    error.code = "FACEBOOK_REEL_NORMALIZE_INVALID_INPUT";
    throw error;
  }

  let ffmpegPath = options.ffmpegPath;
  if (!ffmpegPath) {
    try { ffmpegPath = require("ffmpeg-static"); } catch {}
  }
  if (!ffmpegPath) {
    const error = new Error("أداة تصحيح الفيديو غير متوفرة على الخادم.");
    error.code = "FACEBOOK_REEL_FFMPEG_UNAVAILABLE";
    throw error;
  }

  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "facebook-reel-"));
  const inputPath = path.join(workDir, "source-" + crypto.randomUUID() + ".mp4");
  const outputPath = path.join(workDir, "reel-compatible.mp4");
  try {
    await fs.writeFile(inputPath, buffer, { flag: "wx" });
    const args = buildFacebookReelFfmpegArgs(inputPath, outputPath);
    await new Promise((resolve, reject) => {
      const child = spawn(ffmpegPath, args, { stdio: ["ignore", "ignore", "pipe"] });
      let stderr = "";
      let settled = false;
      const finish = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) reject(err);
        else resolve();
      };
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        const error = new Error("انتهت مهلة تصحيح الفيديو قبل اكتماله.");
        error.code = "FACEBOOK_REEL_NORMALIZE_TIMEOUT";
        finish(error);
      }, PROCESS_TIMEOUT_MS);
      child.stderr.on("data", chunk => { stderr = (stderr + chunk.toString()).slice(-2000); });
      child.on("error", err => {
        const error = new Error("تعذر تشغيل أداة تصحيح الفيديو.");
        error.code = "FACEBOOK_REEL_FFMPEG_FAILED";
        error.cause = err;
        finish(error);
      });
      child.on("close", code => {
        if (code === 0) return finish();
        const error = new Error("فشل تحويل الفيديو إلى صيغة Reel متوافقة.");
        error.code = "FACEBOOK_REEL_FFMPEG_FAILED";
        error.ffmpegExitCode = code;
        error.ffmpegDiagnostic = stderr.replace(/\\s+/g, " ").slice(0, 500);
        finish(error);
      });
    });

    const stat = await fs.stat(outputPath);
    if (!stat.size || stat.size > MAX_OUTPUT_BYTES) {
      const error = new Error("حجم الفيديو بعد التصحيح غير صالح أو يتجاوز 20 ميغابايت.");
      error.code = "FACEBOOK_REEL_NORMALIZE_OUTPUT_INVALID";
      throw error;
    }
    const normalizedBuffer = await fs.readFile(outputPath);
    return {
      buffer: normalizedBuffer,
      filename: (String(filename || "video").replace(/\\.[^.]+$/, "") || "video") + "-reel.mp4"
    };
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

module.exports = {
  MAX_INPUT_BYTES,
  MAX_OUTPUT_BYTES,
  buildFacebookReelFfmpegArgs,
  normalizeFacebookReelVideo
};
