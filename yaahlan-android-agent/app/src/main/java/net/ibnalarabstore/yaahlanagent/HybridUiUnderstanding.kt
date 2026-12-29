package net.ibnalarabstore.yaahlanagent

import android.graphics.RectF

data class UiUnderstandingResult(
    val screen: String,
    val confidence: Double,
    val reason: String,
    val suggestedAction: String = "none",
    val targetLabel: String = "",
    val source: String = "local",
    val targetBounds: RectF? = null
)

/**
 * On-device Yaahlan screen understanding. It uses only the live Accessibility tree
 * and locally stored, user-taught UI patterns; it never uploads screen text or images.
 */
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

        fun clickable(vararg options: String) = snapshot.elements.any { element ->
            element.clickable && element.enabled &&
                listOf(element.text, element.description).any { candidate ->
                    candidate.isNotBlank() && options.any { YaahlanUiBridge.matchesLabel(candidate, it) }
                }
        }

        if (has("معرف التحويل", "معرّف التحويل") &&
            has("عدد الماسات", "الماس") && has("تحويل") &&
            snapshot.fields.size == 2
        ) {
            return UiUnderstandingResult("transfer", .99, "تم تأكيد نموذج التحويل وحقليه.")
        }

        if (has("مهمة يومية", "المهمة اليومية", "مكافأة يومية", "استلام المهمة")) {
            return UiUnderstandingResult("daily_task", .94, "ظهرت مؤشرات مهمة يومية؛ لا يتم تنفيذها ضمن مسار الشحن.")
        }

        if (has("إعلان", "اعلان") && has("تخطي", "إغلاق الإعلان", "اغلاق الاعلان")) {
            return UiUnderstandingResult(
                "advertisement", .96, "تم التعرف على إعلان وزر التخطي معاً.",
                "dismiss_known_ad", "تخطي"
            )
        }

        val profileContent = has("الملف الشخصي", "تعديل الملف", "الإعدادات الشخصية")
        val walletContent = has("الرصيد", "رصيد", "رصيد حساب التاجر", "الرصيد الحالي", "سجل المعاملات", "المعاملات", "تفاصيل الماسات")
        // The persistent «المساعد» tab exists on other pages too; it is not proof
        // that the assistant page itself is open.
        val assistantContent = has("المحادثة", "الدعم", "المساعدة", "إرسال")

        if (snapshot.packageName == YAAHLAN_PACKAGE && profileContent && clickable("محفظتي", "المحفظة")) {
            return UiUnderstandingResult(
                "profile", .96, "تم التعرف على محتوى الملف الشخصي وتبويب المحفظة القابل للنقر.",
                "open_wallet", "محفظتي"
            )
        }

        if (snapshot.packageName == YAAHLAN_PACKAGE && walletContent && clickable("المساعد")) {
            return UiUnderstandingResult(
                "wallet", .96, "تم التعرف على محتوى المحفظة وتبويب المساعد القابل للنقر.",
                "open_assistant", "المساعد"
            )
        }

        val profileTabVisible = has("أنا", "انا", "ملفي", "صفحتي")
        val profileTabClickable = clickable("أنا", "انا", "ملفي", "صفحتي")
        val secondaryTabCount = listOf(
            arrayOf("الألعاب", "الالعاب", "ألعاب", "العاب"),
            arrayOf("المجموعات", "مجموعة"),
            arrayOf("الدردشات", "دردشات", "المحادثات")
        ).count { candidates -> has(*candidates) }

        if (snapshot.packageName == YAAHLAN_PACKAGE &&
            profileTabVisible && secondaryTabCount >= 1
        ) {
            return UiUnderstandingResult(
                "home", if (profileTabClickable) .97 else .91,
                "تم التعرف على شريط التنقل من تبويب الملف الشخصي وتبويب رئيسي آخر.",
                if (profileTabClickable) "open_profile" else "none",
                if (profileTabClickable) "أنا" else ""
            )
        }

        if (snapshot.packageName == YAAHLAN_PACKAGE && secondaryTabCount >= 3) {
            return UiUnderstandingResult(
                "home", .88,
                "ظهرت ثلاثة مؤشرات مستقلة من تبويبات الصفحة الرئيسية؛ لم يظهر هدف الملف الشخصي القابل للنقر."
            )
        }

        if (snapshot.packageName == YAAHLAN_PACKAGE && assistantContent && clickable("المساعد")) {
            return UiUnderstandingResult("assistant", .93, "تم التعرف على صفحة المساعد.")
        }

        if (snapshot.packageName == YAAHLAN_PACKAGE && profileContent) {
            return UiUnderstandingResult("profile", .90, "تم التعرف على محتوى الملف الشخصي.")
        }

        if (snapshot.packageName == YAAHLAN_PACKAGE && walletContent) {
            return UiUnderstandingResult("wallet", .90, "تم التعرف على محتوى المحفظة.")
        }

        if (has("موافق", "إلغاء", "اغلاق", "إغلاق") && snapshot.elements.any { it.clickable }) {
            return UiUnderstandingResult("popup", .72, "نافذة منبثقة محتملة؛ لا يتم إغلاقها تلقائياً.")
        }

        return UiUnderstandingResult("unknown", 0.0, "لم تكفِ الأدلة المحلية لتحديد الشاشة.")
    }
}
