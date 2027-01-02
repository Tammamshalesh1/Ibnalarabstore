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

    private val navigationOnlyLabels = setOf(
        "أنا", "المحفظة", "المساعد",
        "Game", "Games", "Room", "Rooms", "Msg", "Messages", "Message", "Chat", "Feed", "Profile", "My Profile", "Me",
        "الألعاب", "الغرف", "الرسائل", "المنشورات", "الخلاصة", "الملف الشخصي",
        "Oyun", "Oda", "Mesajlar", "Anlar", "Profil",
        "tab:tab_game", "tab:tab_room", "tab:tab_msg", "tab:tab_feed", "tab:tab_profile"
    )

    private val safeLabels = setOf(
        "أنا", "المحفظة", "المساعد", "معرّف التحويل", "عدد الماسات", "تحويل",
        "تخطي", "شراء", "عرض", "إلغاء", "إغلاق", "موافق", "تم", "التالي",
        "رجوع", "رصيد", "مهمة", "مكافأة", "يومية", "السبت", "الأحد",
        "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "إكمال",
        "استلام", "هدية", "تأكيد", "إعلان",
        "Game", "Room", "Msg", "Feed", "Profile",
        "الألعاب", "الغرف", "الرسائل", "رسائل", "المنشورات", "الخلاصة", "الملف الشخصي",
        "Chat", "Messages", "Message", "Friends", "Unread", "All", "Games", "Rooms", "My Profile", "Me",
        "Game Center", "All Games", "Mic", "Seat",
        "Feed", "Topic", "Settings", "Account", "Privacy",
        "Notifications", "Search", "Tasks", "Daily", "Reward", "Diamonds",
        "الأصدقاء", "غير مقروءة", "الكل", "انا", "رسالة", "إرسال", "الدردشات", "دردشات", "المحادثات",
        "المقاعد", "الموسيقى", "الأعضاء", "جاهز", "دعوة", "الهدايا", "تفاصيل الماسات", "سجل المعاملات",
        "الرصيد", "شحن", "tab_game", "tab_room", "tab_msg", "tab_feed", "tab_profile",
        "مركز الألعاب", "كل الألعاب",
        "Oyun", "Oda", "Mesajlar", "Anlar", "Profil", "Oyun Merkezi",
        "Tüm oyunlar", "Arkadaşlar", "Okunmamış", "Tümü", "Konular",
        "Chat History", "My wallet", "Bakiye", "Elmaslar", "Ayarlar", "Hesap",
        "Gizlilik", "Bildirimler", "Görevler", "Günlük", "Ödüller",
        "Hediye", "Hediyeler", "Mikrofon", "Sesli Sohbet", "Sesli oda",
        "الميكروفون", "المقعد", "المواضيع", "التعليقات", "الإعدادات",
        "الحساب", "الخصوصية", "الإشعارات", "بحث", "المهام", "يومي", "مكافأة", "الماسات"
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

    /**
     * Stores only aggregate outcomes for allowlisted navigation steps.
     * No free-form UI text, customer data, identifiers, or screenshots are retained.
     */
    /**
     * Retains an ordered, privacy-filtered sequence from a training recording as a skill
     * candidate. Candidates are never executable until a separate explicit confirmation flow.
     */
    @Synchronized
    fun observeActionSequence(context: Context, rawLabels: List<String>): Boolean {
        val sequence = rawLabels.mapNotNull { raw -> sanitize(listOf(raw)).firstOrNull() }
            .take(24)
        if (sequence.size < 2) return false
        val key = "skill_candidate_" + signature(sequence)
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val record = readRecord(prefs.getString(key, null))
        record.put("actions", JSONArray(sequence))
        record.put("observations", record.optInt("observations", 0) + 1)
        record.put("lastObservedAt", System.currentTimeMillis())
        record.put("userConfirmed", false)
        prefs.edit().putString(key, record.toString()).apply()
        return true
    }

    @Synchronized
    fun recordNavigationOutcome(context: Context, stepLabel: String, succeeded: Boolean) {
        val safeStep = stepLabel.trim()
        if (safeStep !in navigationOnlyLabels) return
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val key = "navigation_outcome_" + signature(listOf(safeStep))
        val record = readRecord(prefs.getString(key, null))
        val countKey = if (succeeded) "successCount" else "failureCount"
        record.put(countKey, record.optInt(countKey, 0) + 1)
        record.put("lastOutcomeAt", System.currentTimeMillis())
        prefs.edit().putString(key, record.toString()).apply()
    }

    @Synchronized
    fun navigationOutcomeStats(context: Context, stepLabel: String): Pair<Int, Int> {
        val safeStep = stepLabel.trim()
        if (safeStep !in navigationOnlyLabels) return 0 to 0
        val key = "navigation_outcome_" + signature(listOf(safeStep))
        val record = readRecord(context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(key, null))
        return record.optInt("successCount", 0) to record.optInt("failureCount", 0)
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

