package net.ibnalarabstore.yaahlanagent

import org.junit.Assert.assertEquals
import org.junit.Test

class LocalUiActionRoutingTest {
    private fun element(text: String, clickable: Boolean = true) = AgentUiElement(
        text = text, description = "", className = "android.widget.TextView",
        clickable = clickable, enabled = true,
        left = 10, top = 10, right = 100, bottom = 60
    )

    @Test
    fun profileScreenSuggestsWalletTabLocally() {
        val snapshot = AgentUiSnapshot(
            packageName = "com.immomo.biz.yaahlan",
            texts = listOf("الملف الشخصي", "محفظتي"),
            fields = emptyList(), merchantBalance = null, isTransferScreen = false,
            elements = listOf(element("محفظتي"))
        )
        val result = HybridUiUnderstanding.local(snapshot)
        assertEquals("profile", result.screen)
        assertEquals("open_wallet", result.suggestedAction)
        assertEquals("محفظتي", result.targetLabel)
    }

    @Test
    fun walletScreenSuggestsAssistantTabLocally() {
        val snapshot = AgentUiSnapshot(
            packageName = "com.immomo.biz.yaahlan",
            texts = listOf("الرصيد", "سجل المعاملات", "المساعد"),
            fields = emptyList(), merchantBalance = 150_000L, isTransferScreen = false,
            elements = listOf(element("المساعد"))
        )
        val result = HybridUiUnderstanding.local(snapshot)
        assertEquals("wallet", result.screen)
        assertEquals("open_assistant", result.suggestedAction)
    }

    @Test
    fun sharedUnderstandingDistinguishesResolvedAndroidHomeAndAppDrawer() {
        val home = HybridUiUnderstanding.launcher("com.android.launcher3", true, false)
        val drawer = HybridUiUnderstanding.launcher("com.android.launcher3", true, true)
        val unrelated = HybridUiUnderstanding.launcher("com.example.other", false, true)
        assertEquals("android_home", home.screen)
        assertEquals("app_drawer", drawer.screen)
        assertEquals("unknown", unrelated.screen)
        assertEquals("accessibility_structure", drawer.source)
    }

    @Test
    fun persistentAssistantTabAloneDoesNotClassifyEveryScreenAsAssistant() {
        val snapshot = AgentUiSnapshot(
            packageName = "com.immomo.biz.yaahlan",
            texts = listOf("أنا", "المساعد", "الألعاب", "المجموعات"),
            fields = emptyList(), merchantBalance = null, isTransferScreen = false,
            elements = listOf(element("أنا"), element("المساعد"))
        )
        val result = HybridUiUnderstanding.local(snapshot)
        assertEquals("home", result.screen)
        assertEquals("open_profile", result.suggestedAction)
    }
}



class AdaptiveUiRecoveryTest {
    private fun element(text: String, clickable: Boolean = true) =
        AgentUiElement(text, "", "android.widget.Button", clickable, true, 10, 10, 200, 80)

    private fun snapshot(texts: List<String>, controls: List<String>) =
        AgentUiSnapshot(
            packageName = "com.immomo.biz.yaahlan",
            texts = texts,
            fields = emptyList(),
            merchantBalance = null,
            isTransferScreen = false,
            elements = controls.map(::element)
        )

    @Test fun skipsAdOnlyWhenExactSkipControlIsVisible() {
        val result = AdaptiveUiRecovery.decide(snapshot(listOf("إعلان", "محتوى ممول"), listOf("تخطي")))
        assertEquals(UiRecoveryAction.SKIP_AD, result.action)
        assertEquals("تخطي", result.controlLabel)
    }

    @Test fun minimizesRoomBeforeLeavingIt() {
        val result = AdaptiveUiRecovery.decide(snapshot(listOf("الغرفة", "المتحدثون"), listOf("تصغير", "مغادرة الغرفة")))
        assertEquals(UiRecoveryAction.MINIMIZE_ROOM, result.action)
        assertEquals("تصغير", result.controlLabel)
    }

    @Test fun closesRoomOverlayOnlyInsideRecognizedRoom() {
        val result = AdaptiveUiRecovery.decide(snapshot(listOf("الغرفة", "الروم المصغر"), listOf("إغلاق")))
        assertEquals(UiRecoveryAction.CLOSE_ROOM_OVERLAY, result.action)
    }

    @Test fun pressesAndroidBackWhenRoomHasNoVisibleMinimizeOrExitControl() {
        val result = AdaptiveUiRecovery.decide(snapshot(listOf("الروم", "المتحدثون", "إرسال"), listOf("إرسال")))
        assertEquals(UiRecoveryAction.PRESS_BACK_FROM_ROOM, result.action)
    }

    @Test fun usesOnlyTheVisibleRoomExitOptionAfterBackRevealsIt() {
        val result = AdaptiveUiRecovery.decide(snapshot(listOf("الروم", "خيارات الغرفة"), listOf("إيقاف الروم", "إلغاء")))
        assertEquals(UiRecoveryAction.LEAVE_ROOM, result.action)
        assertEquals("إيقاف الروم", result.controlLabel)
    }

    @Test fun recognizesVisibleRoomExitConfirmationAfterBack() {
        val result = AdaptiveUiRecovery.decide(snapshot(listOf("هل أنت متأكد من مغادرة الغرفة؟"), listOf("تأكيد المغادرة", "إلغاء")))
        assertEquals(UiRecoveryAction.CONFIRM_ROOM_EXIT, result.action)
        assertEquals("تأكيد المغادرة", result.controlLabel)
    }

    @Test fun recognizesStopRoomConfirmationButtonWhenItIsActuallyVisible() {
        val result = AdaptiveUiRecovery.decide(snapshot(listOf("هل أنت متأكد من إيقاف الروم؟"), listOf("تأكيد إيقاف الروم", "إلغاء")))
        assertEquals(UiRecoveryAction.CONFIRM_ROOM_EXIT, result.action)
        assertEquals("تأكيد إيقاف الروم", result.controlLabel)
    }

    @Test fun blocksUnknownRoomWhenBackCannotBeSafelyClassified() {
        val result = AdaptiveUiRecovery.decide(snapshot(listOf("غرفة صوتية"), emptyList()))
        assertEquals(UiRecoveryAction.PRESS_BACK_FROM_ROOM, result.action)
    }

    @Test fun neverDismissesFinancialOrTransferDialogsAutomatically() {
        val result = AdaptiveUiRecovery.decide(snapshot(
            listOf("شراء", "تأكيد", "نافذة منبثقة"),
            listOf("إغلاق", "تأكيد")
        ))
        assertEquals(UiRecoveryAction.BLOCKED, result.action)
    }

    @Test fun ignoresScreensFromOtherPackages() {
        val result = AdaptiveUiRecovery.decide(
            AgentUiSnapshot("com.android.launcher", listOf("الغرفة"), emptyList(), null, false)
        )
        assertEquals(UiRecoveryAction.BLOCKED, result.action)
    }
}
