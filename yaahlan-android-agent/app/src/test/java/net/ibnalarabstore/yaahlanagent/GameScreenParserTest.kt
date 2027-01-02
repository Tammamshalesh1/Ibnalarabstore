package net.ibnalarabstore.yaahlanagent

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class GameScreenParserTest {
    @Test
    fun parsesExplicitEnglishGameLabels() {
        val result = GameScreenParser.parse(
            """
            Winning item: Dragon
            Winner: Player 7
            Bet count: 3
            Bet: 10 diamonds
            Profit: 25
            Loss: 5
            Round: 4
            Duration: 00:42
            """.trimIndent()
        )

        assertEquals("Dragon", result.winnerItem)
        assertNull(result.winnerName)
        assertEquals(3, result.betCount)
        assertEquals(listOf("10"), result.betValues)
        assertEquals("25", result.profit)
        assertEquals("5", result.loss)
        assertEquals("4", result.round)
        assertEquals("00:42", result.duration)
    }

    @Test
    fun parsesExplicitArabicLabelsAndEasternDigits() {
        val result = GameScreenParser.parse(
            """
            العنصر الفائز: التنين
            عدد الرهانات: ٢
            رهان: ١٠٠ ماسة
            الربح: ٥٠
            الخسارة: ١٠
            الجولة: ٣
            المدة: ٣٠ ثانية
            """.trimIndent()
        )

        assertEquals("التنين", result.winnerItem)
        assertEquals(2, result.betCount)
        assertEquals(listOf("100"), result.betValues)
        assertEquals("50", result.profit)
        assertEquals("10", result.loss)
        assertEquals("3", result.round)
        assertEquals("30 ثانية", result.duration)
    }

    @Test
    fun preservesNegativeProfitAndThousandsSeparators() {
        val result = GameScreenParser.parse(
            """
            Profit: -1,250
            Loss: 2,000
            """.trimIndent()
        )
        assertEquals("-1,250", result.profit)
        assertEquals("2,000", result.loss)
    }

    @Test
    fun doesNotTreatAmbiguousProfitLossAsTwoSeparateValues() {
        val result = GameScreenParser.parse("Profit/Loss: -5")
        assertNull(result.profit)
        assertNull(result.loss)
    }

    @Test
    fun doesNotInventFieldsWhenLabelsAreAbsent() {
        val result = GameScreenParser.parse("Dragon 100 200 300")
        assertNull(result.winnerItem)
        assertNull(result.winnerName)
        assertNull(result.betCount)
        assertEquals(emptyList<String>(), result.betValues)
        assertNull(result.profit)
        assertNull(result.loss)
        assertNull(result.round)
        assertNull(result.duration)
    }
}
