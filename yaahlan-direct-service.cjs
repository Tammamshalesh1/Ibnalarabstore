"use strict";

const INTERNAL_NAME = "yaahlan_diamonds_direct";
const SERVICE_ID = "yaahlan_diamonds_direct_v1";
const PROVIDER = "yaahlan_phone";

function buildYaahlanServiceEntry() {
  const privateService = {
    id: SERVICE_ID,
    internalName: INTERNAL_NAME,
    provider: PROVIDER,
    name: "ياأهلان",
    category: "ياأهلان",
    storeCategory: "ياأهلان",
    description: "شحن ماسات ياأهلان شات مباشرة عبر User ID.",
    imageUrl: "/yaahlan-official-icon.png",
    catalogVisible: true,
    packageQuantity: 10000,
    price: 1060,
    currency: "TRY",
    enabled: true,
    allowCustomAmount: false,
    minimumOrderAmount: 0,
    minQuantity: 1000,
    maxQuantity: 1000000000,
    serviceFee: 0,
    pricingMode: "fixed_quantity_rate",
    fulfillment: "manual",
    estimatedTime: "تنفيذ مباشر عبر الهاتف عند توفر رصيد حساب التاجر.",
    refundPolicy: "يُثبت الخصم بعد تأكيد نجاح التحويل من الهاتف؛ والنتيجة غير المؤكدة تبقى للمراجعة دون إعادة إرسال تلقائية."
  };
  const publicService = { ...privateService };
  delete publicService.internalName;
  return { id: SERVICE_ID, privateService, publicService };
}

function isInvalidYaahlanUserIdMessage(value) {
  const message = String(value || "").normalize("NFKC").toLowerCase()
    .replace(/[ًٌٍَُِّْـ]/g, "").replace(/[إأآ]/g, "ا")
    .replace(/[يى]/g, "ي").replace(/[\s،,:;.!؟?_-]+/g, " ").trim();
  return /(?:المعرف|معرف|الايدي|ايدي|اي دي|id|user id) (?:(?:التحويل|المستخدم|العميل) )?(?:غير صحيح|خاطئ|غير صالح|invalid|incorrect)|(?:user )?id is (?:invalid|incorrect)|(?:invalid|incorrect) (?:user )?id|user (?:not found|does not exist)|recipient (?:not found|does not exist)|لا يوجد مستخدم|مستخدم غير موجود|المستخدم غير موجود/.test(message);
}

function isYaahlanUserNotFoundMessage(value) {
  const message = String(value || "").normalize("NFKC").toLowerCase()
    .replace(/[\\s،,:;.!؟?_-]+/g, " ").trim();
  return /\\b(?:user(?: id)?|id|recipient) not found\\b|\\bnot found\\b/.test(message);
}

function validateYaahlanOrder({ quantity, target } = {}) {
  const parsedQuantity = Number(quantity);
  if (!Number.isSafeInteger(parsedQuantity) || parsedQuantity < 1000 || parsedQuantity > 1000000000) {
    throw new Error("كمية الماسات يجب أن تكون عدداً صحيحاً بين 1,000 و1,000,000,000.");
  }
  const userId = String(target ?? "").trim();
  if (!/^[A-Za-z0-9._-]{1,100}$/.test(userId)) {
    throw new Error("أدخل User ID صحيحاً باستخدام الحروف أو الأرقام أو النقطة أو الشرطة فقط.");
  }
  return { quantity: parsedQuantity, target: userId };
}

module.exports = { INTERNAL_NAME, SERVICE_ID, PROVIDER, buildYaahlanServiceEntry, validateYaahlanOrder, isInvalidYaahlanUserIdMessage, isYaahlanUserNotFoundMessage };
