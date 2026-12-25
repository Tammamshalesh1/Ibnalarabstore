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

    // Process-local inverted index. The complete learning records remain in SharedPreferences;
    // this index only accelerates lookup and is rebuilt from those records after process restart.
    private data class IndexedRecord(
        val key: String,
        val category: String,
        val variants: List<Set<String>>,
 ���q�^