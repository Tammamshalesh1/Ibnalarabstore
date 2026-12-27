package net.ibnalarabstore.yaahlanagent

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class HybridUiUnderstandingTest {
    private fun snapshot(
        texts: List<String>,
        packageName: String? = "com.immomo.biz.yaahlan",
        elements: List<AgentUiElement> = emptyList()
    ) = AgentUiSnapshot(
        packageName = packageName,
        texts = texts,
        fields = emptyList(),
        merchantBalance = null,
        isTransferScreen = false,
        elements = elements
    )

    @Test
    fun identifiesTransferScreenOnlyWhenAllRequiredSignalsArePresent() {
        val result = HybridUiUnderstanding.local(snapshot(
            listOf("معرّف التحويل", "عدد الماسات", "تحويل", "رصيد حساب التاجر")
        ))

        assertEquals("transfer", result.screen)
        assertTrue(result.confidence >= 0.99)
        assertEquals("none", result.suggestedAction)
    }

    @Test
    fun doesNotClassifyIncompleteTransferScreen() {
        val result = HybridUiUnderstanding.local(snapshot(
            listOf("معرّف التحويل", "عدد الماسات", "تحويل")
        ))

        assertEquals("unknown", result.screen)
        assertEquals(0.0, result.confidence, 0.0)
        assertEquals("none", result.suggestedAction)
    }

    @Test
    fun recognizesDailyTaskWithoutSuggestingAnUnsafeAction() {
        val result = HybridUiUnderstanding.local(snapshot(listOf("المهمة اليومية", "استلام")))

        assertEquals("daily_task", result.screen)
        assertEquals("none", result.suggestedAction)
    }

    @Test
    fun suggestsDismissOnlyForAnAdvertisementWithSkipControl() {
        val result = HybridUiUnderstanding.local(snapshot(listOf("إعلان", "تخطي")))

        assertEquals("advertisement", result.screen)
        assertEquals("dismiss_known_ad", result.suggestedAction)
        assertEquals("تخطي", result.targetLabel)
    }

    @Test
    fun doesNotSuggestDismissForAmbiguousPopup() {
        val result = HybridUiUnderstanding.local(snapshot(
            listOf("موافق", "إلغاء"),
            elements = listOf(
                AgentUiElement("موافق", "", "Button", true, true, 0, 0, 100, 50)
            )
        ))

        assertEquals("popup", result.screen)
        assertEquals("none", result.suggestedAction)
    }

    @Test
    fun recognizesHomeOnlyInsideYaahlanPackageWithIndependentTabSignals() {
        val result = HybridUiUnderstanding.local(snapshot(
            listOf("أنا", "الألعاب"),
            packageName = "com.immomo.biz.yaahlan"
        ))

        assertEquals("home", result.screen)
        assertFalse(result.suggestedAction == "open_profile")
    }

    @Test
    fun refusesHomeClassificationWhenPackageDoesNotMatch() {
        val result = HybridUiUnderstanding.local(snapshot(
            listOf("أنا", "الألعاب", "المجموعات", "الدردشات"),
            packageName = "com.example.other"
        ))

        assertEquals("unknown", result.screen)
        assertEquals("none", result.suggestedAction)
    }

    @Test
    fun arabicLabelMatchingNormalizesHamzaAndDiacriticsWithoutFuzzyMatching() {
        assertTrue(YaahlanUiBridge.matchesLabel("أَنَا", "انا"))
        assertTrue(YaahlanUiBridge.matchesLabel("مُعَرِّف التحويل", "معرف التحويل"))
        assertFalse(YaahlanUiBridge.matchesLabel("المساعد", "مساعدتي"))
    }
}
