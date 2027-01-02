"use strict";

const crypto = require("crypto");
const zlib = require("zlib");
const { createAccessToken, verifyAccessToken, hashRefreshToken, createOpaqueToken, safeEqualString } = require("./yaahlan-phone-auth.cjs");
const { SERVICE_ID, PROVIDER, buildYaahlanServiceEntry, validateYaahlanOrder, isYaahlanUserNotFoundMessage } = require("./yaahlan-direct-service.cjs");

function createYaahlanPhoneOrderHandler(deps) {
  const { db, admin, pricingCorePromise, decimalMathPromise, planWalletReservation, convertWalletCurrencyAmount, sendEventNotification, escapeHtml } = deps;

  return async function createYaahlanPhoneOrder(req, res, uid, requestId) {
    try {
      if (!db) return res.status(503).json({ ok: false, error: "خدمة الطلبات غير متاحة حالياً." });
      const { quantity, target } = validateYaahlanOrder(req.body || {});
      const service = buildYaahlanServiceEntry(req.yaahlanServiceSettings || {}).privateService;
      const { calculateOrderPricing } = await pricingCorePromise;
      const { decimalCompare, decimalAddToNumberAtLeast, decimalDivideToScale } = await decimalMathPromise;
      const pricing = calculateOrderPricing({ service, profile: {}, serviceId: SERVICE_ID, quantity });
      const currency = "TRY";
      const orderRef = db.collection("orders").doc(requestId);
      const queueRef = db.collection("phoneTopupQueue").doc(requestId);

      const prepared = await db.runTransaction(async tx => {
        const existingSnap = await tx.get(orderRef);
        if (existingSnap.exists) {
          const existing = existingSnap.data();
          if (String(existing.userId) !== uid) throw new Error("هذا المعرّف مرتبط بحساب آخر.");
          if (existing.serviceId !== SERVICE_ID || existing.executionChannel !== PROVIDER ||
              Number(existing.quantity) !== quantity || String(existing.target || "") !== target) {
            throw new Error("معرّف الطلب مستخدم لعملية مختلفة.");
          }
          return { existing: true, status: existing.status, phoneExecutionStatus: existing.phoneExecutionStatus || "queued" };
        }
        if (req.yaahlanServiceSettings?.enabled === false) {
          const error = new Error("خدمة يا أهلاً متوقفة حالياً من إدارة الكتالوجات.");
          error.statusCode = 409;
          throw error;
        }

        const userRef = db.collection("users").doc(uid);
        const walletRef = db.collection("wallets").doc(uid);
        const counterRef = db.collection("counters").doc("orders");
        const [userSnap, walletSnap, counterSnap] = await Promise.all([
          tx.get(userRef), tx.get(walletRef), tx.get(counterRef)
        ]);
        if (!userSnap.exists || !walletSnap.exists) throw new Error("بيانات العميل أو المحفظة غير مكتملة.");
        const user = userSnap.data();
        const wallet = walletSnap.data();
        let paymentCurrency = currency;
        let paymentTotal = pricing.total;
        let rates = null;
        const walletType = wallet.walletType || "prepaid";

        if (walletType === "prepaid") {
          const currentReserved = Number(wallet.reservedBalances?.[currency] || 0);
          const available = Number(wallet.balances?.[currency] || 0) - currentReserved;
          if (!Number.isFinite(available) || available < 0) throw new Error("بيانات رصيد المحفظة غير سليمة.");
          if (decimalCompare(wallet.balances?.[currency] || 0, decimalAddToNumberAtLeast(currentReserved, pricing.totalExact)) < 0) {
            const ratesSnap = await tx.get(db.collection("settings").doc("exchangeRates"));
            rates = ratesSnap.exists ? ratesSnap.data() : null;
            if (!rates || Number(rates.usdToTry) <= 0 || Number(rates.usdToSyp) <= 0) {
              throw new Error("رصيدك بالليرة غير كافٍ وأسعار الصرف غير مضبوطة للدفع بعملة أخرى.");
            }
            const alternatives = (await Promise.all(["USD", "SYP"].map(async code => ({
              code,
              amount: await convertWalletCurrencyAmount(pricing.totalExact, currency, code, rates)
            })))).filter(item => item.amount !== null &&
              decimalCompare(wallet.balances?.[item.code] || 0,
                decimalAddToNumberAtLeast(wallet.reservedBalances?.[item.code] || 0, item.amount)) >= 0);
            if (!alternatives.length) throw new Error("رصيدك المتاح غير كافٍ بالليرة أو العملات البديلة.");
            paymentCurrency = alternatives[0].code;
            paymentTotal = Number(alternatives[0].amount);
          }
        } else if (walletType === "postpaid") {
          const limitCurrency = String(wallet.creditLimitCurrency || "TRY");
          if (limitCurrency !== currency) {
            const ratesSnap = await tx.get(db.collection("settings").doc("exchangeRates"));
            rates = ratesSnap.exists ? ratesSnap.data() : null;
            if (!rates || Number(rates.usdToTry) <= 0 || Number(rates.usdToSyp) <= 0) {
              throw new Error("أسعار الصرف غير مضبوطة للتحويل إلى عملة الحد الائتماني.");
            }
            const converted = await convertWalletCurrencyAmount(pricing.totalExact, currency, limitCurrency, rates);
            if (converted === null) throw new Error("تعذر تحويل الطلب إلى عملة الحد الائتماني.");
            paymentCurrency = limitCurrency;
            paymentTotal = converted;
          }
        } else throw new Error("نوع المحفظة غير معروف.");

        const reservation = planWalletReservation(wallet, paymentCurrency, paymentTotal);
        const paymentTotalExact = paymentCurrency === currency ? pricing.totalExact : String(paymentTotal);
        const paymentUnitPriceExact = paymentCurrency === currency
          ? pricing.unitPriceExact
          : decimalDivideToScale(paymentTotalExact, quantity, 36);
        const paymentFactor = paymentTotal / pricing.total;
        const displayId = (counterSnap.exists ? Number(counterSnap.data().value) : 499) + 1;
        const createdAt = admin.firestore.Timestamp.now();

        tx.update(walletRef, {
          reservedBalances: reservation.reservedBalances,
          lastReservationOrderId: requestId,
          updatedAt: admin.firestore.FieldValue.serverTimestamp()
        });
        tx.set(counterRef, { value: displayId, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
        tx.set(db.collection("counterMetadata").doc("orders"), {
          lastDocumentId: requestId,
          updatedAt: admin.firestore.FieldValue.serverTimestamp()
        });
        tx.create(orderRef, {
          displayId,
          userId: uid,
          customerEmail: String(user.email || "").slice(0, 254),
          customerName: String(user.displayName || user.customerName || "").slice(0, 160),
          serviceId: SERVICE_ID,
          serviceName: service.name,
          target,
          quantity,
          packageQuantity: service.packageQuantity,
          unitPrice: Number(paymentUnitPriceExact),
          unitPriceExact: paymentUnitPriceExact,
          serviceFee: 0,
          serviceFeeExact: "0",
          amount: paymentTotal,
          amountExact: paymentTotalExact,
          reservedAmount: paymentTotal,
          reservedAmountExact: paymentTotalExact,
          serviceAmount: pricing.total,
          serviceAmountExact: pricing.totalExact,
          serviceCurrency: currency,
          exchangeRate: paymentFactor,
          reservationStatus: "held",
          fulfillment: "manual",
          executionChannel: PROVIDER,
          phoneExecutionStatus: "queued",
          phoneExecutionAttempts: 0,
          currency: paymentCurrency,
          status: "processing",
          estimatedTime: service.estimatedTime,
          refundPolicy: service.refundPolicy,
          createdAt: createdAt,
          updatedAt: admin.firestore.FieldValue.serverTimestamp()
        });
        tx.create(queueRef, {
          orderId: requestId,
          serviceId: SERVICE_ID,
          userId: uid,
          targetUserId: target,
          diamonds: quantity,
          serviceAmountExact: pricing.totalExact,
          currency,
          status: "queued",
          attempts: 0,
          createdAt,
          updatedAt: admin.firestore.FieldValue.serverTimestamp()
        });
        return {
          existing: false, displayId, target, quantity, serviceName: service.name,
          customerName: String(user.displayName || user.customerName || user.email || uid),
          amount: paymentTotal, amountExact: paymentTotalExact, currency: paymentCurrency, phoneExecutionStatus: "queued",
          createdAt: createdAt.toDate().toISOString()
        };
      });

      if (prepared.existing) {
        return res.status(200).json({
          ok: true, duplicate: true, orderId: requestId, status: prepared.status,
          executionChannel: PROVIDER, phoneExecutionStatus: prepared.phoneExecutionStatus
        });
      }
      try {
        await sendEventNotification("yaahlan-phone-order-" + requestId,
          "📦 <b>طلب ياأهلان جديد</b>\nرقم الطلب: <b>" + escapeHtml(prepared.displayId) +
          "</b>\nالعميل: " + escapeHtml(prepared.customerName) +
          "\nUser ID: <b>" + escapeHtml(prepared.target) + "</b>" +
          "\nالماسات: <b>" + Number(prepared.quantity).toLocaleString("en-US") + "</b>" +
          "\nالقيمة: <b>" + escapeHtml(prepared.amountExact) + " " + escapeHtml(prepared.currency) + "</b>" +
          "\nالتنفيذ: طابور الهاتف المباشر");
      } catch (err) {
        console.warn("Yaahlan phone order notification failed:", err.code || err.message);
      }
      return res.status(200).json({
        ok: true, orderId: requestId, status: "processing",
        executionChannel: PROVIDER, phoneExecutionStatus: "queued"
      });
    } catch (err) {
      const message = String(err.message || "تعذر إنشاء طلب ياأهلان.");
      const validation = /كمية الماسات|User ID|غير مكتملة|غير سليمة|رصيدك|أسعار الصرف|عملة|محفظة|معرّف مرتبط|معرّف الطلب/.test(message);
      console.error("Yaahlan direct phone order failed:", err.code || err.name || "Error", message.slice(0, 180));
      const statusCode = Number(err.statusCode) || (validation ? 400 : 503);
      return res.status(statusCode).json({
        ok: false,
        error: message.slice(0, 220)
      });
    }
  };
}


function registerYaahlanPhoneAgentRoutes(app, deps) {
  const { db, admin, planOrderSettlement, istanbulDayKey, enqueueYaahlanPushInTransaction, requireStoreCustomer, requireStoreAdmin, sendEventNotification, sendGameMonitorReportDocument } = deps;

  const ACCESS_TOKEN_TTL_SECONDS = 60 * 60;
  const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

  function makeDeviceTokenPair(deviceId) {
    const secret = String(process.env.YAAHLAN_PHONE_AGENT_JWT_SECRET || "");
    const sessionId = crypto.randomUUID();
    const refreshToken = createOpaqueToken(48);
    const now = Date.now();
    const access = createAccessToken({
      deviceId, sessionId, secret, nowMs: now, ttlSeconds: ACCESS_TOKEN_TTL_SECONDS
    });
    return {
      accessToken: access.token,
      refreshToken,
      tokenType: "Bearer",
      expiresIn: ACCESS_TOKEN_TTL_SECONDS,
      accessTokenExpiresAt: access.expiresAt,
      refreshTokenExpiresAt: now + REFRESH_TOKEN_TTL_MS,
      sessionId
    };
  }

  function requireAgent(req, res, next) {
    const supplied = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    if (!db) return res.status(503).json({ ok: false, error: "Firebase Admin is unavailable." });
    res.setHeader("Cache-Control", "no-store");

    // Temporary migration path for already-installed agents. Disable with
    // YAAHLAN_PHONE_AGENT_LEGACY_TOKEN_ENABLED=false after the new APK is paired.
    const legacy = String(process.env.YAAHLAN_PHONE_AGENT_TOKEN || "");
    if (process.env.YAAHLAN_PHONE_AGENT_LEGACY_TOKEN_ENABLED !== "false" &&
        legacy.length >= 32 && safeEqualString(supplied, legacy)) {
      req.phoneAgent = { deviceId: "legacy", legacy: true };
      return next();
    }

    const secret = String(process.env.YAAHLAN_PHONE_AGENT_JWT_SECRET || "");
    if (secret.length < 32) {
      const bootstrapConfigured = process.env.YAAHLAN_PHONE_AGENT_LEGACY_TOKEN_ENABLED !== "false" && legacy.length >= 32;
      return res.status(bootstrapConfigured ? 401 : 503).json({
        ok: false,
        error: bootstrapConfigured ? "Unauthorized phone agent." : "Phone-agent token signing is not configured."
      });
    }
    const claims = verifyAccessToken(supplied, secret);
    if (!claims) return res.status(401).json({ ok: false, error: "Unauthorized or expired phone-agent token." });

    return db.collection("phoneAgentDevices").doc(claims.sub).get().then(snapshot => {
      const device = snapshot.exists ? snapshot.data() : null;
      if (!device || device.active !== true || device.sessionId !== claims.sid) {
        return res.status(401).json({ ok: false, error: "Phone-agent device is revoked or its session has changed." });
      }
      req.phoneAgent = claims;
      return next();
    }).catch(error => {
      console.error("Phone-agent device validation failed:", error.code || error.name || "Error");
      return res.status(503).json({ ok: false, error: "Unable to validate phone-agent device." });
    });
  }

  app.post("/api/phone-agent/auth/exchange", async (req, res) => {
    if (!db) return res.status(503).json({ ok: false, error: "Firebase Admin is unavailable." });
    const bootstrap = String(process.env.YAAHLAN_PHONE_AGENT_TOKEN || "");
    const supplied = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    const secret = String(process.env.YAAHLAN_PHONE_AGENT_JWT_SECRET || "");
    if (bootstrap.length < 32 || !safeEqualString(supplied, bootstrap)) {
      return res.status(401).json({ ok: false, error: "Invalid pairing credential." });
    }
    if (secret.length < 32) {
      return res.status(503).json({ ok: false, error: "Phone-agent token signing is not configured." });
    }
    const deviceId = String(req.body?.deviceId || "");
    if (!/^[0-9a-f-]{36}$/i.test(deviceId)) {
      return res.status(400).json({ ok: false, error: "Invalid device ID." });
    }
    const deviceName = String(req.body?.deviceName || "Yaahlan Android agent")
      .replace(/[\u0000-\u001F\u007F]/g, " ").trim().slice(0, 80);
    const pair = makeDeviceTokenPair(deviceId);
    const deviceRef = db.collection("phoneAgentDevices").doc(deviceId);
    try {
      await db.runTransaction(async tx => {
        tx.set(deviceRef, {
          deviceId,
          deviceName,
          active: true,
          sessionId: pair.sessionId,
          refreshTokenHash: hashRefreshToken(pair.refreshToken),
          refreshExpiresAtMs: pair.refreshTokenExpiresAt,
          accessTokenExpiresAt: pair.accessTokenExpiresAt,
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
          lastSeenAt: admin.firestore.FieldValue.serverTimestamp()
        });
      });
      const { sessionId, ...publicPair } = pair;
      return res.status(200).json({ ok: true, deviceId, ...publicPair });
    } catch (error) {
      const message = String(error.message || "");
      return res.status(message.includes("هاتف وسيط آخر") ? 409 : 503).json({
        ok: false,
        error: message.slice(0, 180) || "تعذر ربط جهاز الوسيط."
      });
    }
  });

  app.post("/api/phone-agent/auth/refresh", async (req, res) => {
    if (!db) return res.status(503).json({ ok: false, error: "Firebase Admin is unavailable." });
    const secret = String(process.env.YAAHLAN_PHONE_AGENT_JWT_SECRET || "");
    if (secret.length < 32) return res.status(503).json({ ok: false, error: "Phone-agent token signing is not configured." });
    const deviceId = String(req.body?.deviceId || "");
    const refreshToken = String(req.body?.refreshToken || "");
    if (!/^[0-9a-f-]{36}$/i.test(deviceId) || refreshToken.length < 48 || refreshToken.length > 256) {
      return res.status(400).json({ ok: false, error: "Invalid refresh credentials." });
    }
    const deviceRef = db.collection("phoneAgentDevices").doc(deviceId);
    const pair = makeDeviceTokenPair(deviceId);
    try {
      await db.runTransaction(async tx => {
        const snapshot = await tx.get(deviceRef);
        const device = snapshot.exists ? snapshot.data() : null;
        if (!device || device.active !== true ||
            Number(device.refreshExpiresAtMs || 0) <= Date.now() ||
            !safeEqualString(String(device.refreshTokenHash || ""), hashRefreshToken(refreshToken))) {
          throw new Error("Refresh token is invalid, expired, or revoked.");
        }
        tx.update(deviceRef, {
          sessionId: pair.sessionId,
          refreshTokenHash: hashRefreshToken(pair.refreshToken),
          refreshExpiresAtMs: pair.refreshTokenExpiresAt,
          accessTokenExpiresAt: pair.accessTokenExpiresAt,
          lastSeenAt: admin.firestore.FieldValue.serverTimestamp(),
          updatedAt: admin.firestore.FieldValue.serverTimestamp()
        });
      });
      const { sessionId, ...publicPair } = pair;
      return res.status(200).json({ ok: true, deviceId, ...publicPair });
    } catch (error) {
      const message = String(error.message || "");
      const unauthorized = message.includes("Refresh token is invalid");
      return res.status(unauthorized ? 401 : 503).json({
        ok: false,
        error: unauthorized ? message : "تعذر تجديد رمز اتصال الجهاز."
      });
    }
  });

  app.post("/api/phone-agent/auth/revoke", requireAgent, async (req, res) => {
    if (!req.phoneAgent || req.phoneAgent.legacy) {
      return res.status(403).json({ ok: false, error: "This operation requires a paired device session." });
    }
    const deviceId = req.phoneAgent.sub;
    const deviceRef = db.collection("phoneAgentDevices").doc(deviceId);
    try {
      await db.runTransaction(async tx => {
        const deviceSnap = await tx.get(deviceRef);
        if (!deviceSnap.exists || deviceSnap.get("sessionId") !== req.phoneAgent.sid) {
          throw new Error("Device session has already changed.");
        }
        tx.update(deviceRef, {
          active: false,
          refreshTokenHash: null,
          revokedAt: admin.firestore.FieldValue.serverTimestamp(),
          updatedAt: admin.firestore.FieldValue.serverTimestamp()
        });
      });
      return res.status(200).json({ ok: true, revoked: true });
    } catch (error) {
      return res.status(409).json({ ok: false, error: String(error.message || "تعذر إلغاء الجهاز.").slice(0, 160) });
    }
  });

  if (typeof requireStoreAdmin === "function") {
    app.post("/api/phone-agent/auth/admin/revoke/:deviceId", requireStoreAdmin, async (req, res) => {
      if (!db) return res.status(503).json({ ok: false, error: "Firebase Admin is unavailable." });
      const deviceId = String(req.params?.deviceId || "");
      if (!/^[0-9a-f-]{36}$/i.test(deviceId)) {
        return res.status(400).json({ ok: false, error: "Invalid device ID." });
      }
      const deviceRef = db.collection("phoneAgentDevices").doc(deviceId);
      try {
        const revoked = await db.runTransaction(async tx => {
          const deviceSnap = await tx.get(deviceRef);
          if (!deviceSnap.exists) return false;
          tx.update(deviceRef, {
            active: false,
            refreshTokenHash: null,
            revokedAt: admin.firestore.FieldValue.serverTimestamp(),
            revokedBy: String(req.storeAdminUid || "store-admin"),
            updatedAt: admin.firestore.FieldValue.serverTimestamp()
          });
          return true;
        });
        if (!revoked) return res.status(404).json({ ok: false, error: "Phone-agent device was not found." });
        return res.status(200).json({ ok: true, revoked: true, deviceId });
      } catch (error) {
        console.error("Phone-agent admin revocation failed:", error.code || error.name || "Error");
        return res.status(503).json({ ok: false, error: "تعذر إلغاء جهاز الوسيط حالياً." });
      }
    });
  }

  app.post("/api/phone-agent/orders/:orderId/merchant-balance-low", requireAgent, async (req, res) => {
    const orderId = String(req.params?.orderId || "");
    const currentBalance = Number(req.body?.currentBalance);
    const requiredBalance = Number(req.body?.requiredBalance);
    if (!/^[0-9a-f-]{36}$/i.test(orderId) ||
        !Number.isSafeInteger(currentBalance) || currentBalance < 0 ||
        !Number.isSafeInteger(requiredBalance) || requiredBalance < 1000 || requiredBalance > 1000000000 ||
        currentBalance >= requiredBalance) {
      return res.status(400).json({ ok: false, error: "بيانات تنبيه رصيد التاجر غير صالحة." });
    }
    if (typeof sendEventNotification !== "function") {
      return res.status(503).json({ ok: false, error: "إشعارات الإدارة غير مهيأة." });
    }
    try {
      const [queueSnap, orderSnap] = await Promise.all([
        db.collection("phoneTopupQueue").doc(orderId).get(),
        db.collection("orders").doc(orderId).get()
      ]);
      if (!queueSnap.exists || !orderSnap.exists) {
        return res.status(404).json({ ok: false, error: "الطلب غير موجود." });
      }
      const queue = queueSnap.data();
      const order = orderSnap.data();
      if (queue.serviceId !== SERVICE_ID || Number(queue.diamonds) !== requiredBalance ||
          order.serviceId !== SERVICE_ID || order.executionChannel !== PROVIDER ||
          order.status !== "processing" || !["queued", "claimed"].includes(queue.status)) {
        return res.status(409).json({ ok: false, error: "لم تعد حالة الطلب تسمح بتنبيه نقص الرصيد." });
      }
      const shortage = requiredBalance - currentBalance;
      const displayId = Number(order.displayId);
      const format = value => value.toLocaleString("en-US");
      const message = [
        "🚨 <b>تنبيه عاجل: رصيد الماسات غير كافٍ</b>",
        "رقم الطلب: <b>" + format(Number.isFinite(displayId) ? displayId : 0) + "</b>",
        "الرصيد الحالي المؤكد: <b>" + format(currentBalance) + "</b> ماسة",
        "الرصيد المطلوب: <b>" + format(requiredBalance) + "</b> ماسة",
        "المطلوب إعادة شحنه على الأقل: <b>" + format(shortage) + "</b> ماسة",
        "الطلب معلّق بأمان، وسيعاود الوكيل فحص الرصيد تلقائياً حتى يصبح كافياً."
      ].join("\n");
      const notified = await sendEventNotification("yaahlan-phone-low-balance_" + orderId, message);
      return res.status(200).json({ ok: true, notified: Boolean(notified), shortage });
    } catch (error) {
      console.error("Yaahlan low-balance notification failed:", error.code || error.name || "Error");
      return res.status(503).json({ ok: false, error: "تعذر إرسال تنبيه نقص رصيد التاجر." });
    }
  });

  app.post("/api/phone-agent/ui-understanding", requireAgent, async (req, res) => {
    const apiKey = String(process.env.GEMINI_API_KEY || "");
    const body = req.body || {};
    if (String(body.packageName || "") !== "com.immomo.biz.yaahlan") {
      return res.status(403).json({ ok: false, error: "Unsupported screen source." });
    }
    const elements = Array.isArray(body.elements) ? body.elements.slice(0, 120) : [];
    const texts = Array.isArray(body.texts) ? body.texts.slice(0, 160) : [];
    const screenshot = typeof body.screenshotBase64 === "string" ? body.screenshotBase64 : "";
    if (JSON.stringify({ elements, texts }).length > 48000 ||
        (screenshot && (screenshot.length > 900000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(screenshot)))) {
      return res.status(413).json({ ok: false, error: "UI evidence exceeds the allowed size." });
    }
    if (!elements.length && !texts.length && !screenshot) {
      return res.status(400).json({ ok: false, error: "No screen evidence was supplied." });
    }
    if (apiKey.length < 20) {
      return res.status(200).json({
        ok: true, cloudAvailable: false, screen: "unknown", confidence: 0,
        reason: "Cloud UI reasoning is not configured; use local screen understanding.",
        suggestedAction: "none", targetLabel: "", targetBounds: null, visibleControls: []
      });
    }
    const model = String(process.env.YAAHLAN_UI_GEMINI_MODEL || "gemini-2.5-flash").replace(/[^a-zA-Z0-9._-]/g, "");
    const prompt = [
      "You are a visual UI understanding component for an Android automation agent operating only the Yaahlan chat app.",
      "Understand the current screen using the screenshot and accessibility evidence. Arabic text may have hamza, tashkeel, tatweel, OCR errors, or alternate spellings.",
      "Return ONLY JSON with keys: screen, confidence, reason, suggestedAction, targetLabel, targetBounds, visibleControls.",
      "screen must be one of: home, profile, wallet, assistant, transfer, daily_task, popup, advertisement, other, unknown.",
      "suggestedAction must be one of: open_profile, open_wallet, open_assistant, dismiss_known_ad, none.",
      "Never suggest purchase, recharge, transfer, confirmation, payment, typing customer data, or any irreversible action.",
      "Only suggest a navigation action when the visible evidence clearly supports it; otherwise use none. confidence is 0..1.",
      "targetBounds is null unless suggesting a safe navigation action; otherwise give the normalized visible button rectangle as {left,top,right,bottom}, each 0..1 relative to the screenshot. visibleControls is an array of short visible button/tab labels. Do not infer hidden controls.",
      "Do not repeat or extract personal identifiers, account balances, or private message content in reason.",
      "Accessibility evidence: " + JSON.stringify({ packageName: String(body.packageName || "").slice(0, 120), texts, elements })
    ].join("\n");
    const parts = [{ text: prompt }];
    if (screenshot) parts.push({ inline_data: { mime_type: "image/jpeg", data: screenshot } });
    try {
      const response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" +
        model + ":generateContent?key=" + encodeURIComponent(apiKey), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ role: "user", parts }],
          generationConfig: { temperature: 0.1, responseMimeType: "application/json" }
        }),
        signal: AbortSignal.timeout(18000)
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        console.warn("Yaahlan UI reasoning provider rejected request:", response.status);
        return res.status(502).json({ ok: false, error: "Cloud UI reasoning is temporarily unavailable." });
      }
      const raw = result.candidates?.[0]?.content?.parts?.map(part => part.text || "").join("").trim() || "";
      const parsed = JSON.parse(raw.replace(/^`{3}(?:json)?\s*/i, "").replace(/\s*`{3}$/, ""));
      const allowedScreens = new Set(["home", "profile", "wallet", "assistant", "transfer", "daily_task", "popup", "advertisement", "other", "unknown"]);
      const allowedActions = new Set(["open_profile", "open_wallet", "open_assistant", "dismiss_known_ad", "none"]);
      const confidence = Number(parsed.confidence);
      const rawBounds = parsed.targetBounds && typeof parsed.targetBounds === "object" ? parsed.targetBounds : null;
      const boundValues = rawBounds ? ["left", "top", "right", "bottom"].map(key => Number(rawBounds[key])) : [];
      const validBounds = boundValues.length === 4 && boundValues.every(value => Number.isFinite(value) && value >= 0 && value <= 1) &&
        boundValues[2] > boundValues[0] && boundValues[3] > boundValues[1] &&
        boundValues[2] - boundValues[0] <= 0.55 && boundValues[3] - boundValues[1] <= 0.55;
      return res.status(200).json({
        ok: true,
        screen: allowedScreens.has(parsed.screen) ? parsed.screen : "unknown",
        confidence: Number.isFinite(confidence) ? Math.max(0, Math.min(1, confidence)) : 0,
        reason: String(parsed.reason || "").slice(0, 220),
        suggestedAction: allowedActions.has(parsed.suggestedAction) ? parsed.suggestedAction : "none",
        targetLabel: String(parsed.targetLabel || "").slice(0, 48),
        targetBounds: validBounds ? { left: boundValues[0], top: boundValues[1], right: boundValues[2], bottom: boundValues[3] } : null,
        visibleControls: Array.isArray(parsed.visibleControls)
          ? parsed.visibleControls.slice(0, 24).map(value => String(value).slice(0, 48))
          : []
      });
    } catch (err) {
      console.warn("Yaahlan UI reasoning failed:", err.name || "Error");
      return res.status(502).json({ ok: false, error: "Cloud UI reasoning failed safely." });
    }
  });


  app.post("/api/phone-agent/game-monitor/report", requireAgent, async (req, res) => {
    const reportId = String(req.body?.reportId || "").trim();
    const gameName = String(req.body?.gameName || "").trim();
    const startedAt = Number(req.body?.startedAt);
    const endedAt = Number(req.body?.endedAt);
    const encoded = String(req.body?.reportGzipBase64 || "");
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(reportId) ||
        !gameName || gameName.length > 100 ||
        !Number.isSafeInteger(startedAt) || !Number.isSafeInteger(endedAt) ||
        endedAt < startedAt || endedAt - startedAt < 23 * 60 * 60 * 1000 ||
        req.body?.contentEncoding !== "gzip" ||
        encoded.length < 16 || encoded.length > 1000000 ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
      return res.status(400).json({ ok: false, error: "Invalid or incomplete 24-hour game report." });
    }
    if (typeof sendGameMonitorReportDocument !== "function") {
      return res.status(503).json({ ok: false, error: "Telegram document delivery is unavailable." });
    }
    let reportBuffer;
    try {
      const compressed = Buffer.from(encoded, "base64");
      if (compressed.length > 700 * 1024 || compressed.toString("base64") !== encoded) {
        return res.status(413).json({ ok: false, error: "Compressed game report exceeds the safe limit." });
      }
      reportBuffer = zlib.gunzipSync(compressed, { maxOutputLength: 8 * 1024 * 1024 });
      const reportText = new TextDecoder("utf-8", { fatal: true }).decode(reportBuffer);
      if (!reportText.includes(gameName) || !reportText.includes(reportId)) {
        return res.status(400).json({ ok: false, error: "Game report identity does not match its payload." });
      }
    } catch (_error) {
      return res.status(400).json({ ok: false, error: "Game report compression or UTF-8 content is invalid." });
    }
    try {
      const summary = "تقرير مراقبة لعبة: " + gameName +
        " — فترة 24 ساعة — السجل الكامل مرفق في ملف واحد.";
      const result = await sendGameMonitorReportDocument(reportId, gameName, reportBuffer, summary);
      return res.status(result.delivered ? 200 : 202).json({
        ok: true,
        delivered: result.delivered === true,
        duplicate: result.duplicate === true,
        pending: result.pending === true,
        deliveryUnknown: result.deliveryUnknown === true
      });
    } catch (error) {
      console.error("Game-monitor report delivery failed:", error.code || error.name || "Error");
      return res.status(502).json({ ok: false, error: "Telegram did not confirm game-report delivery." });
    }
  });

  app.post("/api/phone-agent/diagnostics", requireAgent, (req, res) => {
    const entries = Array.isArray(req.body?.entries) ? req.body.entries.slice(0, 40) : [];
    const safeEntries = entries.map(value =>
      String(value || "").replace(/[\u0000-\u001F\u007F]/g, " ").slice(0, 260)
    ).filter(Boolean);
    if (!safeEntries.length) return res.status(400).json({ ok: false, error: "No diagnostic entries supplied." });
    console.info("YAAHLAN_PHONE_DIAGNOSTICS", JSON.stringify({
      receivedAt: new Date().toISOString(),
      count: safeEntries.length,
      entries: safeEntries
    }));
    return res.status(200).json({ ok: true, accepted: safeEntries.length });
  });

  app.get("/api/phone-agent/next", requireAgent, async (_req, res) => {
    try {
      const now = Date.now();
      const queue = db.collection("phoneTopupQueue");
      const items = [];
      let cursor = null;

      // Scan in creation order until 40 actionable rows are found. A page of
      // unexpired claims must not hide queued work on later pages.
      while (items.length < 40) {
        let query = queue
          .where("status", "in", ["queued", "claimed"])
          .orderBy("createdAt", "asc")
          .limit(40);
        if (cursor) query = query.startAfter(cursor);
        const snapshot = await query.get();
        if (snapshot.empty) break;

        // The queue is only a delivery index. The order document is the
        // authoritative source for whether the phone agent may see a request.
        // This prevents stale queued rows from resurfacing after admin rejection.
        const orderRefs = snapshot.docs.map(doc => db.collection("orders").doc(doc.id));
        const orderSnapshots = await db.getAll(...orderRefs);

        for (let index = 0; index < snapshot.docs.length; index++) {
          const doc = snapshot.docs[index];
          const item = doc.data();
          const orderSnapshot = orderSnapshots[index];
          const order = orderSnapshot?.exists ? orderSnapshot.data() : null;
          const isAvailable = item.status === "queued" ||
            (item.status === "claimed" && !item.startedAt &&
              (item.leaseUntil?.toMillis?.() || 0) < now);

          // Require a matching, still-processing Yaahlan phone order and enforce
          // the current quantity cap before exposing any legacy queue row to Android.
          if (!Number.isSafeInteger(item.diamonds) || item.diamonds < 1000 || item.diamonds > 10000000 ||
              !isAvailable || item.serviceId !== SERVICE_ID ||
              !order || order.status !== "processing" ||
              order.executionChannel !== PROVIDER || order.serviceId !== SERVICE_ID) continue;

          items.push({
            orderId: item.orderId || doc.id,
            targetUserId: item.targetUserId,
            diamonds: item.diamonds,
            createdAt: item.createdAt?.toDate?.().toISOString?.() || null
          });
          if (items.length === 40) break;
        }

        cursor = snapshot.docs[snapshot.docs.length - 1];
        if (snapshot.size < 40) break;
      }
      return res.status(200).json({ ok: true, items });
    } catch (err) {
      console.error("Yaahlan phone queue read failed:", err.code || err.name || "Error");
      return res.status(503).json({ ok: false, error: "تعذر قراءة طابور شحن الهاتف." });
    }
  });


  app.post("/api/phone-agent/orders/:orderId/acknowledge", requireAgent, async (req, res) => {
    const orderId = String(req.params.orderId || "");
    if (!/^[0-9a-f-]{36}$/i.test(orderId)) {
      return res.status(400).json({ ok: false, error: "Invalid order ID." });
    }
    const queueRef = db.collection("phoneTopupQueue").doc(orderId);
    const orderRef = db.collection("orders").doc(orderId);
    try {
      const result = await db.runTransaction(async tx => {
        const [queueSnap, orderSnap] = await Promise.all([tx.get(queueRef), tx.get(orderRef)]);
        if (!queueSnap.exists || !orderSnap.exists) throw new Error("الطلب غير موجود في طابور الهاتف.");
        const queue = queueSnap.data();
        const order = orderSnap.data();
        if (queue.serviceId !== SERVICE_ID || order.serviceId !== SERVICE_ID ||
            order.executionChannel !== PROVIDER) {
          throw new Error("الطلب لا يخص مسار وكيل ياهلا.");
        }
        if (order.status !== "processing" || !["queued", "claimed"].includes(queue.status)) {
          throw new Error("حالة الطلب لا تسمح بتأكيد الاستلام.");
        }
        if (order.phoneExecutionStatus === "received" || order.phoneReceivedAt) {
          return { acknowledged: true, alreadyReceived: true };
        }
        const receivedAt = admin.firestore.FieldValue.serverTimestamp();
        tx.update(orderRef, {
          phoneExecutionStatus: "received",
          phoneReceivedAt: receivedAt,
          updatedAt: receivedAt
        });
        tx.update(queueRef, {
          receivedAt,
          updatedAt: receivedAt
        });
        return { acknowledged: true, alreadyReceived: false };
      });
      return res.status(200).json({ ok: true, ...result });
    } catch (err) {
      return res.status(409).json({ ok: false, error: String(err.message || "تعذر تأكيد استلام الطلب.").slice(0, 180) });
    }
  });

  app.post("/api/phone-agent/orders/:orderId/claim", requireAgent, async (req, res) => {
    const orderId = String(req.params.orderId || "");
    if (!/^[0-9a-f-]{36}$/i.test(orderId)) return res.status(400).json({ ok: false, error: "Invalid order ID." });
    const queueRef = db.collection("phoneTopupQueue").doc(orderId);
    const orderRef = db.collection("orders").doc(orderId);
    const claimToken = crypto.randomUUID();
    try {
      const result = await db.runTransaction(async tx => {
        const [queueSnap, orderSnap] = await Promise.all([tx.get(queueRef), tx.get(orderRef)]);
        if (!queueSnap.exists || !orderSnap.exists) throw new Error("الطلب غير موجود في طابور الهاتف.");
        const queue = queueSnap.data();
        const order = orderSnap.data();
        const leaseUntil = queue.leaseUntil?.toMillis?.() || 0;
        const expiredUnstartedClaim = queue.status === "claimed" && leaseUntil > 0 &&
          leaseUntil < Date.now() && !queue.startedAt;
        if (["completed", "rejected"].includes(String(order.status))) {
          tx.update(queueRef, { status: order.status, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
          return { alreadyTerminal: true, status: order.status };
        }
        if (queue.status !== "queued" && !expiredUnstartedClaim) throw new Error("الطلب مستلم أو بدأ تنفيذه بالفعل.");
        if (order.status !== "processing" || order.executionChannel !== PROVIDER) throw new Error("حالة الطلب لا تسمح بالتنفيذ عبر الهاتف.");
        const attempts = Number(queue.attempts || 0) + 1;
        tx.update(queueRef, {
          status: "claimed",
          claimToken,
          claimedAt: admin.firestore.FieldValue.serverTimestamp(),
          leaseUntil: admin.firestore.Timestamp.fromMillis(Date.now() + 120000),
          attempts,
          updatedAt: admin.firestore.FieldValue.serverTimestamp()
        });
        tx.update(orderRef, {
          phoneExecutionStatus: "claimed",
          phoneExecutionAttempts: attempts,
          updatedAt: admin.firestore.FieldValue.serverTimestamp()
        });
        return { claimToken, attempts, targetUserId: queue.targetUserId, diamonds: queue.diamonds };
      });
      return res.status(200).json({ ok: true, ...result });
    } catch (err) {
      const message = String(err.message || "تعذر استلام الطلب.");
      return res.status(409).json({ ok: false, error: message.slice(0, 180) });
    }
  });

  app.post("/api/phone-agent/orders/:orderId/start", requireAgent, async (req, res) => {
    const orderId = String(req.params.orderId || "");
    const claimToken = String(req.body?.claimToken || "");
    if (!/^[0-9a-f-]{36}$/i.test(orderId) || !claimToken) return res.status(400).json({ ok: false, error: "Invalid execution claim." });
    const queueRef = db.collection("phoneTopupQueue").doc(orderId);
    const orderRef = db.collection("orders").doc(orderId);
    try {
      const result = await db.runTransaction(async tx => {
        const [queueSnap, orderSnap] = await Promise.all([tx.get(queueRef), tx.get(orderRef)]);
        if (!queueSnap.exists || !orderSnap.exists) throw new Error("الطلب غير موجود.");
        const queue = queueSnap.data();
        if (queue.claimToken !== claimToken) throw new Error("رمز استلام الطلب غير صالح.");
        if (queue.status === "executing") return { alreadyStarted: true };
        if (queue.status !== "claimed" || orderSnap.get("status") !== "processing") throw new Error("لا يمكن بدء تنفيذ هذا الطلب.");
        tx.update(queueRef, {
          status: "executing",
          startedAt: admin.firestore.FieldValue.serverTimestamp(),
          updatedAt: admin.firestore.FieldValue.serverTimestamp()
        });
        tx.update(orderRef, {
          phoneExecutionStatus: "executing",
          phoneExecutionStartedAt: admin.firestore.FieldValue.serverTimestamp(),
          updatedAt: admin.firestore.FieldValue.serverTimestamp()
        });
        return { alreadyStarted: false };
      });
      return res.status(200).json({ ok: true, ...result });
    } catch (err) {
      return res.status(409).json({ ok: false, error: String(err.message || "تعذر بدء التنفيذ.").slice(0, 180) });
    }
  });

  app.get("/api/store/orders/:orderId/phone-proof", requireStoreCustomer, async (req, res) => {
    const orderId = String(req.params.orderId || "");
    if (!/^[0-9a-f-]{36}$/i.test(orderId)) return res.status(400).json({ ok: false, error: "Invalid order ID." });
    try {
      const orderSnap = await db.collection("orders").doc(orderId).get();
      if (!orderSnap.exists || String(orderSnap.get("userId") || "") !== String(req.storeUid || "") ||
          orderSnap.get("executionChannel") !== PROVIDER || orderSnap.get("status") !== "completed" ||
          orderSnap.get("phoneProofAvailable") !== true) {
        return res.status(404).json({ ok: false, error: "صورة إثبات الشحن غير متاحة لهذا الطلب." });
      }
      const proofSnap = await db.collection("phoneTopupProofs").doc(orderId).get();
      if (!proofSnap.exists) return res.status(404).json({ ok: false, error: "صورة إثبات الشحن غير موجودة." });
      const proof = proofSnap.data();
      res.setHeader("Cache-Control", "private, no-store");
      return res.status(200).json({ ok: true, imageDataUrl: "data:" + proof.contentType + ";base64," + proof.imageBase64 });
    } catch (err) {
      console.error("Yaahlan phone proof read failed:", err.code || err.name || "Error");
      return res.status(503).json({ ok: false, error: "تعذر تحميل صورة إثبات الشحن." });
    }
  });

  app.post("/api/phone-agent/orders/:orderId/result", requireAgent, async (req, res) => {
    const orderId = String(req.params.orderId || "");
    const claimToken = String(req.body?.claimToken || "");
    const outcome = String(req.body?.outcome || "");
    const detail = String(req.body?.detail || "").replace(/[\u0000-\u001F\u007F]/g, " ").slice(0, 300);
    const proof = req.body?.proof && typeof req.body.proof === "object" ? req.body.proof : null;
    const merchantBalanceAfter = req.body?.merchantBalanceAfter == null ? null : Number(req.body.merchantBalanceAfter);
    if (req.body?.merchantBalanceAfter != null &&
        (!Number.isSafeInteger(merchantBalanceAfter) || merchantBalanceAfter < 0)) {
      return res.status(400).json({ ok: false, error: "رصيد الماس المتبقي المرسل من الهاتف غير صالح." });
    }
    if (outcome === "completed") {
      const imageBase64 = String(proof?.imageBase64 || "");
      if (proof?.contentType !== "image/png" || !imageBase64 || imageBase64.length > 820000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(imageBase64)) {
        return res.status(400).json({ ok: false, error: "صورة إثبات PNG مطلوبة لإكمال طلب ياأهلان." });
      }
      const imageBytes = Buffer.from(imageBase64, "base64");
      const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      if (imageBytes.length < 100 || imageBytes.length > 600 * 1024 || !imageBytes.subarray(0, 8).equals(pngSignature) || imageBytes.toString("base64") !== imageBase64) {
        return res.status(400).json({ ok: false, error: "ملف صورة إثبات الشحن غير صالح أو حجمه كبير." });
      }
    }
    if (!/^[0-9a-f-]{36}$/i.test(orderId) || !claimToken ||
        !["completed", "rejected", "uncertain"].includes(outcome)) {
      return res.status(400).json({ ok: false, error: "Invalid phone execution result." });
    }
    if (outcome === "rejected" && !isYaahlanUserNotFoundMessage(detail)) {
      return res.status(409).json({
        ok: false,
        error: "لا يمكن تحرير الحجز: يجب ظهور رسالة not found الصريحة لمعرّف المستخدم."
      });
    }
    const queueRef = db.collection("phoneTopupQueue").doc(orderId);
    const orderRef = db.collection("orders").doc(orderId);
    const proofRef = db.collection("phoneTopupProofs").doc(orderId);
    const ledgerRef = db.collection("walletTransactions").doc(
      "yaahlan-phone-capture-" + crypto.createHash("sha256").update(orderId).digest("hex")
    );
    try {
      const applied = await db.runTransaction(async tx => {
        const [queueSnap, orderSnap, proofSnap] = await Promise.all([tx.get(queueRef), tx.get(orderRef), outcome === "completed" ? tx.get(proofRef) : Promise.resolve(null)]);
        if (!queueSnap.exists || !orderSnap.exists) throw new Error("الطلب غير موجود.");
        const queue = queueSnap.data();
        const order = { ...orderSnap.data(), id: orderId };
        if (queue.claimToken !== claimToken) throw new Error("رمز استلام الطلب غير صالح.");
        if (["completed", "rejected"].includes(order.status)) {
          tx.update(queueRef, { status: order.status, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
          return {
            duplicate: true, status: order.status,
            userId: String(order.userId || ""), displayId: order.displayId || orderId,
            serviceName: String(order.serviceName || "ياأهلان"),
            merchantBalanceAfter: Number.isSafeInteger(order.phoneMerchantBalanceAfter) ? order.phoneMerchantBalanceAfter : null
          };
        }
        if (outcome === "completed" && (String(proof?.targetUserId || "") !== String(queue.targetUserId || "") ||
            Number(proof?.diamonds) !== Number(queue.diamonds) || proofSnap.exists)) {
          throw new Error("بيانات صورة الإثبات لا تطابق طلب الشحن أو أن الإثبات مسجل مسبقاً.");
        }
        if (outcome === "uncertain") {
          if (!["executing", "claimed"].includes(queue.status)) throw new Error("حالة الطابور لا تسمح بتسجيل نتيجة غير مؤكدة.");
          tx.update(queueRef, {
            status: "uncertain",
            detail: detail || "لم يتمكن الهاتف من تأكيد نتيجة التحويل.",
            finishedAt: admin.firestore.FieldValue.serverTimestamp(),
            updatedAt: admin.firestore.FieldValue.serverTimestamp()
          });
          tx.update(orderRef, {
            phoneExecutionStatus: "uncertain",
            phoneExecutionDetail: detail || "لم يتمكن الهاتف من تأكيد نتيجة التحويل.",
            phoneExecutionUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
            updatedAt: admin.firestore.FieldValue.serverTimestamp()
          });
          return { uncertain: true, status: "processing", userId: String(order.userId || "") };
        }
        if (queue.status !== "executing") throw new Error("لا يمكن تسوية طلب لم يبدأ تنفيذه.");
        const walletRef = db.collection("wallets").doc(String(order.userId));
        const statsRef = db.collection("publicStats").doc("daily");
        const [walletSnap, statsSnap, ledgerSnap] = await Promise.all([
          tx.get(walletRef),
          outcome === "completed" ? tx.get(statsRef) : Promise.resolve(null),
          outcome === "completed" ? tx.get(ledgerRef) : Promise.resolve(null)
        ]);
        if (!walletSnap.exists) throw new Error("محفظة العميل غير موجودة؛ يلزم التدقيق اليدوي.");
        const settlement = planOrderSettlement(order, walletSnap.data(), outcome);
        if (settlement.createLedger && ledgerSnap?.exists) throw new Error("سجل خصم الطلب موجود مسبقاً؛ يلزم التدقيق اليدوي.");
        if (settlement.walletPatch) {
          tx.update(walletRef, { ...settlement.walletPatch, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
        }
        tx.update(orderRef, {
          status: outcome,
          reservationStatus: settlement.reservationStatus,
          phoneExecutionStatus: outcome,
          phoneExecutionDetail: detail || (outcome === "completed" ? "تم تأكيد نجاح التحويل من الهاتف." : "فشل التحويل وتم تحرير المبلغ المحجوز."),
          ...(outcome === "completed" ? { phoneCustomerReply: "تم الشحن بنجاح", phoneProofAvailable: true, phoneMerchantBalanceAfter: merchantBalanceAfter } : { phoneCustomerReply: "تعذر الشحن، تحقق من الآيدي الصحيح.", phoneProofAvailable: false }),
          phoneExecutionFinishedAt: admin.firestore.FieldValue.serverTimestamp(),
          updatedAt: admin.firestore.FieldValue.serverTimestamp()
        });
        if (outcome === "completed") {
          tx.create(proofRef, {
            contentType: "image/png",
            imageBase64: String(proof.imageBase64),
            targetUserId: String(queue.targetUserId),
            diamonds: Number(queue.diamonds),
            createdAt: admin.firestore.FieldValue.serverTimestamp()
          });
        }
        tx.update(queueRef, {
          status: outcome,
          detail: detail || "",
          ...(outcome === "completed" ? { merchantBalanceAfter } : {}),
          finishedAt: admin.firestore.FieldValue.serverTimestamp(),
          updatedAt: admin.firestore.FieldValue.serverTimestamp()
        });
        if (settlement.createLedger) {
          const wallet = walletSnap.data();
          const currency = String(order.currency);
          const balanceBefore = Number(wallet.balances?.[currency] || 0);
          const debtBefore = Number(wallet.debts?.[currency] || 0);
          tx.create(ledgerRef, {
            userId: String(order.userId),
            type: "purchase",
            amount: -Number(settlement.capturedAmount),
            amountExact: "-" + String(order.amountExact || order.amount),
            currency,
            description: "خصم مقابل شحن ماسات ياأهلان",
            serviceName: String(order.serviceName || "ياأهلان"),
            relatedOrderId: orderId,
            balanceBefore,
            balanceAfter: Number(settlement.walletPatch?.balances?.[currency] ?? balanceBefore),
            debtBefore,
            debtAfter: Number(settlement.walletPatch?.debts?.[currency] ?? debtBefore),
            createdAt: admin.firestore.FieldValue.serverTimestamp(),
            createdBy: "yaahlan-phone-agent"
          });
          const previousStats = statsSnap?.exists ? statsSnap.data() : {};
          const sameDay = previousStats.dateKey === istanbulDayKey();
          const previousShipmentAmounts = sameDay ? (previousStats.shipmentAmounts || {}) : {};
          const shipmentAmounts = {
            TRY: Number(previousShipmentAmounts.TRY || 0),
            USD: Number(previousShipmentAmounts.USD || 0),
            SYP: Number(previousShipmentAmounts.SYP || 0)
          };
          const shipmentCurrency = String(order.currency || "");
          if (Object.prototype.hasOwnProperty.call(shipmentAmounts, shipmentCurrency)) {
            shipmentAmounts[shipmentCurrency] += Number(settlement.capturedAmount || 0);
          }
          tx.set(statsRef, {
            dateKey: istanbulDayKey(),
            deposits: sameDay ? Number(previousStats.deposits || 0) : 0,
            depositAmountTry: sameDay ? Number(previousStats.depositAmountTry || 0) : 0,
            shipments: (sameDay ? Number(previousStats.shipments || 0) : 0) + 1,
            shipmentAmounts
          });
        }
        const notificationRef = db.collection("users").doc(String(order.userId)).collection("notifications").doc();
        if (typeof enqueueYaahlanPushInTransaction === "function") {
          enqueueYaahlanPushInTransaction(tx, { orderId, userId: String(order.userId), outcome });
        }
        tx.set(notificationRef, {
          title: outcome === "completed" ? "تم الشحن بنجاح" : "تعذر شحن الماسات",
          message: outcome === "completed"
            ? "تم الشحن بنجاح"
            : "تعذر الشحن، تحقق من الآيدي الصحيح.",
          kind: outcome === "completed" ? "order_completed" : "order_rejected",
          read: false,
          createdAt: admin.firestore.FieldValue.serverTimestamp()
        });
        return {
          status: outcome, userId: String(order.userId || ""),
          displayId: order.displayId || orderId,
          serviceName: String(order.serviceName || "ياأهلان"),
          merchantBalanceAfter: outcome === "completed" ? merchantBalanceAfter : null
        };
      });
      let balanceNotificationSent = null;
      if (applied?.status === "completed" && applied.userId) {
        const remaining = Number.isSafeInteger(applied.merchantBalanceAfter)
          ? Number(applied.merchantBalanceAfter).toLocaleString("en-US") + " ماسة"
          : "تعذر على الهاتف قراءة الرصيد";
        const escape = value => String(value ?? "").replace(/[&<>"']/g, character => ({
          "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
        })[character]);
        const message = "✅ <b>اكتمل شحن ياأهلان</b>\nرقم الطلب: <b>" +
          escape(applied.displayId || orderId) +
          "</b>\nالرصيد المتبقي في حساب الوكيل: <b>" + escape(remaining) + "</b>";
        try {
          const sent = typeof sendEventNotification === "function"
            ? await sendEventNotification("yaahlan-phone-balance-" + orderId, message)
            : false;
          balanceNotificationSent = sent !== false;
        } catch (err) {
          balanceNotificationSent = false;
          console.warn("Yaahlan remaining diamond balance notification failed:", err.code || err.message);
        }
      }
      return res.status(200).json({
        ok: true, ...applied,
        ...(applied?.status === "completed" ? { balanceNotificationSent } : {})
      });
    } catch (err) {
      console.error("Yaahlan phone execution result failed:", err.code || err.name || "Error", String(err.message || "").slice(0, 180));
      return res.status(409).json({ ok: false, error: String(err.message || "تعذر حفظ نتيجة تنفيذ الهاتف.").slice(0, 180) });
    }
  });
}

module.exports = { createYaahlanPhoneOrderHandler, registerYaahlanPhoneAgentRoutes };
