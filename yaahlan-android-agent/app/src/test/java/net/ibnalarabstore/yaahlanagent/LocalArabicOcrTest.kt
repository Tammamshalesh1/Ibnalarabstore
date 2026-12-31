package net.ibnalarabstore.yaahlanagent

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class LocalArabicOcrTest {
    @Test
    fun parsesArabicAndNumericWordBoundsFromHocr() {
        val hocr = """
            <span class='ocrx_word' id='word_1_1' title='bbox 12 24 110 58; x_wconf 93'>المحفظة</span>
            <span class='ocrx_word' id='word_1_2' title='bbox 130 24 188 58; x_wconf 87'>123456</span>
            <span class='ocrx_word' id='word_1_3' title='bbox 200 24 260 58; x_wconf 20'>noise</span>
        """.trimIndent()

        val words = LocalArabicOcr.parseWords(hocr)

        assertEquals(2, words.size)
        assertEquals("المحفظة", words[0].text)
        assertEquals(12, words[0].left)
        assertEquals(24, words[0].top)
        assertEquals(110, words[0].right)
        assertEquals(93, words[0].confidence)
        assertTrue(words[1].text.all { it.isDigit() })
    }
}
