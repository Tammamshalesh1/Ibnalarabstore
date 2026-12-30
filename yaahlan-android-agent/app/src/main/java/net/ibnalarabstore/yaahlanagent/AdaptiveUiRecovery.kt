package net.ibnalarabstore.yaahlanagent

/**
 * Conservative recovery policy for unexpected Yaahlan UI states.
 *
 * It only proposes exact, context-bound controls. It never taps arbitrary coordinates,
 * payment/transfer controls, purchase controls, or confirmation buttons unrelated to
 * leaving a clearly identified room/ad overlay.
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

        val text = snapshot.texts.map(::normalize)
        val has = { varargTerms: List<String> -> varargTerms.any { term -> text.any { it.contains(normalize(term)) } } }
        val clickable = snapshot.elements.filter { it.clickable && it.enabled && it.right > it.left && it.bottom > it.top }
        val exactControl = { labels: List<String> ->
            labels.firstOrNull { label ->
                clickable.any { element ->
                    normalize(element.text) == normalize(label) ||
                        normalize(element.description) == normalize(label)
                }
            }
        }
        val hasControl = { labels: List<String> -> exactControl(labels) != null }
        val dangerous = has(listOf("شراء", "دفع", "تحويل", "إرسال", "تأكيد التحويل", "كلمة المرور", "رمز التحقق"))

        val isAd = has(listOf("إعلان", "إعلان ممول", "ad", "sponsored"))
        if (isAd && hasControl(listOf("تخطي", "تخطي الإعلان", "Skip"))) {
            return UiRecoveryDecision(UiRecoveryAction.SKIP_AD, exactControl(listOf("تخطي", "تخطي الإعلان", "Skip")) ?: "تخطي", "إعلان ظاهر مع زر تخطي مطابق.")
        }
        if (isAd && hasControl(listOf("إغلاق الإعلان", "إغلاق", "Close"))) {
            return UiRecoveryDecision(UiRecoveryAction.CLOSE_AD, exactControl(listOf("إغلاق الإعلان", "إغلاق", "Close")) ?: "إغلاق", "إعلان ظاهر مع زر إغلاق مطابق.")
        }
        if (isAd) {
            return UiRecoveryDecision(UiRecoveryAction.BLOCKED, reason = "إعلان ظاهر لكن لا يوجد زر إغلاق موثوق.")
        }

        val isRoom = has(listOf("الغرفة", "الروم", "room", "غرفة صوتية", "مكالمة جماعية", "المتحدثون"))
        if (isRoom && has(listOf("هل أنت متأكد", "مغادرة الغرفة؟", "الخروج من الغرفة؟")) &&
            hasControl(listOf("تأكيد المغادرة", "مغادرة", "خروج", "تأكيد"))
        ) {
            return UiRecoveryDecision(UiRecoveryAction.CONFIRM_ROOM_EXIT, exactControl(listOf("تأكيد المغادرة", "مغادرة", "خروج", "تأكيد")) ?: "مغادرة",
                "ظهرت نافذة تأكيد مرتبطة صراحة بمغادرة الغرفة.")
        }
        if (isRoom && hasControl(listOf("تصغير", "تصغير الغرفة", "طي الغرفة", "إخفاء الغرفة"))) {
            return UiRecoveryDecision(UiRecoveryAction.MINIMIZE_ROOM, exactControl(listOf("تصغير", "تصغير الغرفة", "طي الغرفة", "إخفاء الغرفة")) ?: "تصغير",
                "تم التعرف على غرفة نشطة وزر تصغير مطابق؛ يفضّل إبقاء الجلسة دون مقاطعتها.")
        }
        if (isRoom && hasControl(listOf("إغلاق الغرفة", "إغلاق الروم", "إغلاق"))) {
            return UiRecoveryDecision(UiRecoveryAction.CLOSE_ROOM_OVERLAY,
                exactControl(listOf("إغلاق الغرفة", "إغلاق الروم", "إغلاق")) ?: "إغلاق",
                "الغرفة ما زالت ظاهرة بعد التصغير ويوجد زر إغلاق ضمن سياق الغرفة.")
        }
        if (isRoom && hasControl(listOf("مغادرة الغرفة", "الخروج من الغرفة", "إنهاء الغرفة"))) {
            return UiRecoveryDecision(UiRecoveryAction.LEAVE_ROOM, exactControl(listOf("مغادرة الغرفة", "الخروج من الغرفة", "إنهاء الغرفة")) ?: "مغادرة الغرفة",
                "تم التعرف على غرفة نشطة ولا يظهر زر تصغير؛ يوجد زر مغادرة صريح.")
        }
        if (isRoom) {
            return UiRecoveryDecision(UiRecoveryAction.BLOCKED,
                reason = "غرفة نشطة لكن لا يوجد تحكم آمن معروف للتصغير أو المغادرة.")
        }

        val isSafeOverlay = has(listOf("نافذة منبثقة", "إغلاق النافذة")) ||
            ((has(listOf("مهمة")) || has(listOf("مكافأة"))) && has(listOf("يومية")))
        if (isSafeOverlay && !dangerous && hasControl(listOf("إغلاق", "إلغاء", "رجوع"))) {
            val label = exactControl(listOf("إغلاق", "إلغاء", "رجوع")).orEmpty()
            return UiRecoveryDecision(UiRecoveryAction.DISMISS_SAFE_OVERLAY, label,
                "نافذة غير مالية مع زر إغلاق/إلغاء صريح.")
        }

        return UiRecoveryDecision(UiRecoveryAction.NONE, reason = "لا توجد نافذة أو غرفة معروفة تحتاج إلى معالجة.")
    }


    fun screenKind(snapshot: AgentUiSnapshot): String {
        if (snapshot.isTransferScreen) return "transfer"
        val normalized = snapshot.texts.map(::normalize)
        fun hasAny(vararg values: String) = values.any { wanted -> normalized.any { it.contains(normalize(wanted)) } }
        return when {
            snapshot.packageName != TARGET_PACKAGE -> "unknown"
            hasAny("إعلان", "إعلان ممول", "sponsored") -> "ad"
            hasAny("الغرفة", "الروم", "room", "غرفة صوتية", "مكالمة جماعية") -> "room"
            hasAny("مهمة يومية", "مكافأة يومية", "نافذة منبثقة") -> "popup"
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
