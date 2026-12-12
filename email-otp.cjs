"use strict";

const crypto = require("node:crypto");

function createEmailOtpService(options = {}) {
  const secret = String(options.secret || "");
  const sendMail = options.sendMail;
  const now = options.now || Date.now;
  const randomInt = options.randomInt || crypto.randomInt;
  if (secret.length < 32) throw new Error("Email OTP secret must be at least 32 characters.");
  if (typeof sendMail !== "function") throw new Error("Email OTP mail sender is required.");

  const codes = new Map();
  const tickets = new Map();
  const sendLimits = new Map();
  const ipLimits = new Map();
  const CODE_TTL_MS = 10 * 60 * 1000;
  const TICKET_TTL_MS = 10 * 60 * 1000;
  const RESEND_MS = 60 * 1000;

  function normalizeEmail(value) {
    return String(value || "").trim().toLowerCase();
  }
  function digest(email, code) {
    return crypto.createHmac("sha256", secret).update(email + ":" + code).digest();
  }
  function sameDigest(a, b) {
    return Buffer.isBuffer(a) && Buffer.isBuffer(b) && a.length === b.length && crypto.timingSafeEqual(a, b);
  }
  function prune() {
    const time = now();
    for (const [key, item] of codes) if (item.expiresAt <= time) codes.delete(key);
    for (const [key, item] of tickets) if (item.expiresAt <= time) tickets.delete(key);
    for (const [key, until] of sendLimits) if (until <= time) sendLimits.delete(key);
    for (const [key, item] of ipLimits) if (item.resetAt <= time) ipLimits.delete(key);
  }

  return {
    async send(emailValue, ip = "unknown") {
      prune();
      const email = normalizeEmail(emailValue);
      if (!/^[^\s@]{1,64}@[^\s@.]+(?:\.[^\s@.]+)+$/.test(email) || email.length > 254) {
        const error = new Error("أدخل بريداً إلكترونياً صحيحاً.");
        error.statusCode = 400;
        throw error;
      }
      const time = now();
      const previous = sendLimits.get(email) || 0;
      if (previous > time) {
        const error = new Error("انتظر دقيقة قبل طلب رمز جديد.");
        error.statusCode = 429;
        throw error;
      }
      const ipKey = String(ip || "unknown").slice(0, 100);
      const ipState = ipLimits.get(ipKey) || { count: 0, resetAt: time + 60 * 60 * 1000 };
      if (ipState.count >= 50) {
        const error = new Error("تجاوزت عدد محاولات إرسال الرموز. حاول لاحقاً.");
        error.statusCode = 429;
        throw error;
      }
      const code = String(randomInt(0, 1000000)).padStart(6, "0");
      const entry = { hash: digest(email, code), expiresAt: time + CODE_TTL_MS, attempts: 0 };
      codes.set(email, entry);
      sendLimits.set(email, time + RESEND_MS);
      ipState.count += 1;
      ipLimits.set(ipKey, ipState);
      try {
        await sendMail(email, code);
      } catch (cause) {
        if (codes.get(email) === entry) codes.delete(email);
        sendLimits.delete(email);
        const error = new Error("تعذر إرسال رمز التحقق حالياً. حاول بعد قليل.");
        error.statusCode = 503;
        error.cause = cause;
        throw error;
      }
      return { expiresInSeconds: CODE_TTL_MS / 1000, resendAfterSeconds: RESEND_MS / 1000 };
    },

    verify(emailValue, codeValue) {
      prune();
      const email = normalizeEmail(emailValue);
      const code = String(codeValue || "").trim();
      const entry = codes.get(email);
      if (!entry || !/^\d{6}$/.test(code) || entry.expiresAt <= now()) {
        const error = new Error("رمز التحقق غير صحيح أو انتهت صلاحيته.");
        error.statusCode = 400;
        throw error;
      }
      entry.attempts += 1;
      if (entry.attempts > 5) {
        codes.delete(email);
        const error = new Error("تجاوزت عدد المحاولات. اطلب رمزاً جديداً.");
        error.statusCode = 429;
        throw error;
      }
      if (!sameDigest(entry.hash, digest(email, code))) {
        const error = new Error("رمز التحقق غير صحيح أو انتهت صلاحيته.");
        error.statusCode = 400;
        throw error;
      }
      codes.delete(email);
      const ticket = crypto.randomBytes(32).toString("base64url");
      tickets.set(ticket, { email, expiresAt: now() + TICKET_TTL_MS });
      return { ticket, expiresInSeconds: TICKET_TTL_MS / 1000 };
    },

    consumeTicket(emailValue, ticketValue) {
      prune();
      const email = normalizeEmail(emailValue);
      const ticket = String(ticketValue || "");
      const entry = tickets.get(ticket);
      if (!entry || entry.email !== email || entry.expiresAt <= now()) return false;
      tickets.delete(ticket);
      return true;
    }
  };
}

module.exports = { createEmailOtpService };
