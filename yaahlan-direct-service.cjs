"use strict";

const INTERNAL_NAME = "yaahlan_diamonds_direct";
const SERVICE_ID = "yaahlan_diamonds_direct_v1";
const PROVIDER = "yaahlan_phone";
const QUANTITY_TIERS = Object.freeze([
  Object.freeze({ minQuantity: 1000, maxQuantity: 25999, unitPrice: "0.105" }),
  Object.freeze({ minQuantity: 26000, maxQuantity: 51999, unitPrice: "0.100961538461538461" }),
  Object.freeze({ minQuantity: 52000, maxQuantity: 267499, unitPrice: "0.098130841121495327" }),
  Object.freeze({ minQuantity: 267500, maxQuantity: 10000000, unitPrice: "0.097222222222222222" })
]);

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
    packageQuantity: 1,
    price: 0.105,
    quantityTiers: QUANTITY_TIERS.map(tier => ({ ...tier })),
    currency: "TRY",
    enabled: true,
    allowCustomAmount: false,
    minimumOrderAmount: 0,
    minQuantity: 1000,
    maxQuantity: 10000000,
    serviceFee: 0,
    pricingMode: "quantity_tiers",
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

function validateYaahlanOrder({ quantity, target } = {}) {
  const parsedQuantity = Number(quantity);
  if (!Number.isSafeInteger(parsedQuantity) || parsedQuantity < 1000 || parsedQuantity > 10000000) {
    throw new Error("كمية الماسات يجب أن تكون عدداً صحيحاً بين 1,000 و10,000,000.");
  }
  const userId = String(target ?? "").trim();
  if (!/^[A-Za-z0-9._-]{1,100}$/.test(userId)) {
    throw new Error("أدخل User ID صحيحاً باستخدام الحروف أو الأرقام أو النقطة أو الشرطة فقط.");
  }
  return { quantity: parsedQuantity, target: userId };
}

module.exports = { INTERNAL_NAME, SERVICE_ID, PROVIDER, buildYaahlanServiceEntry, validateYaahlanOrder, isInvalidYaahlanUserIdMessage };
