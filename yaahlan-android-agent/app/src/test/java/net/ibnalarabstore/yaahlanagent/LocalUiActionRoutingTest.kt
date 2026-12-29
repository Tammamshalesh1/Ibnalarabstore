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
