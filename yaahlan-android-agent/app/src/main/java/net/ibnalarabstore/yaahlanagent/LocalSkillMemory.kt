package net.ibnalarabstore.yaahlanagent

import android.content.Context
import android.os.SystemClock
import org.json.JSONArray
import org.json.JSONObject

/**
 * Append-only local memory of verified navigation skills. A skill is a transition:
 * exact source-screen signature -> one allowlisted click -> exact observed result-screen signature.
 * A candidate is executable only after independent recordings agree on the same transition.
 */
internal object LocalSkillMemory {
    private const val PREFS = "yaahlan_verified_skill_memory"
    private const val KEY_TRANSITIONS = "verified_navigation_transitions"
    private val safeTargets = setOf("أنا", "المحفظة", "المساعد")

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
            if (action.optString("packageName") != "com.immomo.biz.yaahlan" ||
                action.optString("actionType") != "click" ||
                label !in safeTargets ||
                !action.optBoolean("resultVerified", false) ||
                sourceKey.isBlank() || sourceLayoutKey.isBlank() ||
                resultKey.isBlank() || resultLayoutKey.isBlank() ||
                sourceKey == resultKey || sourceLayoutKey == resultLayoutKey
            ) continue
            val dedupeKey = "$recordingId|${action.optLong("atMs")}|$sourceKey"
            if (!existing.add(dedupeKey)) continue
            val skill = JSONObject().apply {
                put("recordingId", recordingId)
                put("screenKey", sourceKey)
                put("layoutKey", sourceLayoutKey)
                put("targetLabel", label)
                put("actionType", "click")
                put("resultScreenKey", resultKey)
                put("resultLayoutKey", resultLayoutKey)
                put("resultVerified", true)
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
    fun findNextNavigationSkill(
        context: Context,
        currentMarkers: List<String>,
        currentLayoutKey: String,
        allowedTargets: Set<String>
    ): LearnedNavigationDecision? {
        val markers = currentMarkers.distinct().sorted()
        val age = SystemClock.elapsedRealtime() - YaahlanAccessibilityService.latestSnapshotAt
        if (markers.size < 2 || currentLayoutKey.isBlank() || age !in 0..1_500L) return null
        val currentKey = LearnedNavigationPolicy.signature(markers)
        val transitions = JSONArray(
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .getString(KEY_TRANSITIONS, "[]") ?: "[]"
        )
        val observations = mutableListOf<LearnedNavigationObservation>()
        for (index in 0 until transitions.length()) {
            val skill = transitions.optJSONObject(index) ?: continue
            if (!skill.optBoolean("resultVerified", false)) continue
            observations += LearnedNavigationObservation(
                recordingId = skill.optString("recordingId"),
                screenKey = skill.optString("screenKey"),
                layoutKey = skill.optString("layoutKey"),
                targetLabel = skill.optString("targetLabel"),
                resultScreenKey = skill.optString("resultScreenKey"),
                resultLayoutKey = skill.optString("resultLayoutKey"),
                resultVerified = true,
                left = skill.optDouble("left", Double.NaN).takeIf { it.isFinite() },
                top = skill.optDouble("top", Double.NaN).takeIf { it.isFinite() },
                right = skill.optDouble("right", Double.NaN).takeIf { it.isFinite() },
                bottom = skill.optDouble("bottom", Double.NaN).takeIf { it.isFinite() }
            )
        }
        return LearnedNavigationPolicy.choose(currentKey, currentLayoutKey, allowedTargets, observations)
    }

    @Synchronized
    fun summary(context: Context): String {
        val transitions = JSONArray(
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .getString(KEY_TRANSITIONS, "[]") ?: "[]"
        )
        val recordings = linkedSetOf<String>()
        val screens = linkedSetOf<String>()
        for (index in 0 until transitions.length()) {
            val item = transitions.optJSONObject(index) ?: continue
            if (!item.optBoolean("resultVerified", false)) continue
            recordings += item.optString("recordingId")
            screens += item.optString("screenKey")
        }
        return "ذاكرة المهارات المحلية: ${transitions.length()} انتقالاً موثقاً من ${recordings.size} تسجيلات، عبر ${screens.size} شاشات مصدر. لا تُنفذ المهارة إلا عند تطابق الشاشة واتفاق تسجيلين مستقلين."
    }
}
