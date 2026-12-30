package net.ibnalarabstore.yaahlanagent

import java.security.MessageDigest

internal data class LearnedNavigationObservation(
    val recordingId: String,
    val packageName: String = "com.immomo.biz.yaahlan",
    val screenKey: String,
    val layoutKey: String,
    val targetLabel: String,
    val resultScreenKey: String,
    val resultLayoutKey: String,
    val resultVerified: Boolean,
    val expectedText: String = targetLabel,
    val expectedDescription: String = "",
    val elementClassName: String = "android.widget.TextView",
    val elementClickable: Boolean = false,
    val elementEnabled: Boolean = true,
    val elementScrollable: Boolean = false,
    val actionType: String = "click",
    val successCondition: String = "result_screen_and_layout_match",
    val timeoutMs: Long = 10_000L,
    val safeFallback: String = "cancel_skill_and_use_safe_navigation_policy",
    val successCount: Int = 0,
    val failureCount: Int = 0,
    val lastVerifiedAt: Long = 0L,
    val left: Double? = null,
    val top: Double? = null,
    val right: Double? = null,
    val bottom: Double? = null
)

internal data class LearnedNavigationBounds(
    val left: Double,
    val top: Double,
    val right: Double,
    val bottom: Double
)

internal data class LearnedNavigationDecision(
    val label: String,
    val packageName: String,
    val actionType: String,
    val bounds: LearnedNavigationBounds?,
    val supportingRecordings: Int,
    val expectedResultScreenKey: String,
    val expectedResultLayoutKey: String,
    val sourceScreenKey: String,
    val sourceLayoutKey: String,
    val expectedText: String,
    val expectedDescription: String,
    val elementClassName: String,
    val timeoutMs: Long,
    val safeFallback: String,
    val successCount: Int,
    val failureCount: Int,
    val lastVerifiedAt: Long
)

internal object LauncherCollectionPolicy {
    private val appCollectionClassMarkers = listOf(
        "recyclerview", "gridview", "listview", "allapps", "appdrawer", "appslist"
    )

    fun isAppDrawerCollection(className: String, scrollable: Boolean, clickableDescendantCount: Int): Boolean {
        val normalizedClass = className.lowercase()
        return scrollable && clickableDescendantCount >= 8 &&
            appCollectionClassMarkers.any { normalizedClass.contains(it) }
    }
}

internal object LearnedNavigationPolicy {
    private val safeTargets = setOf(
        "أنا", "المحفظة", "المساعد", "شحن", "تفاصيل الماسات", "رجوع", "إغلاق",
        "الألعاب", "ألعاب", "الغرف", "الرسائل", "المنشورات",
        "المجموعات", "الدردشات", "المحادثات",
        "launcher_scroll_forward", "launcher_scroll_backward",
        "launcher_scroll_left", "launcher_scroll_right", "launcher_page_left", "launcher_page_right",
        "launcher_open_drawer"
    )
    private val safeLauncherDrawerLabels = setOf(
        "التطبيقات", "كل التطبيقات", "قائمة التطبيقات", "Apps", "All apps", "App drawer"
    )
    private const val SUCCESS_CONDITION = "result_screen_and_layout_match"
    private const val SAFE_FALLBACK = "stop_without_additional_click"

    fun signature(markers: List<String>): String {
        val normalized = markers.distinct().sorted()
        if (normalized.isEmpty()) return ""
        val bytes = MessageDigest.getInstance("SHA-256")
            .digest(normalized.joinToString("|").toByteArray(Charsets.UTF_8))
        return bytes.joinToString("") { "%02x".format(it) }
    }

