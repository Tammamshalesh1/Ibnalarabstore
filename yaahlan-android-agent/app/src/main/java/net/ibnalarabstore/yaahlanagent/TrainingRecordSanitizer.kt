package net.ibnalarabstore.yaahlanagent

/**
 * Training archive accepts only fixed, allowlisted UI labels. Arbitrary OCR strings,
 * user-entered values, credentials, tokens, IDs, aliases, email addresses and phone
 * numbers are never copied into the action log.
 */
internal object TrainingRecordSanitizer {
    private val labels = setOf(
        "أنا", "المحفظة", "المساعد", "معرّف التحويل", "عدد الماسات",
        "تحويل", "الحصول على الاسم المستعار", "تأكيد", "رجوع", "إلغاء",
        "موافق", "التالي", "شحن", "تفاصيل الماسات", "إغلاق",
        // Navigation destinations used across Yaahlan's home sections.
        "الألعاب", "ألعاب", "الغرف", "الرسائل", "المنشورات",
        "المجموعات", "الدردشات", "المحادثات"
    )

    fun safeActionLabel(raw: String): String? {
        val normalized = ArabicUiText.normalize(raw)
        if (normalized.isBlank()) return null
        return if (normalized == ArabicUiText.normalize("محفظتي")) "المحفظة"
            else labels.firstOrNull { ArabicUiText.normalize(it) == normalized }
    }

    private val launcherDrawerLabels = setOf(
        "التطبيقات", "كل التطبيقات", "قائمة التطبيقات",
        "Apps", "All apps", "App drawer"
    )

    fun safeLauncherDrawerLabel(raw: String): String? {
        val normalized = ArabicUiText.normalize(raw)
        if (normalized.isBlank()) return null
        return launcherDrawerLabels.firstOrNull { ArabicUiText.normalize(it) == normalized }
    }

    fun safeDescription(raw: String, acceptedLabel: String): String {
        return if (ArabicUiText.normalize(raw) == ArabicUiText.normalize(acceptedLabel)) acceptedLabel else ""
    }
}
