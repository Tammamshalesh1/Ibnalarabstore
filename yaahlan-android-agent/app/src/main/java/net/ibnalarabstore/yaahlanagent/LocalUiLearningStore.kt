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

    private val navigationOnlyLabels = setOf("أنا", "المحفظة", "المساعد")

    private val safeLabels = setOf(
        "أنا", "المحفظة", "المساعد", "معرّف التحويل", "عدد الماسات", "تحويل",
        "تخطي", "شراء", "عرض", "إلغاء", "إغلاق", "موافق", "تم", "التالي",
        "رجوع", "رصيد", "الرصيد", "رصيد حساب التاجر", "الرصيد الحالي", "مهمة", "مكافأة", "يومية", "السبت", "الأحد",
        "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "إكمال",
        "استلام", "هدية", "تأكيد", "إعلان", "الملف الشخصي", "تعديل الملف",
        "الإعدادات الشخصية", "إعدادات", "الإعدادات", "سجل المعاملات",
        "المعاملات", "شحن", "تفاصيل الماسات", "المحادثة", "الدعم",
        "المساعدة", "إرسال", "الألعاب", "ألعاب", "المجموعات", "الدردشات",
        "المحادثات", "المستوى", "المتابعون", "الأصدقاء", "بحث", "استعلام",
        "الحصول على الاسم المستعار", "اسم المستخدم", "معرّف المستخدم",
        "المستخدم غير موجود", "تم بنجاح", "الغرف", "الرسائل", "تصغير",
        "مغادرة الغرفة", "الغرفة", "الروم", "غرفة صوتية", "إعلان ممول", "إغلاق الإعلان"
    )

    private var lastObservedKey: String? = null
    private var lastObservedAt = 0L

    // Process-local inverted index. The complete learning records remain in SharedPreferences;
    // this index only accelerates lookup and is rebuilt from those records after process restart.
    private data class IndexedRecord(
        val key: String,
        val category: String,
        val variants: List<Set<String>>,
        val record: JSONObject
    )

    private var indexReady = false
    private val indexedRecords = mutableMapOf<String, IndexedRecord>()
    private val keysByMarker = mutableMapOf<String, MutableSet<String>>()

    @Synchronized
    fun observe(
        context: Context,
        visibleLabels: List<String>,
        allowRapidUpdates: Boolean = false,
        fromVideo: Boolean = false
    ): Boolean {
        val markers = sanitize(visibleLabels)
        if (markers.isEmpty()) return false
        val now = SystemClock.elapsedRealtime()
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val exactKey = signature(markers)
        // Avoid even an index lookup for repeated accessibility events on the same snapshot.
        if (!allowRapidUpdates && exactKey == lastObservedKey && now - lastObservedAt < 10_000L) return false
        val matched = findConfidentMatch(prefs, markers)
        val key = if (prefs.contains(exactKey)) exactKey else matched?.key ?: exactKey
        if (!allowRapidUpdates && key == lastObservedKey && now - lastObservedAt < 10_000L) return false
        lastObservedKey = key
        lastObservedAt = now

        val record = readRecord(prefs.getString(key, null))
        val observations = record.optInt("observations", 0) + 1
        if (!record.has("markers")) record.put("markers", JSONArray(markers))
        addObservedVariant(record, markers)
        record.put("observations", observations)
        if (fromVideo) record.put("videoObserved", true)
        if (!record.optBoolean("userConfirmed", false)) {
            record.put("confidence", min(0.90, 0.35 + observations * 0.05))
        }
        prefs.edit().putString(key, record.toString()).apply()
        if (record.optBoolean("userConfirmed", false)) refreshIndexedRecord(key, record)
        return true
    }

    @Synchronized
    fun matchesVideoObservedPattern(context: Context, visibleLabels: List<String>): Boolean {
        val current = sanitize(visibleLabels).toSet()
        if (current.size < 2) return false
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        for (key in prefs.all.keys) {
            if (!key.matches(Regex("[a-f0-9]{64}"))) continue
            val record = readRecord(prefs.getString(key, null))
            if (!record.optBoolean("videoObserved", false)) continue
            val savedArray = record.optJSONArray("markers") ?: continue
            val saved = sanitize((0 until savedArray.length()).map { savedArray.optString(it) }).toSet()
            val overlap = current.intersect(saved).size
            val denominator = min(current.size, saved.size)
            if (denominator >= 2 && overlap >= 2 && overlap.toDouble() / denominator >= 0.75) return true
        }
        return false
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
            val correctedAt = System.currentTimeMillis()
            record.put("previousCategory", previousCategory)
            record.put("correctionCount", record.optInt("correctionCount", 0) + 1)
            record.put("lastCorrectedAt", correctedAt)
            val correctionHistory = record.optJSONArray("correctionHistory") ?: JSONArray()
            correctionHistory.put(
                JSONObject()
                    .put("fromCategory", previousCategory)
                    .put("toCategory", safeCategory)
                    .put("correctedAt", correctedAt)
            )
            record.put("correctionHistory", correctionHistory)
        }
        record.put("category", safeCategory)
        record.put("userConfirmed", true)
        record.put("confidence", 1.0)
        record.put("observations", maxOf(1, record.optInt("observations", 0)))
        prefs.edit().putString(key, record.toString()).apply()
        refreshIndexedRecord(key, record)
        return true
    }

    @Synchronized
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

    @Synchronized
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
     * Candidate records are selected through marker postings instead of reparsing every
     * saved JSON record on each lookup. All stored records and variants remain untouched.
     */
    private fun findConfidentMatch(
        prefs: android.content.SharedPreferences,
        currentMarkers: List<String>
    ): LearnedMatch? {
        val current = currentMarkers.filter { it !in navigationOnlyLabels }.toSet()
        if (current.size < 2) return null
        ensureIndex(prefs)

        val candidateKeys = linkedSetOf<String>()
        for (marker in current) keysByMarker[marker]?.let(candidateKeys::addAll)
        if (candidateKeys.isEmpty()) return null

        val bestByCategory = mutableMapOf<String, LearnedMatch>()
        for (key in candidateKeys) {
            val indexed = indexedRecords[key] ?: continue
            val score = indexed.variants.maxOfOrNull { saved ->
                val shared = current.intersect(saved).size
                if (shared < 2) 0.0 else (2.0 * shared) / (current.size + saved.size)
            } ?: 0.0
            if (score < 0.82) continue
            val previous = bestByCategory[indexed.category]
            if (previous == null || score > previous.score) {
                bestByCategory[indexed.category] =
                    LearnedMatch(key, indexed.category, score, indexed.record)
            }
        }

        val ranked = bestByCategory.values.sortedByDescending { it.score }
        val best = ranked.firstOrNull() ?: return null
        val runnerUp = ranked.getOrNull(1)
        if (runnerUp != null && best.score - runnerUp.score < 0.12) return null
        return best
    }

    @Synchronized
    private fun ensureIndex(prefs: android.content.SharedPreferences) {
        if (indexReady) return
        indexedRecords.clear()
        keysByMarker.clear()
        for ((key, raw) in prefs.all) {
            if (raw !is String || !key.matches(Regex("^[0-9a-f]{64}$"))) continue
            val record = readRecord(raw)
            if (!record.optBoolean("userConfirmed", false)) continue
            addToIndex(key, record)
        }
        indexReady = true
    }

    @Synchronized
    private fun refreshIndexedRecord(key: String, record: JSONObject) {
        if (!indexReady) return
        removeFromIndex(key)
        if (record.optBoolean("userConfirmed", false)) addToIndex(key, record)
    }

    private fun addToIndex(key: String, record: JSONObject) {
        val category = record.optString("category")
        if (category.isBlank()) return
        val variants = mutableListOf<Set<String>>()
        val primary = record.optJSONArray("markers") ?: JSONArray()
        val primaryMarkers = (0 until primary.length())
            .mapNotNull { primary.optString(it).takeIf(String::isNotBlank) }
            .filter { it !in navigationOnlyLabels }.toSet()
        if (primaryMarkers.isNotEmpty()) variants.add(primaryMarkers)

        val savedVariants = record.optJSONArray("observedVariants") ?: JSONArray()
        for (index in 0 until savedVariants.length()) {
            val array = savedVariants.optJSONArray(index) ?: continue
            val markers = (0 until array.length())
                .mapNotNull { array.optString(it).takeIf(String::isNotBlank) }
                .filter { it !in navigationOnlyLabels }.toSet()
            if (markers.isNotEmpty() && markers !in variants) variants.add(markers)
        }
        if (variants.isEmpty()) return

        val indexed = IndexedRecord(key, category, variants.toList(), record)
        indexedRecords[key] = indexed
        for (marker in variants.flatten().toSet()) {
            keysByMarker.getOrPut(marker) { linkedSetOf() }.add(key)
        }
    }

    private fun removeFromIndex(key: String) {
        val previous = indexedRecords.remove(key) ?: return
        for (marker in previous.variants.flatten().toSet()) {
            val keys = keysByMarker[marker] ?: continue
            keys.remove(key)
            if (keys.isEmpty()) keysByMarker.remove(marker)
        }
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
        labels.map { raw ->
            raw.trim()
                .replace(Regex("[\\u064B-\\u065F\\u0670]"), "")
                .replace("ـ", "")
                .replace(Regex("\\s+"), " ")
                .let { if (it == "\\u0645\\u062D\\u0641\\u0638\\u062A\\u064A") "المحفظة" else it }
        }
            .filter { it in safeLabels }
            .distinct()
            .sorted()

    private fun signature(markers: List<String>): String {
        val bytes = MessageDigest.getInstance("SHA-256")
            .digest(markers.joinToString("|").toByteArray(Charsets.UTF_8))
        return bytes.joinToString("") { "%02x".format(it) }
    }

    private fun readRecord(raw: String?): JSONObject {
        val record = try { if (raw.isNullOrBlank()) JSONObject() else JSONObject(raw) }
            catch (_: Exception) { JSONObject() }
        fun normalizeArray(key: String) {
            val source = record.optJSONArray(key) ?: return
            val normalized = JSONArray()
            for (i in 0 until source.length()) {
                val value = source.optString(i).let { if (it == "\u0645\u062D\u0641\u0638\u062A\u064A") "المحفظة" else it }
                if (value.isNotBlank() && (0 until normalized.length()).none { normalized.optString(it) == value }) normalized.put(value)
            }
            record.put(key, normalized)
        }
        normalizeArray("markers")
        val variants = record.optJSONArray("observedVariants")
        if (variants != null) {
            for (i in 0 until variants.length()) {
                val variant = variants.optJSONArray(i) ?: continue
                val normalized = JSONArray()
                for (j in 0 until variant.length()) {
                    val value = variant.optString(j).let { if (it == "\u0645\u062D\u0641\u0638\u062A\u064A") "المحفظة" else it }
                    if (value.isNotBlank() && (0 until normalized.length()).none { normalized.optString(it) == value }) normalized.put(value)
                }
                variants.put(i, normalized)
            }
        }
        return record
    }
}




