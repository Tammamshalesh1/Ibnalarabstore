const test = require("node:test");
const assert = require("node:assert/strict");
const {
  SCHEDULE_HOURS,
  getCurrentScheduleSlot,
  getNextScheduleSlot,
  buildDailyFacebookPost,
  similarityScore,
  findSimilarFacebookPost
} = require("../facebook-auto-publisher.cjs");

test("publishing schedule uses the five agreed Istanbul hours", () => {
  assert.deepEqual(SCHEDULE_HOURS, [9, 12, 15, 18, 21]);
});

test("Istanbul schedule slot is detected at the exact scheduled hour", () => {
  assert.deepEqual(
    getCurrentScheduleSlot(new Date("2026-12-15T06:00:00.000Z")),
    { dateKey: "2026-12-15", hour: 9, slotIndex: 0, key: "2026-12-15-9" }
  );
  assert.equal(getCurrentScheduleSlot(new Date("2026-12-15T06:01:00.000Z")), null);
});

test("five daily slots create non-identical Arabic posts with store contact footer", () => {
  const posts = SCHEDULE_HOURS.map((_, slot) => buildDailyFacebookPost("2026-12-15", slot));
  assert.equal(new Set(posts).size, 5);
  for (const post of posts) {
    assert.match(post, /ابن العرب ستور/);
    assert.match(post, /https:\/\/ibnalarabstore-d92cf\.web\.app/);
    assert.match(post, /واتساب حصراً/);
    assert.match(post, /0536 630 38 97/);
    assert.match(post, /0554 588 99 06/);
  }
});

test("daily post content changes across dates", () => {
  assert.notEqual(buildDailyFacebookPost("2026-12-15", 0), buildDailyFacebookPost("2026-12-16", 0));
});

test("similarity check ignores repeated contact footer and detects copied body", () => {
  const first = buildDailyFacebookPost("2026-12-15", 0);
  const copied = first.replace("✨", "🚀");
  const result = findSimilarFacebookPost(copied, [{ message: first }]);
  assert.equal(result.duplicate, true);
  assert.ok(result.score >= 0.68);
});

test("different posts are not marked as duplicates merely because the footer is shared", () => {
  const first = buildDailyFacebookPost("2026-12-15", 0);
  const second = buildDailyFacebookPost("2026-12-15", 2);
  assert.equal(findSimilarFacebookPost(second, [{ message: first }]).duplicate, false);
});

test("similarity score is symmetric and bounded", () => {
  const a = "خدمات التطبيقات الرقمية والشحن";
  const b = "شحن التطبيقات الرقمية والخدمات";
  assert.equal(similarityScore(a, b), similarityScore(b, a));
  assert.ok(similarityScore(a, b) >= 0 && similarityScore(a, b) <= 1);
});

test("next preview slot uses Istanbul local time and advances to the next hour", () => {
  const next = getNextScheduleSlot(new Date("2026-12-15T06:30:00.000Z"));
  assert.equal(next.dateKey, "2026-12-15");
  assert.equal(next.hour, 12);
  assert.equal(next.slotIndex, 1);
  assert.equal(next.at.toISOString(), "2026-12-15T09:00:00.000Z");
});
