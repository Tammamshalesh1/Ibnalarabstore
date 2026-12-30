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
        val hasControl = { labels: List<String> ->
            clickable.any { element ->
                labels.any { label ->
                    normalize(element.text) == normalize(label) ||
                        normalize(element.description) == normalize(label)
                }
            }
        }
        val dangerous = has(listOf("شراء", "دفع", "تحويل", "إرسال", "تأكيد التحويل", "كلمة المرور", "رمز التحقق"))

        val isAd = has(listOf("إعلان", "إعلان ممول", "ad", "sponsored"))
        if (isAd && hasControl(listOf("تخطي", "تخطي الإعلان", "Skip"))) {
            return UiRecoveryDecision(UiRecoveryAction.SKIP_AD, "تخطي", "إعلان ظاهر مع زر تخطي مطابق.")
        }
        if (isAd && hasControl(listOf("إغلاق الإعلان", "إغلاق", "Close"))) {
            return UiRecoveryDecision(UiRecoveryAction.CLOSE_AD, "إغلاق الإعلان", "إعلان ظاهر مع زر إغلاق مطابق.")
        }
        if (isAd) {
            return UiRecoveryDecision(UiRecoveryAction.BLOCKED, reason = "إعلان ظاهر لكن لا يوجد زر إغلاق موثوق.")
        }

        val isRoom = has(listOf("الغرفة", "الروم", "room", "غرفة صوتية", "مكالمة جماعية", "المتحدثون"))
        if (isRoom && has(listOf("هل أنت متأكد", "مغادرة الغرفة؟", "الخروج من الغرفة؟")) &&
            hasControl(listOf("تأكيد المغادرة", "مغادرة", "خروج"))
        ) {
            return UiRecoveryDecision(UiRecoveryAction.CONFIRM_ROOM_EXIT, "تأكيد المغادرة",
                "ظهرت نافذة تأكيد مرتبطة صراحة بمغادرة الغرفة.")
        }
        if (isRoom && hasControl(listOf("تصغير", "تصغير الغرفة", "طي الغرفة", "إخفاء الغرفة"))) {
            return UiRecoveryDecision(UiRecoveryAction.MINIMIZE_ROOM, "تصغير",
                "تم التعرف على غرفة نشطة وزر تصغير مطابق؛ يفضّل إبقاء الجلسة دون مقاطعتها.")
        }
        if (isRoom && hasControl(listOf("مغادرة الغرفة", "الخروج من الغرفة", "إنهاء الغرفة"))) {
            return UiRecoveryDecision(UiRecoveryAction.LEAVE_ROOM, "مغادرة الغرفة",
                "تم التعرف على غرفة نشطة ولا يظهر زر تصغير؛ يوجد زر مغادرة صريح.")
        }
        if (isRoom) {
            return UiRecoveryDecision(UiRecoveryAction.BLOCKED,
                reason = "غرفة نشطة لكن لا يوجد تحكم آمن معروف للتصغير أو المغادرة.")
        }

        val isSafeOverlay = has(listOf("نافذة منبثقة", "مهمة يومية", "مكافأة يومية", "إغلاق النافذة"))
        if (isSafeOverlay && !dangerous && hasControl(listOf("إغلاق", "إلغاء", "رجوع"))) {
            val label = listOf("إغلاق", "إلغاء", "رجوع").firstOrNull { hasControl(listOf(it)) }.orEmpty()
            return UiRecoveryDecision(UiRecoveryAction.DISMISS_SAFE_OVERLAY, label,
                "نافذة غير مالية مع زر إغلاق/إلغاء صريح.")
        }

        return UiRecoveryDecision(UiRecoveryAction.NONE, reason = "لا توجد نافذة أو غرفة معروفة تحتاج إلى معالجة.")
    }

    private fun normalize(value: String): String = value
        .lowercase()
        .replace(Regex("[\\u064B-\\u065F\\u0670]"), "")
        .replace("ـ", "")
        .replace('أ', 'ا').replace('إ', 'ا').replace('آ', 'ا')
        .replace(Regex("\\s+"), "")
}
