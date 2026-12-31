"use strict";

const { execFileSync } = require("child_process");
const { isYaahlanUserNotFoundMessage } = require("./yaahlan-direct-service.cjs");

const ADB = process.env.ADB_PATH || "C:\\USB_ADB78780\\adb.exe";
const API_RAW = String(process.env.YAAHLAN_PHONE_AGENT_API || "https://ibnalarabstore-telegram.onrender.com");
const API = API_RAW.endsWith("/") ? API_RAW.slice(0, -1) : API_RAW;
const TOKEN = String(process.env.YAAHLAN_PHONE_AGENT_TOKEN || "");
const PACKAGE = "com.immomo.biz.yaahlan";
const UI_DUMP = "/sdcard/ibnalarabstore-yaahlan.xml";
const DRY_RUN = process.argv.includes("--dry-run");
const ONCE = process.argv.includes("--once");

function adb(args, timeout = 12000) {
  return execFileSync(ADB, args, { encoding: "utf8", timeout, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function nodeAttribute(tag, name) {
  const marker = name + '="';
  const start = tag.indexOf(marker);
  if (start < 0) return "";
  const valueStart = start + marker.length;
  const end = tag.indexOf('"', valueStart);
  if (end < 0) return "";
  return tag.slice(valueStart, end)
    .replaceAll("&quot;", '"').replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<").replaceAll("&gt;", ">");
}

function parseNodes(xml) {
  const nodes = [];
  for (const chunk of xml.split("<node").slice(1)) {
    const end = chunk.indexOf(">");
    if (end < 0) continue;
    const tag = "<node" + chunk.slice(0, end + 1);
    const parts = nodeAttribute(tag, "bounds").replaceAll("[", "").replaceAll("]", "").split(",");
    const bounds = parts.length === 4 && parts.every(part => Number.isFinite(Number(part)))
      ? parts.map(Number) : null;
    nodes.push({
      text: nodeAttribute(tag, "text"),
      className: nodeAttribute(tag, "class"),
      clickable: nodeAttribute(tag, "clickable") === "true",
      bounds
    });
  }
  return nodes;
}

function center(bounds) {
  if (!bounds) throw new Error("لم أتمكن من تحديد موضع أحد عناصر شاشة التحويل.");
  return [Math.round((bounds[0] + bounds[2]) / 2), Math.round((bounds[1] + bounds[3]) / 2)];
}

function tap(bounds) {
  const [x, y] = center(bounds);
  adb(["shell", "input", "tap", String(x), String(y)]);
}

function readUiNodes() {
  adb(["shell", "uiautomator", "dump", UI_DUMP], 20000);
  return parseNodes(adb(["shell", "cat", UI_DUMP]));
}

function merchantBalance(nodes) {
  const index = nodes.findIndex(node => node.text === "رصيد حساب التاجر");
  if (index < 0) return null;
  for (const node of nodes.slice(index + 1, index + 7)) {
    const value = node.text.replaceAll(",", "").trim();
    if (value.length && [...value].every(char => char >= "0" && char <= "9")) return Number(value);
  }
  return null;
}

function inspectTransferPage() {
  const devices = adb(["devices"]);
  if (!devices.split("\n").some(line => line.endsWith("\tdevice"))) {
    throw new Error("لا يوجد هاتف ADB متصل وجاهز.");
  }
  const foreground = adb(["shell", "dumpsys", "activity", "activities"]);
  const activeLine = foreground.split("\n").find(line =>
    line.includes("mResumedActivity") || line.includes("topResumedActivity")
  );
  if (!activeLine || !activeLine.includes(PACKAGE)) {
    throw new Error("افتح تطبيق ياأهلان على الهاتف واتركه في الواجهة.");
  }
  const nodes = readUiNodes();
  const texts = nodes.map(node => node.text).filter(Boolean);
  if (!texts.includes("معرّف التحويل") || !texts.includes("عدد الماسات") ||
      !texts.includes("تحويل") || !texts.includes("رصيد حساب التاجر")) {
    throw new Error("شاشة الهاتف ليست شاشة تحويل الماسات المتوقعة؛ أوقفت التنفيذ دون لمس زر التحويل.");
  }
  const fields = nodes.filter(node => node.className === "android.widget.EditText");
  if (fields.length !== 2) throw new Error("لم أتعرف على حقلي User ID والكمية بأمان.");
  return { nodes, fields, balance: merchantBalance(nodes) };
}

function safeUserId(value) {
  const id = String(value || "").trim();
  if (!id.length || id.length > 100 || ![...id].every(char =>
    (char >= "A" && char <= "Z") || (char >= "a" && char <= "z") ||
    (char >= "0" && char <= "9") || "._-".includes(char)
  )) throw new Error("صيغة User ID لا يمكن إدخالها بأمان عبر لوحة الهاتف.");
  return id;
}

function inputText(value) {
  adb(["shell", "input", "text", String(value)]);
}

function captureProofScreenshot() {
  const png = execFileSync(ADB, ["exec-out", "screencap", "-p"], {
    timeout: 20000, windowsHide: true, maxBuffer: 8 * 1024 * 1024
  });
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (!Buffer.isBuffer(png) || png.length < 100 || !png.subarray(0, 8).equals(signature)) {
    throw new Error("تعذر التقاط صورة شاشة PNG صحيحة من الهاتف.");
  }
  if (png.length > 600 * 1024) {
    throw new Error("حجم صورة إثبات الشحن أكبر من الحد الآمن للإرسال.");
  }
  return png.toString("base64");
}

function clearField(bounds) {
  tap(bounds);
  adb(["shell", "input", "keyevent", "123", ...Array(110).fill("67")]);
}

async function request(path, body) {
  const response = await fetch(API + path, {
    method: body ? "POST" : "GET",
    headers: { Authorization: "Bearer " + TOKEN, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
    cache: "no-store"
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.ok !== true) throw new Error(result.error || ("Phone agent API returned " + response.status));
  return result;
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function submitResult(orderId, payload) {
  let lastError;
  let lastResult;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      lastResult = await request("/api/phone-agent/orders/" + encodeURIComponent(orderId) + "/result", payload);
      if (payload.outcome !== "completed" || lastResult.balanceNotificationSent !== false) return lastResult;
    } catch (err) {
      lastError = err;
    }
    if (attempt < 2) await wait(1000 * (attempt + 1));
  }
  if (lastResult) {
    if (lastResult.balanceNotificationSent === false) {
      console.error("PHONE_AGENT_BALANCE_NOTIFICATION_PENDING", JSON.stringify({ orderId }));
    }
    return lastResult;
  }
  throw lastError;
}

async function processOrder(item) {
  const target = safeUserId(item.targetUserId);
  const quantity = Number(item.diamonds);
  if (!Number.isSafeInteger(quantity) || quantity < 1000 || quantity > 10000000) {
    throw new Error("الكمية الموجودة في الطابور غير صالحة.");
  }
  const screen = inspectTransferPage();
  if (!Number.isSafeInteger(screen.balance) || screen.balance < quantity) {
    console.log("WAITING_FOR_MERCHANT_BALANCE", JSON.stringify({ orderId: item.orderId, needed: quantity, available: screen.balance }));
    return false;
  }
  if (screen.fields.some(field => field.text.trim())) {
    throw new Error("حقول شاشة التحويل ليست فارغة؛ أوقف التنفيذ حتى لا تختلط بيانات طلب سابق.");
  }
  if (DRY_RUN) {
    console.log("DRY_RUN_READY", JSON.stringify({ orderId: item.orderId, targetUserId: target, diamonds: quantity, merchantBalance: screen.balance }));
    return true;
  }

  const claimed = await request("/api/phone-agent/orders/" + encodeURIComponent(item.orderId) + "/claim", {});
  if (claimed.alreadyTerminal) return true;
  tap(screen.fields[0].bounds);
  inputText(target);
  adb(["shell", "input", "keyevent", "4"]);
  await wait(500);
  const afterTarget = inspectTransferPage();
  if (afterTarget.fields[0].text.trim() !== target) {
    clearField(afterTarget.fields[0].bounds);
    throw new Error("تعذر التحقق من إدخال User ID في الهاتف؛ لم يتم الضغط على زر التحويل.");
  }
  tap(afterTarget.fields[1].bounds);
  inputText(String(quantity));
  adb(["shell", "input", "keyevent", "4"]);
  await wait(800);
  const filled = inspectTransferPage();
  const filledFields = filled.fields.map(field => field.text.trim());
  if (filledFields[0] !== target || filledFields[1].replaceAll(",", "") !== String(quantity)) {
    clearField(filled.fields[1].bounds);
    clearField(filled.fields[0].bounds);
    throw new Error("تعذر التحقق من بيانات الطلب على الهاتف؛ لم يتم إرسال التحويل.");
  }

  const button = filled.nodes.find(node => node.text === "تحويل" && node.clickable);
  if (!button) throw new Error("زر تحويل الماسات غير ظاهر أو غير قابل للتحديد.");
  const started = await request("/api/phone-agent/orders/" + encodeURIComponent(item.orderId) + "/start", {
    claimToken: claimed.claimToken
  });
  if (started.alreadyStarted) throw new Error("الطلب بدأ تنفيذه سابقاً؛ لن أكرر الإرسال.");

  tap(button.bounds);
  await wait(1500);
  let afterNodes;
  try {
    afterNodes = readUiNodes();
    const confirmationText = afterNodes.map(node => node.text).join(" | ");
    const confirmationButton = afterNodes.find(node =>
      node.clickable && ["تأكيد", "تأكيد التحويل", "Confirm"].includes(node.text.trim())
    );
    if (confirmationButton) {
      if (!confirmationText.includes(target) || !confirmationText.includes(String(quantity))) {
        throw new Error("ظهرت نافذة تأكيد لا تعرض User ID والكمية معاً.");
      }
      tap(confirmationButton.bounds);
      await wait(5000);
      afterNodes = readUiNodes();
    } else {
      await wait(3500);
      afterNodes = readUiNodes();
    }
  } catch (screenError) {
    await request("/api/phone-agent/orders/" + encodeURIComponent(item.orderId) + "/result", {
      claimToken: claimed.claimToken,
      outcome: "uncertain",
      detail: "بدأ التحويل لكن تعذرت قراءة شاشة النتيجة: " + String(screenError.message || screenError).slice(0, 180)
    });
    console.error("PHONE_ORDER_RESULT", JSON.stringify({ orderId: item.orderId, outcome: "uncertain" }));
    return true;
  }
  const afterBalance = merchantBalance(afterNodes);
  const visibleText = afterNodes.map(node => node.text).join(" | ");
  const normalizedVisibleText = visibleText.replaceAll(" ", "").replaceAll(",", "").replaceAll("،", "").replaceAll("٬", "").replace(/[٠-٩]/g, digit => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit)));
  const proofHasTargetAndQuantity = visibleText.includes(target) && normalizedVisibleText.includes(String(quantity));
  const changedByExactAmount = Number.isSafeInteger(afterBalance) && screen.balance - afterBalance === quantity;
  const successText = /تم التحويل|تم الإرسال|اكتمل التحويل|successful|success/i.test(visibleText);
  const invalidUserId = isYaahlanUserNotFoundMessage(visibleText);
  let outcome = "uncertain";
  let detail = "لم يظهر تأكيد قاطع لنجاح التحويل أو فشله؛ تم إيقاف إعادة الإرسال للمراجعة.";
  let proofImageBase64 = "";
  if ((changedByExactAmount || successText) && proofHasTargetAndQuantity) {
    try {
      proofImageBase64 = captureProofScreenshot();
      outcome = "completed";
      detail = "تم تأكيد نجاح التحويل والتقط الهاتف صورة إثبات تتضمن المعرّف والكمية.";
    } catch (proofError) {
      outcome = "uncertain";
      detail = "ظهر نجاح التحويل لكن تعذر تجهيز صورة إثبات مؤكدة: " + String(proofError.message || proofError).slice(0, 160);
    }
  } else if ((changedByExactAmount || successText) && !proofHasTargetAndQuantity) {
    outcome = "uncertain";
    detail = "تأكد التحويل لكن شاشة النتيجة لا تعرض معرّف العميل والكمية معاً لإثباتهما؛ يلزم التحقق اليدوي دون إعادة الإرسال.";
  } else if (invalidUserId && afterBalance === screen.balance) {
    outcome = "rejected";
    detail = "رفض تطبيق ياأهلان المعرّف المدخل باعتباره غير صحيح: " + visibleText.slice(-220);
  }
  await submitResult(item.orderId, {
    claimToken: claimed.claimToken, outcome, detail,
    ...(outcome === "completed" ? {
      merchantBalanceAfter: Number.isSafeInteger(afterBalance) ? afterBalance : null,
      proof: { contentType: "image/png", imageBase64: proofImageBase64, targetUserId: target, diamonds: quantity }
    } : {})
  });
  console.log("PHONE_ORDER_RESULT", JSON.stringify({ orderId: item.orderId, outcome, balanceBefore: screen.balance, balanceAfter: afterBalance }));
  return true;
}

async function main() {
  if (!DRY_RUN && TOKEN.length < 32) throw new Error("YAAHLAN_PHONE_AGENT_TOKEN is not configured.");
  console.log(DRY_RUN ? "Yaahlan phone agent dry-run started." : "Yaahlan phone agent started.");
  do {
    try {
      if (DRY_RUN) {
        const screen = inspectTransferPage();
        console.log("PHONE_SCREEN_READY", JSON.stringify({ merchantBalance: screen.balance, emptyFields: screen.fields.every(field => !field.text.trim()) }));
      } else {
        const result = await request("/api/phone-agent/next");
        let processed = false;
        for (const item of result.items || []) {
          if (await processOrder(item)) { processed = true; break; }
        }
        if (!processed) await wait(10000);
      }
    } catch (err) {
      console.error("PHONE_AGENT_WAIT", String(err.message || err));
      await wait(10000);
    }
    if (ONCE || DRY_RUN) break;
  } while (true);
}

main().catch(err => {
  console.error("PHONE_AGENT_STOPPED", String(err.message || err));
  process.exitCode = 1;
});
