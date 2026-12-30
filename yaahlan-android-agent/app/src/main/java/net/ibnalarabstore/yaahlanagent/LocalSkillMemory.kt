package net.ibnalarabstore.yaahlanagent

import android.content.Context
import android.os.SystemClock
import org.json.JSONArray
import org.json.JSONObject

/**
 * Private local memory of verified navigation-only skills. It never stores credentials,
 * recipient IDs, aliases, arbitrary OCR text, or values typed into forms.
 */
internal object LocalSkillMemory {
    private const val PREFS = "yaahlan_verified_skill_memory"
    private const val KEY_TRANSITIONS = "verified_navigation_transitions"
    private const val SUCCESS_CONDITION = "result_screen_and_layout_match"
    private const val SAFE_FALLBACK = "stop_without_additional_click"
    private val safeTargets = setOf(
        "أنا", "المحفظة", "المساعد", "شحن", "تفاصيل الماسات", "رجوع", "إغلاق",
        "الألعاب", "ألعاب", "الغرف", "الرسائل", "المنشورات",
        "المجموعات", "الدردشات", "المحادثات"
    )

    @Synchronized
    fun ingestRecording(context: Context, recordingId: String, actions: JSONArray): Int {
        if (recordingId.isBlank()) return 0
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val transitions = JSONArray(prefs.getString(KEY_TRANSITIONS, "[]") ?: "[]")
        val existing = (0 until transitions.length()).mapNotNull { transitions.optJSONObject(it) }
            .map { it.optString("recordingId") + "|" + it.optLong("atMs") + "|" + it.optString("screenKey") }
            .toMutableSet()
        var added = 0
        for (index in 0 until actions.length()) {
            val action = actions.optJSONObject(index) ?: continue
            val label = action.optString("label")
            val sourceKey = action.optString("screenKey")
            val sourceLayoutKey = action.optString("layoutKey")
            val resultKey = action.optString("resultScreenKey")
            val resultLayoutKey = action.optString("resultLayoutKey")
            val elementClass = action.optString("elementClassName")
            val elementClickable = action.optBoolean("elementClickable", false)
            val elementEnabled = action.optBoolean("elementEnabled", false)
            val expectedText = action.optString("elementText")
            val expectedDescription = action.optString("elementDescription")
            val packageName = action.optString("packageName")
            val actionType = action.optString("actionType")
            val isYaahlanClick = packageName == "com.immomo.biz.yaahlan" &&
                actionType == "click" && label in safeTargets &&
                expectedText == label &&
                (expectedDescription.isBlank() || expectedDescription == label) &&
                elementClass.isNotBlank() && elementClickable && elementEnabled
            val isLauncherScroll = packageName.isNotBlank() &&
                packageName != "com.immomo.biz.yaahlan" &&
                actionType in setOf("launcher_scroll_forward", "launcher_scroll_backward") &&
                label == actionType && action.optBoolean("elementScrollable", false) && elementEnabled &&
                elementClass.isNotBlank()
            val isLauncherDirectionalPageAction = packageName.isNotBlank() &&
                packageName != "com.immomo.biz.yaahlan" &&
                actionType in setOf(
                    "launcher_scroll_left", "launcher_scroll_right",
                    "launcher_page_left", "launcher_page_right"
                ) && label == actionType && elementEnabled && elementClass.isNotBlank()
            val isLauncherDrawerClick = packageName.isNotBlank() &&
                packageName != "com.immomo.biz.yaahlan" &&
                actionType == "launcher_open_drawer" && label == actionType &&
                TrainingRecordSanitizer.safeLauncherDrawerLabel(expectedText) != null &&
                elementClickable && elementEnabled && elementClass.isNotBlank()
            if ((!isYaahlanClick && !isLauncherScroll && !isLauncherDirectionalPageAction && !isLauncherDrawerClick) ||
                !action.optBoolean("resultVerified", false) ||
                sourceKey.isBlank() || sourceLayoutKey.isBlank() ||
                resultKey.isBlank() || resultLayoutKey.isBlank() ||
                sourceKey == resultKey || sourceLayoutKey == resultLayoutKey
            ) continue
            val dedupeKey = "$recordingId|${action.optLong("atMs")}|$sourceKey"
            if (!existing.add(dedupeKey)) continue
            val skill = JSONObject().apply {
                put("recordingId", recordingId)
                put("packageName", packageName)
                put("screenKey", sourceKey)
                put("screenMarkers", action.optJSONArray("screenMarkers") ?: JSONArray())
                put("layoutKey", sourceLayoutKey)
                put("actionType", actionType)
                put("targetLabel", label)
                put("expectedText", expectedText)
                put("expectedDescription", expectedDescription)
                put("elementClassName", elementClass)
                put("elementClickable", elementClickable)
                put("elementEnabled", elementEnabled)
                put("elementScrollable", action.optBoolean("elementScrollable", false))
                put("resultScreenKey", resultKey)
                put("resultScreenMarkers", action.optJSONArray("resultScreenMarkers") ?: JSONArray())
                put("resultLayoutKey", resultLayoutKey)
                put("successCondition", SUCCESS_CONDITION)
                put("timeoutMs", 10_000L)
                put("safeFallback", SAFE_FALLBACK)
                put("resultVerified", true)
                put("successCount", 1)
                put("failureCount", 0)
                put("lastVerifiedAt", System.currentTimeMillis())
                put("atMs", action.optLong("atMs"))
                put("createdAt", System.currentTimeMillis())
                for (bound in listOf("left", "top", "right", "bottom")) {
                    if (action.has(bound)) put(bound, action.optDouble(bound))
                }
            }
            transitions.put(skill)
            added++
        }
        if (added > 0) prefs.edit().putString(KEY_TRANSITIONS, transitions.toString()).commit()
        return added
    }

