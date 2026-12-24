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
        val key = signature(markers)
        val now = SystemClock.elapsedRealtime()
        if (key == lastObservedKey && now - lastObservedAt < 10_000L) return
        lastObservedKey = key
        lastObservedAt = now

        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val record = readRecord(prefs.getString(key, null))
        val observations = record.optInt("observations", 0) + 1
        record.put("markers", JSONArray(markers))
        record.put("observations", observations)
        if (!record.optBoolean("userConfirmed", false)) {
            record.put("confidence", min(0.90, 0.35 + observations * 0.05))
        }
        prefs.edit().putString(key, record.toString()).apply()
    }

    @Synchronized
    fun teachCurrentScreen(context: Context, category: String): Boolean {
        val age = SystemClock.elapsedRealtime() - YaahlanAccessibilityService.latestSnapshotAt
        if (age < 0 || age > MAX_SNAPSHOT_AGE_MS) return false
        val markers = sanitize(YaahlanAccessibilityService.latestSafeUiMarkers)
        if (markers.isEmpty() || markers.none { it !in navigationOnlyLabels }) return false

        val key = signature(markers)
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val record = readRecord(prefs.getString(key, null))
        record.put("markers", JSONArray(markers))
        val previousCategory = record.optString("category")
        if (record.optBoolean("userConfirmed", false) &&
            previousCategory.isNotBlank() && previousCategory != category
        ) {
            record.put("previousCategory", previousCategory)
            record.put("correctionCount", record.optInt("correctionCount", 0) + 1)
            record.put("lastCorrectedAt", System.currentTimeMillis())
        }
        record.put("category", category)
        record.put("userConfirmed", true)
        record.put("confidence", 1.0)
        record.put("observations", maxOf(1, record.optInt("observations", 0)))
        prefs.edit().putString(key, record.toString()).apply()
        return true
    }

    fun categoryForCurrentScreen(context: Context, visibleLabels: List<String>): String? {
        val markers = sanitize(visibleLabels)
        if (markers.isEmpty()) return null
        val record = readRecord(context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .getString(signature(markers), null))
        return record.optString("category").takeIf {
            it.isNotBlank() && record.optBoolean("userConfirmed", false)
        }
    }

    fun currentSummary(context: Context): String {
        val age = SystemClock.elapsedRealtime() - YaahlanAccessibilityService.latestSnapshotAt
        val markers = sanitize(YaahlanAccessibilityService.latestSafeUiMarkers)
        if (age < 0 || age > MAX_SNAPSHOT_AGE_MS || markers.isEmpty()) {
            return "التعلّم المحلي: بانتظار قراءة واجهة حديثة من ياهلا شات."
        }
        val record = readRecord(context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .getString(signature(markers), null))
        val category = record.optString("category")
        return if (category.isNotBlank() && record.optBoolean("userConfirmed", false)) {
            val corrections = record.optInt("correctionCount", 0)
            val correctionNote = if (corrections > 0) " — تم تصحيحها $corrections مرة مع الاحتفاظ بالتعلم السابق." else ""
            "التعلّم المحلي: هذه الواجهة عُلّمت منك باسم «$category» — ثقة 100٪$correctionNote"
        } else {
            val confidence = (record.optDouble("confidence", 0.0) * 100).toInt()
            "التعلّم المحلي: رصد ${markers.joinToString("، ")} — ثقة ملاحظة $confidence٪؛ لم يعتمد المستخدم تصنيفها بعد."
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
