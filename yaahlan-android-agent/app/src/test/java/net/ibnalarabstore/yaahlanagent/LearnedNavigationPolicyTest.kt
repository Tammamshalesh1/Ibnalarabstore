package net.ibnalarabstore.yaahlanagent

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class LearnedNavigationPolicyTest {
    private val screen = "screen-home"
    private val layout = "layout-home"
    private val profile = "screen-profile"
    private val profileLayout = "layout-profile"

    private fun observation(
        recording: String,
        label: String = "أنا",
        result: String = profile,
        resultLayout: String = profileLayout,
        verified: Boolean = true,
        left: Double? = .10,
        top: Double? = .10,
        right: Double? = .20,
        bottom: Double? = .20
    ) = LearnedNavigationObservation(
        recordingId = recording,
        screenKey = screen,
        layoutKey = layout,
        targetLabel = label,
        resultScreenKey = result,
        resultLayoutKey = resultLayout,
        resultVerified = verified,
        expectedText = label,
        expectedDescription = label,
        elementClassName = "android.widget.TextView",
        elementClickable = true,
        safeFallback = "stop_without_additional_click",
        left = left, top = top, right = right, bottom = bottom
    )

    private fun choose(vararg observations: LearnedNavigationObservation) =
        LearnedNavigationPolicy.choose(screen, layout, setOf("أنا", "المحفظة", "المساعد"), observations.toList())

    @Test fun learnsAppDrawerButtonOnlyFromTwoVerifiedLauncherRecordings() {
        val packageName = "com.android.launcher3"
        val currentKey = LearnedNavigationPolicy.signature(listOf("ANDROID_LAUNCHER", packageName, "home-layout"))
        fun observation(recording: String, label: String = "Apps") = LearnedNavigationObservation(
            recordingId = recording,
            packageName = packageName,
            screenKey = currentKey,
            layoutKey = "home-layout",
            targetLabel = "launcher_open_drawer",
            resultScreenKey = LearnedNavigationPolicy.signature(listOf("ANDROID_LAUNCHER", packageName, "drawer-layout")),
            resultLayoutKey = "drawer-layout",
            resultVerified = true,
            expectedText = label,
            elementClassName = "android.widget.Button",
            elementClickable = true,
            elementEnabled = true,
            actionType = "launcher_open_drawer",
            successCondition = "result_screen_and_layout_match",
            timeoutMs = 10_000L,
            safeFallback = "stop_without_additional_click",
            left = .40, top = .80, right = .60, bottom = .95
        )
        val result = LearnedNavigationPolicy.choose(
            currentKey, "home-layout", setOf("launcher_open_drawer"),
            listOf(observation("recording-1"), observation("recording-2")), packageName
        )
        assertNotNull(result)
        assertEquals("launcher_open_drawer", result!!.actionType)
        assertEquals("Apps", result.expectedText)
        assertEquals(packageName, result.packageName)
        assertNull(LearnedNavigationPolicy.choose(
            currentKey, "home-layout", setOf("launcher_open_drawer"),
            listOf(observation("recording-1", "Install now"), observation("recording-2", "Install now")),
            packageName
        ))
        assertNull(LearnedNavigationPolicy.choose(
            currentKey, "home-layout", setOf("launcher_open_drawer"),
            listOf(observation("recording-1", "Apps"), observation("recording-2", "All apps")),
            packageName
        ))
    }

    @Test fun recognizesOnlyScrollableAppCollectionsWithEnoughClickableChildren() {
        assertEquals(true, LauncherCollectionPolicy.isAppDrawerCollection(
            "androidx.recyclerview.widget.RecyclerView", true, 12
        ))
        assertEquals(false, LauncherCollectionPolicy.isAppDrawerCollection(
            "androidx.recyclerview.widget.RecyclerView", false, 12
        ))
        assertEquals(false, LauncherCollectionPolicy.isAppDrawerCollection(
            "androidx.recyclerview.widget.RecyclerView", true, 7
        ))
        assertEquals(false, LauncherCollectionPolicy.isAppDrawerCollection(
            "android.widget.LinearLayout", true, 12
        ))
    }

    @Test fun requiresTwoIndependentTrainingRecordings() { assertNull(choose(observation("video-1"))) }

    @Test fun acceptsOnlyExactScreenLayoutElementAndResult() {
        val result = choose(observation("video-1"), observation("video-2", left = .11, right = .21))
        assertNotNull(result)
        assertEquals("أنا", result!!.label)
        assertEquals(2, result.supportingRecordings)
        assertEquals(profile, result.expectedResultScreenKey)
        assertEquals(profileLayout, result.expectedResultLayoutKey)
        assertEquals("أنا", result.expectedText)
        assertEquals("android.widget.TextView", result.elementClassName)
        assertEquals(10_000L, result.timeoutMs)
        assertEquals("stop_without_additional_click", result.safeFallback)
        assertNotNull(result.bounds)
    }

    @Test fun carriesSuccessFailureAndLastVerificationCounters() {
        val result = choose(
            observation("video-1").copy(successCount = 2, failureCount = 1, lastVerifiedAt = 100L),
            observation("video-2").copy(successCount = 5, failureCount = 3, lastVerifiedAt = 200L)
        )
        assertNotNull(result)
        assertEquals(5, result!!.successCount)
        assertEquals(3, result.failureCount)
        assertEquals(200L, result.lastVerifiedAt)
    }

    @Test fun refusesUnverifiedOrConflictingResults() {
        assertNull(choose(observation("video-1", verified = false), observation("video-2", verified = false)))
        assertNull(choose(observation("video-1"), observation("video-2", result = "screen-wallet")))
        assertNull(choose(observation("video-1"), observation("video-2", resultLayout = "profile-layout-b")))
    }

    @Test fun refusesChangedSourceLayoutOrScreen() {
        val rows = listOf(observation("video-1"), observation("video-2"))
        assertNull(LearnedNavigationPolicy.choose(screen, "different-layout-same-labels", setOf("أنا"), rows))
        assertNull(choose(
            observation("video-1").copy(screenKey = "different-screen"),
            observation("video-2").copy(screenKey = "different-screen")
        ))
    }

    @Test fun refusesAmbiguousOrFinancialTargets() {
        assertNull(choose(
            observation("video-1", "أنا"), observation("video-2", "أنا"),
            observation("video-3", "المساعد"), observation("video-4", "المساعد")
        ))
        assertNull(choose(
            observation("video-1", "تحويل"), observation("video-2", "تحويل"),
            observation("video-3", "شراء"), observation("video-4", "شراء")
        ))
    }

    @Test fun rejectsNonClickableElements() {
        assertNull(choose(
            observation("video-1").copy(elementClickable = false),
            observation("video-2").copy(elementClickable = false)
        ))
    }

    @Test fun rejectsDisabledElements() {
        assertNull(choose(
            observation("video-1").copy(elementEnabled = false),
            observation("video-2").copy(elementEnabled = false)
        ))
    }

    @Test fun rejectsUnexpectedActionTypeAndUnsafeFallback() {
        assertNull(choose(observation("video-1").copy(actionType = "submit"), observation("video-2").copy(actionType = "submit")))
        assertNull(choose(observation("video-1").copy(safeFallback = "retry-transfer"), observation("video-2").copy(safeFallback = "retry-transfer")))
    }

    @Test fun rejectsUnexpectedElementDescriptionAndUnboundedTimeout() {
        assertNull(choose(observation("video-1").copy(expectedText = "رمز اتصال"), observation("video-2").copy(expectedText = "رمز اتصال")))
        assertNull(choose(observation("video-1").copy(expectedDescription = "زر تحويل"), observation("video-2").copy(expectedDescription = "زر تحويل")))
        assertNull(choose(observation("video-1").copy(timeoutMs = 90_000L), observation("video-2").copy(timeoutMs = 90_000L)))
    }

    @Test fun keepsLabelLearningWhenCoordinatesDisagreeOrAreInvalid() {
        val disagreement = choose(
            observation("video-1", left = .10),
            observation("video-2", left = .65, top = .70, right = .75, bottom = .80)
        )
        assertNotNull(disagreement)
        assertNull(disagreement!!.bounds)
        val invalid = choose(
            observation("video-1", left = -.1),
            observation("video-2", left = -.1)
        )
        assertNotNull(invalid)
        assertNull(invalid!!.bounds)
    }

    private fun launcherObservation(recording: String, packageName: String = "com.android.launcher3",
                                    resultLayout: String = "drawer-layout", scrollable: Boolean = true,
                                    actionType: String = "launcher_scroll_forward") =
        LearnedNavigationObservation(
            recordingId = recording,
            packageName = packageName,
            screenKey = LearnedNavigationPolicy.signature(listOf("ANDROID_LAUNCHER", packageName, "home-layout")),
            layoutKey = "home-layout",
            targetLabel = actionType,
            resultScreenKey = LearnedNavigationPolicy.signature(listOf("ANDROID_LAUNCHER", packageName, resultLayout)),
            resultLayoutKey = resultLayout,
            resultVerified = true,
            expectedText = actionType,
            elementClassName = "androidx.recyclerview.widget.RecyclerView",
            elementClickable = false,
            elementEnabled = true,
            elementScrollable = scrollable,
            left = .10, top = .20, right = .90, bottom = .85,
            actionType = actionType,
            successCondition = "result_screen_and_layout_match",
            timeoutMs = 10_000L,
            safeFallback = "stop_without_additional_click"
        )

    @Test fun acceptsLauncherScrollOnlyAfterTwoIndependentVerifiedRecordings() {
        val packageName = "com.android.launcher3"
        val currentKey = LearnedNavigationPolicy.signature(listOf("ANDROID_LAUNCHER", packageName, "home-layout"))
        val result = LearnedNavigationPolicy.choose(
            currentKey, "home-layout", setOf("launcher_scroll_forward"),
            listOf(launcherObservation("recording-1"), launcherObservation("recording-2")),
            packageName
        )
        assertNotNull(result)
        assertEquals(packageName, result!!.packageName)
        assertEquals("launcher_scroll_forward", result.actionType)
        assertEquals("drawer-layout", result.expectedResultLayoutKey)
        assertEquals(2, result.supportingRecordings)
    }

        @Test fun launcherScrollSkillRequiresRepeatedStableContainerBounds() {
        val packageName = "com.android.launcher3"
        val currentKey = LearnedNavigationPolicy.signature(listOf("ANDROID_LAUNCHER", packageName, "home-layout"))
        val first = launcherObservation("recording-1")
        val second = launcherObservation("recording-2").copy(left = null, top = null, right = null, bottom = null)
        assertNull(LearnedNavigationPolicy.choose(
            currentKey, "home-layout", setOf("launcher_scroll_forward"),
            listOf(first, second), packageName
        ))
    }


    @Test fun acceptsHorizontalPageActionWithoutScrollableFlagWhenActionWasObserved() {
        val packageName = "com.android.launcher3"
        val currentKey = LearnedNavigationPolicy.signature(listOf("ANDROID_LAUNCHER", packageName, "home-layout"))
        val result = LearnedNavigationPolicy.choose(
            currentKey, "home-layout", setOf("launcher_page_right"),
            listOf(
                launcherObservation("recording-1", scrollable = false, actionType = "launcher_page_right"),
                launcherObservation("recording-2", scrollable = false, actionType = "launcher_page_right")
            ),
            packageName
        )
        assertNotNull(result)
        assertEquals("launcher_page_right", result!!.actionType)
    }

    @Test fun horizontalDirectionsCannotBeMergedIntoOneLearnedSkill() {
        val packageName = "com.android.launcher3"
        val currentKey = LearnedNavigationPolicy.signature(listOf("ANDROID_LAUNCHER", packageName, "home-layout"))
        val result = LearnedNavigationPolicy.choose(
            currentKey, "home-layout",
            setOf("launcher_page_left", "launcher_page_right"),
            listOf(
                launcherObservation("recording-1", actionType = "launcher_page_left"),
                launcherObservation("recording-2", actionType = "launcher_page_right")
            ),
            packageName
        )
        assertNull(result)
    }

@Test fun launcherScrollSkillsCannotCrossPackagesOrUseUnverifiedContainers() {
        val packageName = "com.android.launcher3"
        val currentKey = LearnedNavigationPolicy.signature(listOf("ANDROID_LAUNCHER", packageName, "home-layout"))
        assertNull(LearnedNavigationPolicy.choose(
            currentKey, "home-layout", setOf("launcher_scroll_forward"),
            listOf(launcherObservation("recording-1"), launcherObservation("recording-2", packageName = "com.other.launcher")),
            packageName
        ))
        assertNull(LearnedNavigationPolicy.choose(
            currentKey, "home-layout", setOf("launcher_scroll_forward"),
            listOf(launcherObservation("recording-1", scrollable = false), launcherObservation("recording-2", scrollable = false)),
            packageName
        ))
        assertNull(LearnedNavigationPolicy.choose(
            currentKey, "home-layout", setOf("launcher_scroll_forward"),
            listOf(launcherObservation("recording-1"), launcherObservation("recording-2")),
            "com.immomo.biz.yaahlan"
        ))
    }

    private fun recoverySnapshot(texts: List<String>, controls: List<String>, packageName: String = "com.immomo.biz.yaahlan") =
        AgentUiSnapshot(
            packageName = packageName,
            texts = texts,
            fields = emptyList(),
            merchantBalance = null,
            isTransferScreen = false,
            elements = controls.map {
                AgentUiElement(it, "", "android.widget.Button", true, true, 0, 0, 120, 44)
            }
        )

    @Test fun adaptiveRecoveryPrefersMinimizingAnActiveRoom() {
        val result = AdaptiveUiRecovery.decide(
            recoverySnapshot(listOf("الغرفة", "المتحدثون"), listOf("تصغير", "مغادرة الغرفة"))
        )
        assertEquals(UiRecoveryAction.MINIMIZE_ROOM, result.action)
        assertEquals("تصغير", result.controlLabel)
    }

    @Test fun adaptiveRecoveryLeavesRoomOnlyWhenNoMinimizeControlExists() {
        val result = AdaptiveUiRecovery.decide(
            recoverySnapshot(listOf("الروم", "المتحدثون"), listOf("مغادرة الغرفة"))
        )
        assertEquals(UiRecoveryAction.LEAVE_ROOM, result.action)
    }

    @Test fun adaptiveRecoveryUsesOneBackForUnknownRoomAndBlocksOtherPackages() {
        assertEquals(
            UiRecoveryAction.PRESS_BACK_FROM_ROOM,
            AdaptiveUiRecovery.decide(recoverySnapshot(listOf("غرفة صوتية"), emptyList())).action
        )
        assertEquals(
            UiRecoveryAction.BLOCKED,
            AdaptiveUiRecovery.decide(recoverySnapshot(listOf("الغرفة"), listOf("تصغير"), "com.android.launcher")).action
        )
    }

    @Test fun adaptiveRecoveryNeverDismissesFinancialDialogs() {
        val result = AdaptiveUiRecovery.decide(
            recoverySnapshot(listOf("شراء", "تأكيد الدفع", "نافذة منبثقة"), listOf("إغلاق", "تأكيد"))
        )
        assertEquals(UiRecoveryAction.BLOCKED, result.action)
    }

    @Test fun merchantBalanceParserRequiresAdjacentUniqueNumber() {
        val label = AgentUiElement("رصيد حساب التاجر", "", "android.widget.TextView", false, true, 10, 100, 210, 140)
        val actual = AgentUiElement("2", "", "android.widget.TextView", false, true, 220, 100, 250, 140)
        val unrelated = AgentUiElement("18", "", "android.widget.TextView", false, true, 10, 300, 50, 340)
        assertEquals(2L, YaahlanUiBridge.parseBalance(listOf(label, actual)))
        assertNull(YaahlanUiBridge.parseBalance(listOf(label, unrelated)))
    }

    @Test fun merchantBalanceParserRejectsMultipleNearbyNumbers() {
        val label = AgentUiElement("رصيد حساب التاجر", "", "android.widget.TextView", false, true, 10, 100, 210, 140)
        val first = AgentUiElement("2", "", "android.widget.TextView", false, true, 220, 100, 250, 140)
        val second = AgentUiElement("18", "", "android.widget.TextView", false, true, 260, 100, 300, 140)
        assertNull(YaahlanUiBridge.parseBalance(listOf(label, first, second)))
    }

}
