package net.ibnalarabstore.yaahlanagent

import android.content.Context
import android.os.SystemClock
import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest
import kotlin.math.min

/** Local-only UI learning. Only allowlisted, non-personal interface labels are stored. */
object LocalUiLearningStore {
    private const val PREFS = "yaahlan_local_ui_learning"
    private const val MAX_SNAPSHOT_AGE_MS = 120_000L

    private val navigationOnlyLabels = setOf("أنا", "محفظتي", "المساعد")

    private val safeLabels = setOf(
        "أنا", "محفظتي", "المساعد", "معرّف التحويل", "عدد الماسات", "تحويل",
        "تخطي", "شراء", "عرض", "إلغاء", "إغلاق", "موافق", "تم", "التالي",
        "رجوع", "رصيد", "مهمة", "مكافأة", "يومية", "السبت", "الأحد",
        "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "إكمال",
        "استلام", "هدية", "تأكيد", "إعلان"
    )

    private var lastObservedKey: String? = null
    private var lastObservedAt = 0L

    @Synchronized
    fun observe(context: Context, visibleLabels: List<String>) {
        val markers = sanitize(visibleLabels)
        if (markers.isEmpty()) return
        val now = SystemClock.elapsedRealtime()
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val exactKey = signature(markers)
        // Avoid a full learned-record scan for repeated accessibility events on
        // the same exact UI snapshot during the observation throttle window.
        if (exactKey == lastObservedKey && now - lastObservedAt < 10_000L) return
        val matched = findConfidentMatch(prefs, markers)
        val key = if (prefs.contains(exactKey)) exactKey else matched?.key ?: exactKey
        if (key == lastObservedKey && now - lastObservedAt < 10_000L) return
        lastObservedKey = key
        lastObservedAt = now

        val record = readRecord(prefs.getString(key, null))
        val observations = record.optInt("observations", 0) + 1
        if (!record.has("markers")) record.put("markers", JSONArray(markers))
        addObservedVariant(record, markers)
        record.put("observations", observations)
        if (!record.optBoolean("userConfirmed", false)) {
            record.put("confidence", min(0.90, 0.35 + observations * 0.05))
        }
        prefs.edit().putString(key, record.toString()).apply()
    }

    @Synchronized
    fun teachCurrentScreen(context: Context, category: String): Boolean {
        val safeCategory = category.trim()
        if (safeCategory.length !in 1..40 ||
            !safeCategory.matches(Regex("[\\p{L}\\p{M}][\\p{L}\\p{M} _—-]{0,39}"))
        ) return false
        val age = SystemClock.elapsedRealtime() - YaahlanAccessibilityService.latestSnapshotAt
        if (age < 0 || age > MAX_SNAPSHOT_AGE_MS) return false
        val markers = sanitize(YaahlanAccessibilityService.latestSafeUiMarkers)
        if (markers.isEmpty() || markers.none { it !in navigationOnlyLabels }) return false

        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val exactKey = signature(markers)
        val matched = findConfidentMatch(prefs, markers)
        val key = if (prefs.contains(exactKey)) exactKey else matched?.key ?: exactKey
        val record = readRecord(prefs.getString(key, null))
        if (!record.has("markers")) record.put("markers", JSONArray(markers))
        addObservedVariant(record, markers)
        val previousCategory = record.optString("category")
        if (record.optBoolean("userConfirmed", false) &&
            previousCategory.isNotBlank() && previousCategory != safeCategory
        ) {
            record.put("previousCategory", previousCategory)
            record.put("correctionCount", record.optInt("correctionCount", 0) + 1)
            record.put("lastCorrectedAt", System.currentTimeMillis())
        }
        record.put("category", safeCategory)
        record.put("userConfirmed", true)
        record.put("confidence", 1.0)
        record.put("observations", maxOf(1, record.optInt("observations", 0)))
        prefs.edit().putString(key, record.toString()).apply()
        return true
    }

    fun categoryForCurrentScreen(context: Context, visibleLabels: List<String>): String? {
        val markers = sanitize(visibleLabels)
        if (markers.isEmpty()) return null
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val exact = readRecord(prefs.getString(signature(markers), null))
        if (exact.optBoolean("userConfirmed", false) && exact.optString("category").isNotBlank()) {
            return exact.optString("category")
        }
        return findConfidentMatch(prefs, markers)?.category
    }

