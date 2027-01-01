package net.ibnalarabstore.yaahlanagent

import android.graphics.RectF

data class UiUnderstandingResult(
    val screen: String, val confidence: Double, val reason: String,
    val suggestedAction: String = "none", val targetLabel: String = "",
    val source: String = "local", val targetBounds: RectF? = null
)

class CloudUiReasoningException(val statusCode: Int) :
    java.io.IOException("Cloud UI reasoning HTTP $statusCode")

object HybridUiUnderstanding {
    private const val YAAHLAN_PACKAGE = "com.immomo.biz.yaahlan"

    fun local(snapshot: AgentUiSnapshot): UiUnderstandingResult {
        val labels = buildList {
            addAll(snapshot.texts)
            snapshot.elements.forEach {
                if (it.text.isNotBlank()) add(it.text)
                if (it.description.isNotBlank()) add(it.description)
            }
        }

        fun has(vararg options: String) = labels.any { candidate ->
            options.any { YaahlanUiBridge.matchesLabel(candidate, it) }
        }

        val profileTabVisible = has("أنا", "انا", "ملفي", "صفحتي")
        val profileTabClickable = snapshot.elements.any { element ->
            element.clickable && element.enabled &&
                (listOf(element.text, element.description).any { candidate ->
                    listOf("أنا", "انا", "ملفي", "صفحتي").any {
                        candidate.isNotBlank() && YaahlanUiBridge.matchesLabel(candidate, it)
                    }
                })
        }
        val secondaryTabCount = listOf(
            arrayOf("الألعاب", "الالعاب", "ألعاب", "العاب"),
            arrayOf("المجموعات", "مجموعة", "المجموعات"),
            arrayOf("الدردشات", "دردشات", "المحادثات")
        ).count { candidates -> has(*candidates) }

        if (has("معرف التحويل", "معرّف التحويل") && has("عدد الماسات", "الماس") &&
            has("تحويل") && has("رصيد حساب التاجر", "رصيد التاجر")
        ) {
            return UiUnderstandingResult("transfer", .99, "حقول التحويل ورصيد التاجر ظاهرة.")
        }

        if (has("مهمة يومية", "المهمة اليومية", "مكافأة يومية", "استلام المهمة")) {
            return UiUnderstandingResult("daily_task", .94, "ظهرت مؤشرات مهمة يومية.")
        }

        if (has("إعلان", "اعلان") && has("تخطي", "إغلاق الإعلان", "اغلاق الاعلان")) {
            return UiUnderstandingResult("advertisement", .96, "إعلان مع خيار تخطٍ ظاهر.", "dismiss_known_ad", "تخطي")
        }

        // The home tab bar can expose only some labels through accessibility.
        // Require Yaahlan's package plus multiple independent tab signals; only
        // offer a tap when the profile tab itself is visibly clickable.
        if (snapshot.packageName == YAAHLAN_PACKAGE && profileTabVisible && secondaryTabCount >= 1) {
            return UiUnderstandingResult(
                "home",
                if (profileTabClickable) .97 else .91,
                "تم التعرف على شريط التنقل من تبويب الملف الشخصي مع تبويب رئيسي آخر.",
                if (profileTabClickable) "open_profile" else "none",
                if (profileTabClickable) "أنا" else ""
            )
        }
        if (snapshot.packageName == YAAHLAN_PACKAGE && secondaryTabCount >= 3) {
            return UiUnderstandingResult(
                "home", .88,
                "ظهرت ثلاثة مؤشرات مستقلة من تبويبات الصفحة الرئيسية؛ لم يظهر هدف الملف الشخصي القابل للنقر.",
                "none"
            )
        }

        if (has("المساعد", "مساعد") &&
            (has("المحادثة", "الدعم", "المساعدة", "إرسال") || has("$"))
        ) {
            return UiUnderstandingResult("assistant", .90, "مؤشرات صفحة المساعد ظاهرة.")
        }

        if (has("\u0645\u062D\u0641\u0638\u062A\u064A", "المحفظة") &&
            has("الرصيد", "شحن", "سجل المعاملات", "المعاملات", "المساعد")
        ) {
            return UiUnderstandingResult("wallet", .93, "مؤشرات صفحة المحفظة ظاهرة.")
        }

        if (has("الملف الشخصي", "تعديل الملف", "الإعدادات الشخصية")) {
            return UiUnderstandingResult("profile", .90, "مؤشرات الملف الشخصي ظاهرة.")
        }

        if (has("موافق", "إلغاء", "اغلاق", "إغلاق") && snapshot.elements.any { it.clickable }) {
            return UiUnderstandingResult("popup", .72, "نافذة منبثقة محتملة؛ لا يتم إغلاقها تلقائياً.")
        }

        return UiUnderstandingResult("unknown", 0.0, "لم تكفِ الأدلة المحلية لتحديد الشاشة.")
    }