/** Persistent local memory of allowlisted Yaahlan UI states and recovery outcomes. */
object SelfLearningMemory {
    private const val PREFS = "yaahlan_self_learning_memory"
    private const val KEY_STATES = "states"
    private const val KEY_RECOVERIES = "recoveries"
    private const val KEY_VIDEO_TRANSITIONS = "video_transitions"
    private const val KEY_LAST_VIDEO_SCENE = "last_video_scene"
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
    fun observe(context: Context, screen: String, markers: List<String>, source: String = "live") {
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
        if (source == "video") record.put("videoObservations", record.optInt("videoObservations") + 1)
        else record.put("liveObservations", record.optInt("liveObservations") + 1)
        if (found == null) {
            states.put(record)
            while (states.length() > MAX_STATES) states.remove(0)
        }
        prefs.edit().putString(KEY_STATES, states.toString()).apply()
    }


    @Synchronized
    fun beginVideoSequence(context: Context) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().remove(KEY_LAST_VIDEO_SCENE).apply()
    }

    /** Import video frames into screen-state memory and preserve their observed order. */
    @Synchronized
    fun observeVideoScene(context: Context, labels: List<String>) {
        val normalized = labels.map { normalize(it) }
        fun containsAny(vararg values: String) = values.any { wanted ->
            normalized.any { it.contains(normalize(wanted)) }
        }
        val screen = when {
            containsAny("إعلان", "إعلان ممول") -> "ad"
            containsAny("الغرفة", "الروم", "room", "غرفة صوتية", "المتحدثون") -> "room"
            containsAny("معرّف التحويل", "عدد الماسات", "تحويل") -> "transfer"
            containsAny("المحفظة", "محفظتي") -> "wallet"
            containsAny("المساعد") -> "assistant"
            containsAny("أنا", "الملف الشخصي") -> "profile"
            containsAny("الألعاب", "ألعاب") -> "games"
            containsAny("الرسائل", "الدردشات", "المحادثات") -> "messages"
            else -> "unknown"
        }
        val safeMarkers = labels.filter { it in allowedMarkers }.distinct().sorted()
        if (safeMarkers.isEmpty() && screen == "unknown") return
        observe(context, screen, safeMarkers, source = "video")
        val stateSignature = signature(screen, safeMarkers)
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val previous = prefs.getString(KEY_LAST_VIDEO_SCENE, null)
        if (!previous.isNullOrBlank() && previous != stateSignature) {
            val transitions = readArray(prefs.getString(KEY_VIDEO_TRANSITIONS, "[]"))
            transitions.put(JSONObject().put("from", previous).put("to", stateSignature)
                .put("at", System.currentTimeMillis()))
            while (transitions.length() > 240) transitions.remove(0)
            prefs.edit().putString(KEY_VIDEO_TRANSITIONS, transitions.toString())
                .putString(KEY_LAST_VIDEO_SCENE, stateSignature).apply()
        } else if (previous.isNullOrBlank()) {
            prefs.edit().putString(KEY_LAST_VIDEO_SCENE, stateSignature).apply()
        }
    }

    @Synchronized
    fun recordForegroundChange(context: Context, packageName: String) {
        // Store only a boolean; never inspect or retain another app's name or content.
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putBoolean("yaahlan_foreground", packageName == TARGET_PACKAGE)
            .putLong("foreground_changed_at", System.currentTimeMillis()).apply()
    }

    @Synchronized
    fun recordHomeLaunch(context: Context, succeeded: Boolean) {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val key = if (succeeded) "home_launch_successes" else "home_launch_failures"
        prefs.edit().putInt(key, prefs.getInt(key, 0) + 1)
            .putLong("home_launch_last_at", System.currentTimeMillis()).apply()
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
        val videoTransitions = readArray(prefs.getString(KEY_VIDEO_TRANSITIONS, "[]"))
        var observations = 0
        for (index in 0 until states.length()) observations += states.optJSONObject(index)?.optInt("observations", 0) ?: 0
        val actions = (0 until recoveries.length()).mapNotNull { recoveries.optJSONObject(it) }
        val success = actions.sumOf { it.optInt("successes", 0) }
        val failure = actions.sumOf { it.optInt("failures", 0) }
        val foreground = if (prefs.getBoolean("yaahlan_foreground", false)) "ياهلا في المقدمة" else "ياهلا ليس في المقدمة حالياً"
        val homeLaunches = prefs.getInt("home_launch_successes", 0)
        val homeFailures = prefs.getInt("home_launch_failures", 0)
        return "ذاكرة التعلّم الذاتي: ${states.length()} حالة واجهة محفوظة، ${observations} ملاحظة، ${videoTransitions.length()} انتقالات مستخرجة من الفيديو، فتح من الشاشة الرئيسية: ${homeLaunches} نجاح / ${homeFailures} إخفاق، ${success} استعادة ناجحة، ${failure} إخفاقات؛ ${foreground}. الملاحظات تحدد الحالة فقط ولا تمنح إذناً لتنفيذ إجراء مالي."
    }

    private fun readArray(raw: String?): JSONArray =
        try { JSONArray(raw ?: "[]") } catch (_: Exception) { JSONArray() }

    private fun normalize(value: String): String = value
        .lowercase().replace(Regex("[\\u064B-\\u065F\\u0670]"), "")
        .replace("ـ", "").replace('أ', 'ا').replace('إ', 'ا').replace('آ', 'ا')
        .replace(Regex("\\s+"), "")

    private fun signature(screen: String, markers: List<String>): String {
        val bytes = MessageDigest.getInstance("SHA-256")
            .digest((screen + "|" + markers.joinToString("|")).toByteArray(Charsets.UTF_8))
        return bytes.joinToString("") { "%02x".format(it) }
    }
}