    @Synchronized
    fun recordAttempt(context: Context, decision: LearnedNavigationDecision, succeeded: Boolean) {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val transitions = JSONArray(prefs.getString(KEY_TRANSITIONS, "[]") ?: "[]")
        val representative = (0 until transitions.length()).mapNotNull { transitions.optJSONObject(it) }
            .firstOrNull {
                it.optString("packageName").ifBlank { "com.immomo.biz.yaahlan" } == decision.packageName &&
                    it.optString("screenKey") == decision.sourceScreenKey &&
                    it.optString("layoutKey") == decision.sourceLayoutKey &&
                    it.optString("targetLabel") == decision.label &&
                    it.optString("resultScreenKey") == decision.expectedResultScreenKey &&
                    it.optString("resultLayoutKey") == decision.expectedResultLayoutKey
            } ?: return
        val key = if (succeeded) "successCount" else "failureCount"
        representative.put(key, representative.optInt(key) + 1)
        representative.put("lastVerifiedAt", System.currentTimeMillis())
        prefs.edit().putString(KEY_TRANSITIONS, transitions.toString()).commit()
    }

    @Synchronized
    fun findNextNavigationSkill(
        context: Context,
        currentMarkers: List<String>,
        currentLayoutKey: String,
        allowedTargets: Set<String>,
        packageName: String = "com.immomo.biz.yaahlan",
        snapshotAt: Long = YaahlanAccessibilityService.latestSnapshotAt
    ): LearnedNavigationDecision? {
        val markers = currentMarkers.distinct().sorted()
        val age = SystemClock.elapsedRealtime() - snapshotAt
        if (markers.size < 2 || currentLayoutKey.isBlank() || age !in 0..1_500L) return null
        val currentKey = LearnedNavigationPolicy.signature(markers)
        val transitions = JSONArray(
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .getString(KEY_TRANSITIONS, "[]") ?: "[]"
        )
        val observations = mutableListOf<LearnedNavigationObservation>()
        for (index in 0 until transitions.length()) {
            val skill = transitions.optJSONObject(index) ?: continue
            val skillPackageName = skill.optString("packageName").ifBlank { "com.immomo.biz.yaahlan" }
            if (!skill.optBoolean("resultVerified", false) || skillPackageName != packageName) continue
            observations += LearnedNavigationObservation(
                recordingId = skill.optString("recordingId"),
                packageName = skillPackageName,
                screenKey = skill.optString("screenKey"),
                layoutKey = skill.optString("layoutKey"),
                targetLabel = skill.optString("targetLabel"),
                resultScreenKey = skill.optString("resultScreenKey"),
                resultLayoutKey = skill.optString("resultLayoutKey"),
                resultVerified = true,
                expectedText = skill.optString("expectedText"),
                expectedDescription = skill.optString("expectedDescription"),
                elementClassName = skill.optString("elementClassName"),
                elementClickable = skill.optBoolean("elementClickable", false),
                elementEnabled = skill.optBoolean("elementEnabled", false),
                elementScrollable = skill.optBoolean("elementScrollable", false),
                actionType = skill.optString("actionType"),
                successCondition = skill.optString("successCondition"),
                timeoutMs = skill.optLong("timeoutMs"),
                safeFallback = skill.optString("safeFallback"),
                successCount = skill.optInt("successCount"),
                failureCount = skill.optInt("failureCount"),
                lastVerifiedAt = skill.optLong("lastVerifiedAt"),
                left = skill.optDouble("left", Double.NaN).takeIf { it.isFinite() },
                top = skill.optDouble("top", Double.NaN).takeIf { it.isFinite() },
                right = skill.optDouble("right", Double.NaN).takeIf { it.isFinite() },
                bottom = skill.optDouble("bottom", Double.NaN).takeIf { it.isFinite() }
            )
        }
        return LearnedNavigationPolicy.choose(currentKey, currentLayoutKey, allowedTargets, observations, packageName)
    }

    @Synchronized
    fun summary(context: Context): String {
        val transitions = JSONArray(
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .getString(KEY_TRANSITIONS, "[]") ?: "[]"
        )
        val recordings = linkedSetOf<String>()
        val screens = linkedSetOf<String>()
        var verifiedCount = 0
        var successes = 0
        var failures = 0
        var lastVerifiedAt = 0L
        for (index in 0 until transitions.length()) {
            val item = transitions.optJSONObject(index) ?: continue
            if (!item.optBoolean("resultVerified", false)) continue
            verifiedCount++
            recordings += item.optString("recordingId")
            screens += item.optString("screenKey")
            successes += item.optInt("successCount")
            failures += item.optInt("failureCount")
            lastVerifiedAt = maxOf(lastVerifiedAt, item.optLong("lastVerifiedAt"))
        }
        val last = if (lastVerifiedAt > 0L) {
            java.text.SimpleDateFormat("yyyy-MM-dd HH:mm:ss", java.util.Locale.US)
                .format(java.util.Date(lastVerifiedAt))
        } else "لم يُتحقق بعد أثناء التشغيل"
        return "ذاكرة المهارات المحلية: $verifiedCount انتقالاً موثقاً من ${recordings.size} تسجيلات، عبر ${screens.size} شاشات مصدر. نجاحات موثقة: $successes؛ إخفاقات: $failures؛ آخر تحقق: $last. لا تنفذ إلا مهارات التنقل الموثقة المطابقة لهوية الحزمة والشاشة الحالية."
    }
}