    fun choose(
        currentScreenKey: String,
        currentLayoutKey: String,
        allowedTargets: Set<String>,
        observations: List<LearnedNavigationObservation>,
        expectedPackageName: String = "com.immomo.biz.yaahlan"
    ): LearnedNavigationDecision? {
        if (currentScreenKey.isBlank() || currentLayoutKey.isBlank()) return null
        val eligible = observations.asSequence()
            .filter {
                it.packageName == expectedPackageName &&
                    it.screenKey == currentScreenKey &&
                    it.layoutKey == currentLayoutKey &&
                    it.resultVerified &&
                    it.resultScreenKey.isNotBlank() &&
                    it.resultScreenKey != currentScreenKey &&
                    it.resultLayoutKey.isNotBlank() &&
                    it.resultLayoutKey != currentLayoutKey &&
                    it.targetLabel in safeTargets &&
                    it.targetLabel in allowedTargets &&
                    it.recordingId.isNotBlank() &&
                    (
                        (expectedPackageName == "com.immomo.biz.yaahlan" &&
                            it.actionType == "click" &&
                            it.expectedText == it.targetLabel &&
                            (it.expectedDescription.isBlank() || it.expectedDescription == it.targetLabel) &&
                            it.elementClickable && it.elementEnabled) ||
                        (expectedPackageName != "com.immomo.biz.yaahlan" &&
                            (
                                (it.actionType in setOf("launcher_scroll_forward", "launcher_scroll_backward") &&
                                    it.targetLabel == it.actionType && it.elementScrollable && it.elementEnabled) ||
                                (it.actionType in setOf(
                                    "launcher_scroll_left", "launcher_scroll_right",
                                    "launcher_page_left", "launcher_page_right"
                                ) && it.targetLabel == it.actionType && it.elementEnabled) ||
                                (it.actionType == "launcher_open_drawer" &&
                                    it.targetLabel == it.actionType &&
                                    it.expectedText in safeLauncherDrawerLabels &&
                                    it.elementClickable && it.elementEnabled)
                            ))
                    ) &&
                    it.elementClassName.isNotBlank() &&
                    it.successCondition == SUCCESS_CONDITION &&
                    it.timeoutMs in 1_000L..15_000L &&
                    it.safeFallback == SAFE_FALLBACK
            }
            .groupBy { it.targetLabel }
            .mapNotNull { (label, rows) ->
                val independent = rows.distinctBy { it.recordingId }
                val resultKeys = independent.map { it.resultScreenKey }.distinct()
                val resultLayouts = independent.map { it.resultLayoutKey }.distinct()
                val expectedTexts = independent.map { it.expectedText }.distinct()
                val elementClasses = independent.map { it.elementClassName }.distinct()
                if (independent.size < 2 || resultKeys.size != 1 || resultLayouts.size != 1 ||
                    expectedTexts.size != 1 || elementClasses.size != 1
                ) null else Triple(label, independent, resultKeys.single() to resultLayouts.single())
            }
        if (eligible.size != 1) return null
        val (label, rows, expectedResult) = eligible.single()
        val validBounds = rows.distinctBy { it.recordingId }.mapNotNull { row ->
            val l = row.left ?: return@mapNotNull null
            val t = row.top ?: return@mapNotNull null
            val r = row.right ?: return@mapNotNull null
            val b = row.bottom ?: return@mapNotNull null
            val horizontalAction = row.actionType in setOf(
                "launcher_scroll_left", "launcher_scroll_right",
                "launcher_page_left", "launcher_page_right"
            )
            val verticalAction = row.actionType in setOf(
                "launcher_scroll_forward", "launcher_scroll_backward"
            )
            val pageAction = row.actionType in setOf(
                "launcher_page_left", "launcher_page_right"
            )
            // Launcher collections may span most of the screen in either axis.
            // Keep ordinary directional scroll bounds constrained on the cross-axis,
            // while allowing verified page transitions to use a full-screen container.
            val maxWidth = if (horizontalAction || verticalAction) 1.0 else 0.55
            val maxHeight = if (verticalAction || pageAction) 1.0 else 0.55
            if (!l.isFinite() || !t.isFinite() || !r.isFinite() || !b.isFinite() ||
                l < 0.0 || t < 0.0 || r > 1.0 || b > 1.0 ||
                r <= l || b <= t || r - l > maxWidth || b - t > maxHeight
            ) null else LearnedNavigationBounds(l, t, r, b)
        }
        val bounds = if (validBounds.size >= 2) {
            val first = validBounds.first()
            val consistent = validBounds.filter {
                kotlin.math.abs((it.left + it.right) / 2.0 - (first.left + first.right) / 2.0) <= 0.025 &&
                    kotlin.math.abs((it.top + it.bottom) / 2.0 - (first.top + first.bottom) / 2.0) <= 0.025
            }
            if (consistent.size >= 2) LearnedNavigationBounds(
                consistent.map { it.left }.average(),
                consistent.map { it.top }.average(),
                consistent.map { it.right }.average(),
                consistent.map { it.bottom }.average()
            ) else null
        } else null
        if (expectedPackageName != "com.immomo.biz.yaahlan" && bounds == null) return null
        val representative = rows.distinctBy { it.recordingId }.maxByOrNull { it.lastVerifiedAt } ?: return null
        return LearnedNavigationDecision(
            label, representative.packageName, representative.actionType,
            bounds, rows.distinctBy { it.recordingId }.size, expectedResult.first, expectedResult.second,
            currentScreenKey, currentLayoutKey, representative.expectedText,
            representative.expectedDescription, representative.elementClassName,
            representative.timeoutMs, representative.safeFallback,
            representative.successCount, representative.failureCount, representative.lastVerifiedAt
        )
    }
}