/**
 * Deterministic, context-bound recovery decisions for known Yaahlan screens.
 * It never clicks by coordinates and never treats video observations as execution permission.
 */
enum class UiRecoveryAction {
    NONE,
    SKIP_AD,
    CLOSE_AD,
    MINIMIZE_ROOM,
    CLOSE_ROOM_OVERLAY,
    LEAVE_ROOM,
    CONFIRM_ROOM_EXIT,
    DISMISS_SAFE_OVERLAY,
    BLOCKED
}

data class UiRecoveryDecision(
    val action: UiRecoveryAction,
    val controlLabel: String = "",
    val reason: String
)

object AdaptiveUiRecovery {
    private const val TARGET_PACKAGE = "com.immomo.biz.yaahlan"

    fun decide(snapshot: AgentUiSnapshot): UiRecoveryDecision {
        if (snapshot.packageName != TARGET_PACKAGE) {
            return UiRecoveryDecision(UiRecoveryAction.BLOCKED, reason = "تطبيق ياهلا ليس في الواجهة.")
        }

        val normalizedTexts = snapshot.texts.map(::normalize)
        fun hasAny(vararg terms: String): Boolean =
            terms.any { term -> normalizedTexts.any { it.contains(normalize(term)) } }

        val clickable = snapshot.elements.filter {
            it.clickable && it.enabled && it.right > it.left && it.bottom > it.top
        }
        fun exactControl(vararg labels: String): String? =
            labels.firstOrNull { wanted ->
                clickable.any { element ->
                    normalize(element.text) == normalize(wanted) ||
                        normalize(element.description) == normalize(wanted)
                }
            }

        // A dialog containing money, transfer, identity or authentication content is never
        // dismissed by this recovery layer, even if it also exposes a generic close button.
        val financialOrSensitive = hasAny(
            "شراء", "دفع", "تحويل", "إرسال", "تأكيد التحويل",
            "كلمة المرور", "رمز التحقق", "معرّف المستخدم", "عدد الماسات"
        )

        val isAd = hasAny("إعلان", "إعلان ممول", "sponsored", "ad")
        if (isAd) {
            exactControl("تخطي", "تخطي الإعلان", "Skip")?.let {
                return UiRecoveryDecision(UiRecoveryAction.SKIP_AD, it, "إعلان معروف مع زر تخطي مطابق.")
            }
            exactControl("إغلاق الإعلان", "إغلاق", "Close")?.let {
                return UiRecoveryDecision(UiRecoveryAction.CLOSE_AD, it, "إعلان معروف مع زر إغلاق مطابق.")
            }
            return UiRecoveryDecision(UiRecoveryAction.BLOCKED, reason = "إعلان ظاهر دون عنصر إغلاق موثوق.")
        }

        val isRoom = hasAny("الغرفة", "الروم", "room", "غرفة صوتية", "مكالمة جماعية", "المتحدثون")
        if (isRoom) {
            val confirmationDialog = hasAny(
                "هل أنت متأكد", "مغادرة الغرفة؟", "الخروج من الغرفة؟", "هل تريد مغادرة الغرفة"
            )
            if (confirmationDialog) {
                exactControl("تأكيد المغادرة", "مغادرة", "خروج", "تأكيد")?.let {
                    return UiRecoveryDecision(
                        UiRecoveryAction.CONFIRM_ROOM_EXIT, it,
                        "نافذة تأكيد صريحة لمغادرة الغرفة مع زر مطابق."
                    )
                }
                return UiRecoveryDecision(UiRecoveryAction.BLOCKED, reason = "نافذة مغادرة الغرفة لا تعرض زر تأكيد موثوقاً.")
            }

            exactControl("تصغير الغرفة", "تصغير", "طي الغرفة", "إخفاء الغرفة")?.let {
                return UiRecoveryDecision(
                    UiRecoveryAction.MINIMIZE_ROOM, it,
                    "غرفة نشطة؛ التصغير هو الخيار الأول للحفاظ على الجلسة."
                )
            }
            exactControl("إغلاق نافذة الغرفة", "إغلاق الغرفة المصغرة", "إغلاق النافذة")?.let {
                return UiRecoveryDecision(
                    UiRecoveryAction.CLOSE_ROOM_OVERLAY, it,
                    "ظهرت نافذة غرفة مصغرة مع زر إغلاق محدد."
                )
            }
            if (!financialOrSensitive) {
                exactControl("مغادرة الغرفة", "الخروج من الغرفة", "إنهاء الغرفة")?.let {
                    return UiRecoveryDecision(
                        UiRecoveryAction.LEAVE_ROOM, it,
                        "لا يوجد زر تصغير؛ يوجد زر صريح لمغادرة الغرفة."
                    )
                }
            }
            return UiRecoveryDecision(
                UiRecoveryAction.BLOCKED,
                reason = "غرفة نشطة دون مسار تصغير/مغادرة آمن يمكن إثباته."
            )
        }

        if (financialOrSensitive) {
            return UiRecoveryDecision(
                UiRecoveryAction.BLOCKED,
                reason = "الشاشة تحتوي معلومات مالية أو حساسة؛ يمنع إغلاقها تلقائياً."
            )
        }

        val isKnownHarmlessOverlay =
            hasAny("نافذة منبثقة", "إغلاق النافذة") ||
                (hasAny("مهمة يومية", "مكافأة يومية") && hasAny("مهمة", "مكافأة"))
        if (isKnownHarmlessOverlay) {
            exactControl("إغلاق", "إلغاء", "رجوع")?.let {
                return UiRecoveryDecision(
                    UiRecoveryAction.DISMISS_SAFE_OVERLAY, it,
                    "نافذة غير مالية مع عنصر إغلاق/رجوع مطابق."
                )
            }
            return UiRecoveryDecision(UiRecoveryAction.BLOCKED, reason = "نافذة منبثقة معروفة دون عنصر إغلاق موثوق.")
        }

        return UiRecoveryDecision(UiRecoveryAction.NONE, reason = "لا توجد نافذة معروفة تحتاج إلى معالجة.")
    }

    fun screenKind(snapshot: AgentUiSnapshot): String {
        if (snapshot.packageName != TARGET_PACKAGE) return "unknown"
        if (snapshot.isTransferScreen) return "transfer"
        val texts = snapshot.texts.map(::normalize)
        fun hasAny(vararg terms: String): Boolean =
            terms.any { term -> texts.any { it.contains(normalize(term)) } }
        return when {
            hasAny("إعلان", "إعلان ممول", "sponsored", "ad") -> "ad"
            hasAny("الغرفة", "الروم", "room", "غرفة صوتية", "مكالمة جماعية", "المتحدثون") -> "room"
            hasAny("نافذة منبثقة", "مهمة يومية", "مكافأة يومية") -> "popup"
            else -> HybridUiUnderstanding.local(snapshot).screen
        }
    }

    private fun normalize(value: String): String = value
        .lowercase()
        .replace(Regex("[\\u064B-\\u065F\\u0670]"), "")
        .replace("ـ", "")
        .replace('أ', 'ا').replace('إ', 'ا').replace('آ', 'ا')
        .replace(Regex("\\s+"), "")
}

