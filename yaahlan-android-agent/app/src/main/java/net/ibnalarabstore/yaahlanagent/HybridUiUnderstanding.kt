package net.ibnalarabstore.yaahlanagent

import android.graphics.RectF

data class UiUnderstandingResult(
    val screen: String, val confidence: Double, val reason: String,
    val suggestedAction: String = "none", val targetLabel: String = "",
    val source: String = "local", val targetBounds: RectF? = null
)

/** Local deterministic perception with a cloud reasoning fallback for ambiguous screens. */
object HybridUiUnderstanding {
    fun local(snapshot: AgentUiSnapshot): UiUnderstandingResult {
        val labels = snapshot.texts
        fun has(vararg options: String) = labels.any { candidate ->
            options.any { YaahlanUiBridge.matchesLabel(candidate, it) }
        }
        if (has("معرف التحويل", "معرّف التحويل") && has("عدد الماسات", "الماس") &&
            has("تحويل") && has("رصيد حساب التاجر", "رصيد التاجر"))
            return UiUnderstandingResult("transfer", .99, "حقول التحويل ورصيد التاجر ظاهرة.")
        if (has("مهمة يومية", "المهمة اليومية", "مكافأة يومية", "استلام المهمة"))
            return UiUnderstandingResult("daily_task", .94, "ظهرت مؤشرات مهمة يومية.")
        if (has("إعلان", "اعلان") && has("تخطي", "إغلاق الإعلان", "اغلاق الاعلان"))
            return UiUnderstandingResult("advertisement", .96, "إعلان مع خيار تخطٍ ظاهر.", "dismiss_known_ad", "تخطي")
        if (has("أنا", "انا") && has("الألعاب", "الالعاب") && has("المجموعات") && has("الدردشات"))
            return UiUnderstandingResult("home", .98, "تم التعرف على تبويبات الصفحة الرئيسية الأربعة.", "open_profile", "أنا")
        if (has("المساعد", "مساعد") && has("المحادثة", "الدعم", "المساعدة", "إرسال"))
            return UiUnderstandingResult("assistant", .88, "مؤشرات صفحة المساعد ظاهرة.")
        if (has("محفظتي", "المحفظة") && has("الرصيد", "شحن", "سجل المعاملات", "المعاملات"))
            return UiUnderstandingResult("wallet", .91, "مؤشرات صفحة المحفظة ظاهرة.")
        if (has("الملف الشخصي", "تعديل الملف", "الإعدادات الشخصية"))
            return UiUnderstandingResult("profile", .90, "مؤشرات الملف الشخصي ظاهرة.")
        if (has("موافق", "إلغاء", "اغلاق", "إغلاق") && snapshot.elements.any { it.clickable })
            return UiUnderstandingResult("popup", .72, "نافذة منبثقة محتملة؛ لا يتم إغلاقها تلقائياً.")
        return UiUnderstandingResult("unknown", 0.0, "لم تكفِ الأدلة المحلية لتحديد الشاشة.")
    }

    /** Provider credentials stay on Render; the APK only uses its existing agent bearer token. */
    fun remote(context: android.content.Context, snapshot: AgentUiSnapshot, screenshot: ByteArray?): UiUnderstandingResult? {
        val token = AgentCredentialStore.load(context)?.takeIf { it.length >= 32 } ?: return null
        val elements = org.json.JSONArray()
        snapshot.elements.take(100).forEach { e -> elements.put(org.json.JSONObject()
            .put("text", e.text).put("description", e.description).put("className", e.className)
            .put("clickable", e.clickable).put("enabled", e.enabled)
            .put("bounds", org.json.JSONArray(listOf(e.left, e.top, e.right, e.bottom)))) }
        val texts = org.json.JSONArray()
        snapshot.texts.take(120).forEach { texts.put(it.take(100)) }
        val payload = org.json.JSONObject().put("packageName", snapshot.packageName ?: "")
            .put("texts", texts).put("elements", elements)
        if (screenshot != null && screenshot.size <= 64 * 1024)
            payload.put("screenshotBase64", android.util.Base64.encodeToString(screenshot, android.util.Base64.NO_WRAP))
        val connection = java.net.URL("https://ibnalarabstore-telegram.onrender.com/api/phone-agent/ui-understanding")
            .openConnection() as java.net.HttpURLConnection
        try {
            connection.requestMethod = "POST"
            connection.connectTimeout = 9000
            connection.readTimeout = 20000
            connection.doOutput = true
            connection.setRequestProperty("Authorization", "Bearer $token")
            connection.setRequestProperty("Content-Type", "application/json; charset=utf-8")
            connection.setRequestProperty("Cache-Control", "no-store")
            connection.outputStream.use { it.write(payload.toString().toByteArray(Charsets.UTF_8)) }
            if (connection.responseCode !in 200..299) return null
            val raw = connection.inputStream.bufferedReader().use { it.readText().take(24000) }
            val json = org.json.JSONObject(raw)
            if (!json.optBoolean("ok")) return null
            val rawBounds = json.optJSONObject("targetBounds")
            val bounds = rawBounds?.let {
                val left = it.optDouble("left", -1.0).toFloat()
                val top = it.optDouble("top", -1.0).toFloat()
                val right = it.optDouble("right", -1.0).toFloat()
                val bottom = it.optDouble("bottom", -1.0).toFloat()
                if (left >= 0f && top >= 0f && right <= 1f && bottom <= 1f &&
                    right > left && bottom > top) RectF(left, top, right, bottom) else null
            }
            return UiUnderstandingResult(json.optString("screen", "unknown"),
                json.optDouble("confidence", 0.0).coerceIn(0.0, 1.0), json.optString("reason").take(180),
                json.optString("suggestedAction", "none"), json.optString("targetLabel").take(48), "gemini-cloud", bounds)
        } finally { connection.disconnect() }
    }
}
