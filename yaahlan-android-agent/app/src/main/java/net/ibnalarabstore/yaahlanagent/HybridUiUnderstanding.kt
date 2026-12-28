package net.ibnalarabstore.yaahlanagent

import android.graphics.RectF

data class UiUnderstandingResult(
    val screen: String, val confidence: Double, val reason: String,
    val suggestedAction: String = "none", val targetLabel: String = "",
    val source: String = "local", val targetBounds: RectF? = null
)

object HybridUiUnderstanding {
    private const val YAAHLAN_PACKAGE = "com.immomo.biz.yaahlan"

    fun local(snapshot: AgentUiSnapshot, extraText: String = ""): UiUnderstandingResult {
        val labels = buildList {
            addAll(snapshot.texts)
            addAll(extraText.split(Regex("[\\r\\n]+")).filter { it.isNotBlank() })
            snapshot.elements.forEach {
                if (it.text.isNotBlank()) add(it.text)
                if (it.description.isNotBlank()) add(it.description)
            }
        }

        fun has(vararg options: String) = labels.any { candidate ->
            val parts = candidate.split(Regex("[\\s|,،;:]+")).filter { it.isNotBlank() }
            options.any { option ->
                YaahlanUiBridge.matchesLabel(candidate, option) ||
                    parts.any { YaahlanUiBridge.matchesLabel(it, option) }
            }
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

        if (has("محفظتي", "المحفظة") &&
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


}