    fun remote(context: android.content.Context, snapshot: AgentUiSnapshot, screenshot: ByteArray?): UiUnderstandingResult? =
        remote(context, snapshot, screenshot, true)

    private fun remote(
        context: android.content.Context,
        snapshot: AgentUiSnapshot,
        screenshot: ByteArray?,
        allowRefreshRetry: Boolean
    ): UiUnderstandingResult? {
        val storedToken = AgentCredentialStore.load(context)?.takeIf { it.length >= 32 } ?: return null
        val token = AgentCredentialStore.tokenForRequest(storedToken)
        val elements = org.json.JSONArray()
        snapshot.elements.take(100).forEach { e ->
            elements.put(org.json.JSONObject()
                .put("text", e.text).put("description", e.description).put("className", e.className)
                .put("clickable", e.clickable).put("enabled", e.enabled)
                .put("bounds", org.json.JSONArray(listOf(e.left, e.top, e.right, e.bottom))))
        }
        val texts = org.json.JSONArray()
        snapshot.texts.take(120).forEach { texts.put(it.take(100)) }
        val payload = org.json.JSONObject().put("packageName", snapshot.packageName ?: "")
            .put("texts", texts).put("elements", elements)
        if (screenshot != null && screenshot.size <= 64 * 1024) {
            payload.put("screenshotBase64", android.util.Base64.encodeToString(screenshot, android.util.Base64.NO_WRAP))
        }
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
            val status = connection.responseCode
            if (status !in 200..299) {
                connection.errorStream?.close()
                if (status == 401 && allowRefreshRetry) {
                    AgentCredentialStore.refreshAfterUnauthorized(token)
                    return remote(context, snapshot, screenshot, false)
                }
                throw CloudUiReasoningException(status)
            }
            val raw = connection.inputStream.bufferedReader().use { it.readText().take(24000) }
            val json = org.json.JSONObject(raw)
            if (!json.optBoolean("ok")) return null
            if (json.has("cloudAvailable") && !json.optBoolean("cloudAvailable", true)) {
                throw CloudUiReasoningException(503)
            }
            val rawBounds = json.optJSONObject("targetBounds")
            val bounds = rawBounds?.let {
                val left = it.optDouble("left", -1.0).toFloat()
                val top = it.optDouble("top", -1.0).toFloat()
                val right = it.optDouble("right", -1.0).toFloat()
                val bottom = it.optDouble("bottom", -1.0).toFloat()
                if (left >= 0f && top >= 0f && right <= 1f && bottom <= 1f &&
                    right > left && bottom > top
                ) RectF(left, top, right, bottom) else null
            }
            return UiUnderstandingResult(
                json.optString("screen", "unknown"),
                json.optDouble("confidence", 0.0).coerceIn(0.0, 1.0),
                json.optString("reason").take(180),
                json.optString("suggestedAction", "none"),
                json.optString("targetLabel").take(48),
                "cloud",
                bounds
            )
        } finally {
            connection.disconnect()
        }
    }
}
