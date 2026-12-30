package net.ibnalarabstore.yaahlanagent

import org.junit.Assert.assertEquals
import org.junit.Test

class ArabicUiTextTest {
    @Test fun normalizesArabicDiacriticsAlefVariantsAndDigits() {
        assertEquals("المحفظة123", ArabicUiText.normalize("اَلْمَحْفَظَة ١٢٣"))
        assertEquals("انا", ArabicUiText.normalize("أَنَا"))
    }

    @Test fun extractsOnlyAllowlistedLabelsFromOcrLines() {
        val found = ArabicUiText.extractKnownMarkers(
            "هذه صفحة المحفظة\nالرصيد الحالي ١٥٠٠٠\nكلمة مرور سرية",
            listOf("المحفظة", "الرصيد", "تحويل")
        )
        assertEquals(listOf("المحفظة", "الرصيد"), found)
        assertEquals(listOf("المحفظة"), ArabicUiText.extractKnownMarkers("محفظتي", listOf("المحفظة")))
    }

    @Test fun normalizesArabicAndPersianDigitsInsideLatinIdentifiers() {
        assertEquals("user-123_A", ArabicUiText.normalizeDigits("user-١٢٣_A"))
        assertEquals("user-123_A", ArabicUiText.normalizeDigits("user-۱۲۳_A"))
        assertEquals("ABC-123", ArabicUiText.normalizeDigits("ABC-123"))
    }

    @Test fun doesNotPromoteUnrecognizedTextIntoExecutableLabels() {
        assertEquals(emptyList<String>(), ArabicUiText.extractKnownMarkers(
            "اضغط هنا لتأكيد عملية الدفع", listOf("أنا", "المحفظة", "المساعد")
        ))
    }
}
