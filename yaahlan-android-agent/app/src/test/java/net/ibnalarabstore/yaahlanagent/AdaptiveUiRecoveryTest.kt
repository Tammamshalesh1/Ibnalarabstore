package net.ibnalarabstore.yaahlanagent

import org.junit.Assert.assertEquals
import org.junit.Test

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

    @Test fun leavesRoomOnlyWhenNoMinimizeControlExists() {
        val result = AdaptiveUiRecovery.decide(snapshot(listOf("الروم", "المتحدثون"), listOf("مغادرة الغرفة")))
        assertEquals(UiRecoveryAction.LEAVE_ROOM, result.action)
    }

    @Test fun blocksUnknownRoomWithoutSafeControl() {
        val result = AdaptiveUiRecovery.decide(snapshot(listOf("غرفة صوتية", "المتحدثون"), emptyList()))
        assertEquals(UiRecoveryAction.BLOCKED, result.action)
    }

    @Test fun neverDismissesFinancialOrTransferDialogsAutomatically() {
        val result = AdaptiveUiRecovery.decide(snapshot(
            listOf("شراء", "تأكيد", "نافذة منبثقة"),
            listOf("إغلاق", "تأكيد")
        ))
        assertEquals(UiRecoveryAction.NONE, result.action)
    }

    @Test fun ignoresScreensFromOtherPackages() {
        val result = AdaptiveUiRecovery.decide(
            AgentUiSnapshot("com.android.launcher", listOf("الغرفة"), emptyList(), null, false)
        )
        assertEquals(UiRecoveryAction.BLOCKED, result.action)
    }
}
