package net.ibnalarabstore.yaahlanagent

import org.junit.Assert.assertEquals
import org.junit.Test

class LocalUiLearningStoreTest {
    @Test
    fun extractsArabicNavigationLabelsWithoutPersistingArbitraryIdsOrNames() {
        val labels = LocalUiLearningStore.extractSafeLabels(
            "أنا  الألعاب  القائمة  المحفظة  المساعد  123456789  user_private_42"
        )

        assertEquals(listOf("الألعاب", "القائمة"), labels.filter { it in setOf("الألعاب", "القائمة") })
        assertEquals(true, "أنا" in labels)
        assertEquals(true, "المحفظة" in labels)
        assertEquals(true, "المساعد" in labels)
        assertEquals(false, "123456789" in labels)
        assertEquals(false, "user_private_42" in labels)
    }

    @Test
    fun matchesArabicPhrasesAndNormalizesDiacritics() {
        val labels = LocalUiLearningStore.extractSafeLabels("مُعَرِّف التحويل وعدد الماسات")

        assertEquals(true, "معرّف التحويل" in labels)
        assertEquals(true, "عدد الماسات" in labels)
    }
}
