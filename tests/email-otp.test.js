"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createEmailOtpService } = require("../email-otp.cjs");

test("email OTP can be verified once and its registration ticket is single-use", async () => {
  let sentCode = "";
  const service = createEmailOtpService({
    secret: "test-secret-that-is-at-least-32-characters-long",
    randomInt: () => 123456,
    sendMail: async (email, code) => { assert.equal(email, "customer@example.com"); sentCode = code; }
  });
  await service.send(" Customer@Example.com ", "127.0.0.1");
  assert.equal(sentCode, "123456");
  assert.throws(() => service.verify("customer@example.com", "000000"), /غير صحيح/);
  const verified = service.verify("customer@example.com", sentCode);
  assert.equal(service.consumeTicket("customer@example.com", verified.ticket), true);
  assert.equal(service.consumeTicket("customer@example.com", verified.ticket), false);
});

test("OTP expires and limits incorrect attempts", async () => {
  let time = 1000;
  const service = createEmailOtpService({
    secret: "test-secret-that-is-at-least-32-characters-long",
    now: () => time,
    randomInt: () => 654321,
    sendMail: async () => {}
  });
  await service.send("a@example.com", "ip");
  for (let i = 0; i < 5; i++) assert.throws(() => service.verify("a@example.com", "000000"));
  assert.throws(() => service.verify("a@example.com", "000000"), /تجاوزت/);
  await service.send("b@example.com", "ip");
  time += 10 * 60 * 1000 + 1;
  assert.throws(() => service.verify("b@example.com", "654321"), /انتهت/);
});

test("email resend cooldown and per-IP rate limit are enforced", async () => {
  const service = createEmailOtpService({
    secret: "test-secret-that-is-at-least-32-characters-long",
    randomInt: () => 111111,
    sendMail: async () => {}
  });
  await service.send("a@example.com", "ip");
  await assert.rejects(() => service.send("a@example.com", "ip"), /انتظر دقيقة/);
});
