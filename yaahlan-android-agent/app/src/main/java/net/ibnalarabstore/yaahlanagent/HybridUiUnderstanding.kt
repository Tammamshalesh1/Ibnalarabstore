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
    RETURN_TO_PROFILE,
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

        // In the main content sections, return through the app's own profile tab.
        // This is navigation only: never use it to dismiss an explicit transaction,
        // credential, or confirmation dialog.
        val isMainSection = has(listOf("الألعاب", "ألعاب", "الرسائل", "الدردشات", "المحادثات", "المنشورات", "المجموعات"))
        val explicitSensitiveDialog = has(listOf(
            "تأكيد التحويل", "تأكيد الدفع", "تأكيد الشراء", "أدخل كلمة المرور",
            "كلمة المرور", "رمز التحقق", "رمز التأكيد", "هل أنت متأكد من الدفع"
        ))
        if (isMainSection && !explicitSensitiveDialog && !snapshot.isTransferScreen) {
            val profileTab = exactControl(listOf("أنا", "انا", "ملفي", "صفحتي"))
            if (profileTab != null) {
                return UiRecoveryDecision(
                    UiRecoveryAction.RETURN_TO_PROFILE,
                    profileTab,
                    "تم التعرف على قسم داخل ياهلا وزر الملف الشخصي الفعلي؛ العودة إليه عبر عنصر الواجهة المطابق."
                )
            }
        }

        // Explicit financial/credential dialogs remain protected. Generic labels such
        // as «إرسال» are not enough: they also appear in ordinary chat screens.
        // Any financial, credential, or identity context is a hard stop for
        // automatic recovery. Do this before ad/room/overlay handling so a dialog
        // containing a payment prompt can never be dismissed as an ordinary popup.
        val financialOrSensitive = has(listOf(
            "شراء", "دفع", "تحويل", "إرسال", "تأكيد التحويل", "تأكيد الدفع",
            "كلمة المرور", "رمز التحقق", "معرّف المستخدم", "عدد الماسات",
            "رصيد", "الماس"
        ))
        if (financialOrSensitive) {
            return UiRecoveryDecision(
                UiRecoveryAction.BLOCKED,
                reason = "ظهرت مؤشرات مالية أو بيانات حساسة؛ تم إيقاف التعافي التلقائي دون إغلاق أو ضغط أي عنصر."
            )
        }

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
        if (isSafeOverlay && hasControl(listOf("إغلاق", "إلغاء", "رجوع"))) {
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