    fun currentSummary(context: Context): String {
        val age = SystemClock.elapsedRealtime() - YaahlanAccessibilityService.latestSnapshotAt
        val markers = sanitize(YaahlanAccessibilityService.latestSafeUiMarkers)
        if (age < 0 || age > MAX_SNAPSHOT_AGE_MS || markers.isEmpty()) {
            return "التعلّم المحلي: بانتظار قراءة واجهة حديثة من ياهلا شات."
        }
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val exact = readRecord(prefs.getString(signature(markers), null))
        val exactConfirmed = exact.optBoolean("userConfirmed", false)
        val fuzzyMatch = if (exactConfirmed) null else findConfidentMatch(prefs, markers)
        val record = if (exactConfirmed) exact else fuzzyMatch?.record ?: exact
        val category = record.optString("category")
        return if (category.isNotBlank() && record.optBoolean("userConfirmed", false)) {
            val corrections = record.optInt("correctionCount", 0)
            val correctionNote = if (corrections > 0) " — تم تصحيحها $corrections مرة مع الاحتفاظ بالتعلم السابق." else ""
            val matchNote = if (exactConfirmed) "تطابق دقيق" else "تشابه واجهة ${((fuzzyMatch?.score ?: 0.0) * 100).toInt()}٪"
            "التعلّم المحلي: «$category» — $matchNote$correctionNote"
        } else {
            val confidence = (record.optDouble("confidence", 0.0) * 100).toInt()
            "التعلّم المحلي: رصد ${markers.joinToString("، ")} — ثقة ملاحظة $confidence٪؛ لم يعتمد المستخدم تصنيفها بعد."
        }
    }

    private data class LearnedMatch(
        val key: String,
        val category: String,
        val score: Double,
        val record: JSONObject
    )

    /**
     * Conservative fuzzy matching for UI layouts whose safe labels vary slightly.
     * Requires at least two shared non-navigation markers and a clear category margin.
     * Ambiguous screens remain unclassified.
     */
    private fun findConfidentMatch(
        prefs: android.content.SharedPreferences,
        currentMarkers: List<String>
    ): LearnedMatch? {
        val current = currentMarkers.filter { it !in navigationOnlyLabels }.toSet()
        if (current.size < 2) return null

        val bestByCategory = mutableMapOf<String, LearnedMatch>()
        for ((key, raw) in prefs.all) {
            if (raw !is String) continue
            val record = readRecord(raw)
            if (!record.optBoolean("userConfirmed", false)) continue
            val category = record.optString("category")
            if (category.isBlank()) continue

            val variants = mutableListOf<Set<String>>()
            val primary = record.optJSONArray("markers") ?: JSONArray()
            variants.add((0 until primary.length()).mapNotNull { primary.optString(it).takeIf { value -> value.isNotBlank() } }
                .filter { it !in navigationOnlyLabels }.toSet())
            val savedVariants = record.optJSONArray("observedVariants") ?: JSONArray()
            for (index in 0 until savedVariants.length()) {
                val array = savedVariants.optJSONArray(index) ?: continue
                variants.add((0 until array.length()).mapNotNull { array.optString(it).takeIf { value -> value.isNotBlank() } }
                    .filter { it !in navigationOnlyLabels }.toSet())
            }

            val score = variants.filter { it.isNotEmpty() }.maxOfOrNull { saved ->
                val shared = current.intersect(saved).size
                if (shared < 2) 0.0 else (2.0 * shared) / (current.size + saved.size)
            } ?: 0.0
            if (score < 0.82) continue
            val previous = bestByCategory[category]
            if (previous == null || score > previous.score) {
                bestByCategory[category] = LearnedMatch(key, category, score, record)
            }
        }

        val ranked = bestByCategory.values.sortedByDescending { it.score }
        val best = ranked.firstOrNull() ?: return null
        val runnerUp = ranked.getOrNull(1)
        if (runnerUp != null && best.score - runnerUp.score < 0.12) return null
        return best
    }

    private fun addObservedVariant(record: JSONObject, markers: List<String>) {
        val variants = record.optJSONArray("observedVariants") ?: JSONArray()
        val candidate = JSONArray(markers)
        val candidateKey = markers.joinToString("|")
        val alreadyStored = (0 until variants.length()).any { index ->
            val existing = variants.optJSONArray(index) ?: return@any false
            (0 until existing.length()).map { existing.optString(it) }.joinToString("|") == candidateKey
        }
        val primary = record.optJSONArray("markers") ?: JSONArray()
        val primaryKey = (0 until primary.length()).map { primary.optString(it) }.joinToString("|")
        if (!alreadyStored && candidateKey != primaryKey) {
            variants.put(candidate)
            record.put("observedVariants", variants)
        }
    }

    private fun sanitize(labels: List<String>): List<String> =
        labels.map { it.trim().replace(Regex("\\s+"), " ") }
            .filter { it in safeLabels }
            .distinct()
            .sorted()

    private fun signature(markers: List<String>): String {
        val bytes = MessageDigest.getInstance("SHA-256")
            .digest(markers.joinToString("|").toByteArray(Charsets.UTF_8))
        return bytes.joinToString("") { "%02x".format(it) }
    }

    private fun readRecord(raw: String?): JSONObject =
        try { if (raw.isNullOrBlank()) JSONObject() else JSONObject(raw) }
        catch (_: Exception) { JSONObject() }
}
