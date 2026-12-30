package net.ibnalarabstore.yaahlanagent

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest

/** Persistent local memory of allowlisted Yaahlan UI states and recovery outcomes. */
object SelfLearningMemory {
    private const val PREFS = "yaahlan_self_learning_memory"
    private const val KEY_STATES = "states"
    private const val KEY_RECOVERIES = "recoveries"
    private const val MAX_STATES = 120
    private const val MAX_RECOVERIES = 80
    private const val TARGET_PACKAGE = "com.immomo.biz.yaahlan"

    private val allowedScreens = setOf("home", "profile", "wallet", "assistant", "popup",
        "unknown", "room", "ad", "transfer", "messages", "games")
    private val allowedMarkers = setOf("أنا", "المحفظة", "المساعد", "معرّف التحويل",
        "عدد الماسات", "تحويل", "إعلان", "تخطي", "إغلاق", "تصغير", "الغرفة", "الروم",
        "مغادرة الغرفة", "الألعاب", "الغرف", "الرسائل", "الدردشات", "تفاصيل الماسات",
        "رصيد حساب التاجر", "الحصول على الاسم المستعار", "إلغاء", "موافق")

    @Synchronized
    fun observe(context: Context, screen: String, markers: List<String>) {
        val safeScreen = screen.takeIf { it in allowedScreens } ?: "unknown"
        val safeMarkers = markers.filter { it in allowedMarkers }.distinct().sorted().take(24)
        if (safeMarkers.isEmpty() && safeScreen == "unknown") return
        val signature = signature(safeScreen, safeMarkers)
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val states = readArray(prefs.getString(KEY_STATES, "[]"))
        var found: JSONObject? = null
        for (index in 0 until states.length()) {
            val candidate = states.optJSONObject(index) ?: continue
            if (candidate.optString("signature") == signature) { found = candidate; break }
        }
        val now = System.currentTimeMillis()
        val record = found ?: JSONObject().apply {
            put("signature", signature); put("screen", safeScreen)
            put("markers", JSONArray(safeMarkers)); put("observations", 0); put("firstSeenAt", now)
        }
        record.put("observations", record.optInt("observations") + 1)
        record.put("lastSeenAt", now)
        if (found == null) {
            states.put(record)
            while (states.length() > MAX_STATES) states.remove(0)
        }
        prefs.edit().putString(KEY_STATES, states.toString()).apply()
    }

    @Synchronized
    fun recordForegroundChange(context: Context, packageName: String) {
        // Store only a boolean; never inspect or retain another app's name or content.
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putBoolean("yaahlan_foreground", packageName == TARGET_PACKAGE)
            .putLong("foreground_changed_at", System.currentTimeMillis()).apply()
    }

    @Synchronized
    fun recordRecovery(context: Context, action: UiRecoveryAction, succeeded: Boolean) {
        if (action == UiRecoveryAction.NONE || action == UiRecoveryAction.BLOCKED) return
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val recoveries = readArray(prefs.getString(KEY_RECOVERIES, "[]"))
        var record: JSONObject? = null
        for (index in 0 until recoveries.length()) {
            val candidate = recoveries.optJSONObject(index) ?: continue
            if (candidate.optString("action") == action.name) { record = candidate; break }
        }
        val item = record ?: JSONObject().put("action", action.name).put("successes", 0).put("failures", 0)
        val field = if (succeeded) "successes" else "failures"
        item.put(field, item.optInt(field) + 1)
        item.put("lastAttemptAt", System.currentTimeMillis())
        if (record == null) {
            recoveries.put(item)
            while (recoveries.length() > MAX_RECOVERIES) recoveries.remove(0)
        }
        prefs.edit().putString(KEY_RECOVERIES, recoveries.toString()).apply()
    }

    @Synchronized
    fun summary(context: Context): String {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val states = readArray(prefs.getString(KEY_STATES, "[]"))
        val recoveries = readArray(prefs.getString(KEY_RECOVERIES, "[]"))
        var observations = 0
        for (index in 0 until states.length()) observations += states.optJSONObject(index)?.optInt("observations", 0) ?: 0
        val actions = (0 until recoveries.length()).mapNotNull { recoveries.optJSONObject(it) }
        val success = actions.sumOf { it.optInt("successes", 0) }
        val failure = actions.sumOf { it.optInt("failures", 0) }
        val foreground = if (prefs.getBoolean("yaahlan_foreground", false)) "ياهلا في المقدمة" else "ياهلا ليس في المقدمة حالياً"
        return "ذاكرة التعلّم الذاتي: ${states.length()} حالة واجهة محفوظة، ${observations} ملاحظة، ${success} استعادة ناجحة، ${failure} إخفاقات؛ ${foreground}. الملاحظات تحدد الحالة فقط ولا تمنح إذناً لتنفيذ إجراء مالي."
    }

    private fun readArray(raw: String?): JSONArray =
        try { JSONArray(raw ?: "[]") } catch (_: Exception) { JSONArray() }

    private fun signature(screen: String, markers: List<String>): String {
        val bytes = MessageDigest.getInstance("SHA-256")
            .digest((screen + "|" + markers.joinToString("|")).toByteArray(Charsets.UTF_8))
        return bytes.joinToString("") { "%02x".format(it) }
    }
}
