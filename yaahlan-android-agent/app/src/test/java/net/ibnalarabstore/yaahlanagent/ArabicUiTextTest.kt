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

    @Test fun normalizesArabicAndPersianDigitsWithoutChangingLatinIdentifiers() {
        assertEquals("user123abc", ArabicUiText.normalize("user١٢٣abc"))
        assertEquals("user123abc", ArabicUiText.normalize("user۱۲۳abc"))
        assertEquals("id-AB_123", "id-AB_١٢٣".map { c ->
            if (c in '٠'..'٩') ('0'.code + c.code - '٠'.code).toChar() else c
        }.joinToString(""))
    }

    @Test fun doesNotPromoteUnrecognizedTextIntoExecutableLabels() {
        assertEquals(emptyList<String>(), ArabicUiText.extractKnownMarkers(
            "اضغط هنا لتأكيد عملية الدفع", listOf("أنا", "المحفظة", "المساعد")
        ))
    }
}
