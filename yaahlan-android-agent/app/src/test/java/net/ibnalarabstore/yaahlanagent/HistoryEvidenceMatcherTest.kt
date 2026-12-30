package net.ibnalarabstore.yaahlanagent

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone

class HistoryEvidenceMatcherTest {
    private val timestamp = "2026-12-28 10:20:30"
    private val rows = listOf(
        listOf("معرف المستخدم: 12345", "خصم الماسات: -10000", timestamp)
    )

    private fun referenceTime(): Long {
        val parser = SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US).apply {
            isLenient = false
            timeZone = TimeZone.getDefault()
        }
        return parser.parse(timestamp)!!.time
    }

    @Test
    fun acceptsRecipientAmountAndRecentTimestampInTheSameRow() {
        assertEquals(
            timestamp,
            HistoryEvidenceMatcher.findRecentTimestamp(rows, "12345", 10_000L, referenceTime())
        )
    }

    @Test
    fun rejectsRecipientAmountAndTimestampSplitAcrossAdjacentRows() {
        val adjacentRows = listOf(
            listOf("معرف المستخدم: 12345"),
            listOf("خصم الماسات: -10000"),
            listOf(timestamp)
        )
        assertNull(
            HistoryEvidenceMatcher.findRecentTimestamp(
                adjacentRows, "12345", 10_000L, referenceTime()
            )
        )
    }

    @Test
    fun rejectsAmountFromAnotherRowEvenWhenRecipientAndTimestampMatch() {
        val adjacentRows = listOf(
            listOf("معرف المستخدم: 12345", timestamp),
            listOf("خصم الماسات: -10000")
        )
        assertNull(
            HistoryEvidenceMatcher.findRecentTimestamp(
                adjacentRows, "12345", 10_000L, referenceTime()
            )
        )
    }

    @Test
    fun proofMustMatchAllEvidenceInsideOneGroup() {
        assertEquals(
            0,
            HistoryEvidenceMatcher.findExactTimestampGroup(rows, "12345", 10_000L, timestamp)
        )
        val split = listOf(
            listOf("معرف المستخدم: 12345"),
            listOf("خصم الماسات: -10000"),
            listOf(timestamp)
        )
        assertNull(
            HistoryEvidenceMatcher.findExactTimestampGroup(split, "12345", 10_000L, timestamp)
        )
    }

    @Test
    fun doesNotAcceptDifferentRecipientOrAmount() {
        assertNull(
            HistoryEvidenceMatcher.findRecentTimestamp(rows, "99999", 10_000L, referenceTime())
        )
        assertNull(
            HistoryEvidenceMatcher.findRecentTimestamp(rows, "12345", 9_999L, referenceTime())
        )
    }

    @Test
    fun supportsArabicIndicDigits() {
        val arabicRows = listOf(
            listOf("معرف المستخدم: ١٢٣٤٥", "خصم الماسات: -١٠٠٠٠", "٢٠٢٦-١٢-٢٨ ١٠:٢٠:٣٠")
        )
        assertTrue(
            HistoryEvidenceMatcher.findRecentTimestamp(
                arabicRows, "12345", 10_000L, referenceTime()
            ) != null
        )
    }

    @Test
    fun acceptsCompactLayoutRowsButRejectsScreenSizedContainers() {
        assertTrue(
            HistoryEvidenceMatcher.isCandidateRowContainer(
                "android.widget.LinearLayout", 0, 500, 1080, 650, 1080, 2400
            )
        )
        assertTrue(
            !HistoryEvidenceMatcher.isCandidateRowContainer(
                "android.widget.LinearLayout", 0, 0, 1080, 2400, 1080, 2400
            )
        )
    }

    @Test
    fun rejectsUnlabelledPositiveNumberAsTransferAmount() {
        val ambiguous = listOf(
            listOf("معرف المستخدم: 12345", "10000", timestamp)
        )
        assertNull(
            HistoryEvidenceMatcher.findRecentTimestamp(
                ambiguous, "12345", 10_000L, referenceTime()
            )
        )
    }
    @Test
    fun rejectsParentContainerWhenNestedHistoryRowsWereFound() {
        assertTrue(!HistoryEvidenceMatcher.shouldCaptureRowContainer(true, 2))
        assertTrue(!HistoryEvidenceMatcher.shouldCaptureRowContainer(true, 1))
        assertTrue(HistoryEvidenceMatcher.shouldCaptureRowContainer(true, 0))
        assertTrue(!HistoryEvidenceMatcher.shouldCaptureRowContainer(false, 0))
    }

    @Test
    fun rejectsMatchingNumberWhenAmountLabelIsOnlyInAnotherAccessibilityField() {
        val splitLabel = listOf(
            listOf("معرف المستخدم: 12345", "الماس المسحوب", "10000", timestamp)
        )
        assertNull(
            HistoryEvidenceMatcher.findRecentTimestamp(
                splitLabel, "12345", 10_000L, referenceTime()
            )
        )
    }

    @Test
    fun acceptsExplicitDebitAmountWithoutSeparateLabel() {
        val debit = listOf(
            listOf("معرف المستخدم: 12345", "-10000", timestamp)
        )
        assertEquals(
            timestamp,
            HistoryEvidenceMatcher.findRecentTimestamp(
                debit, "12345", 10_000L, referenceTime()
            )
        )
    }

    @Test
    fun rejectsDateAndTimeThatAreSeparatedByOtherRowFields() {
        val splitTimestamp = listOf(
            listOf(
                "معرف المستخدم: 12345",
                "خصم الماسات: -10000",
                "تاريخ: 2026-12-28",
                "وقت آخر: 10:20:30"
            )
        )
        assertNull(
            HistoryEvidenceMatcher.findExactTimestampGroup(
                splitTimestamp, "12345", 10_000L, timestamp
            )
        )
    }

    @Test
    fun acceptsNativeYaahlanHistoryRowWithoutInventedLabels() {
        val nativeRow = listOf(
            listOf("-909", "ID:110784160", "2026-12-24 22:07:58")
        )
        assertEquals(
            0,
            HistoryEvidenceMatcher.findExactTimestampGroup(
                nativeRow, "110784160", 909L, "2026-12-24 22:07:58"
            )
        )
    }

    @Test
    fun nativeHistoryRowStillRequiresExactRecipientAndDebitAmount() {
        val nativeRow = listOf(
            listOf("-909", "ID:110784160", "2026-12-24 22:07:58")
        )
        assertNull(
            HistoryEvidenceMatcher.findExactTimestampGroup(
                nativeRow, "110784161", 909L, "2026-12-24 22:07:58"
            )
        )
        assertNull(
            HistoryEvidenceMatcher.findExactTimestampGroup(
                nativeRow, "110784160", 910L, "2026-12-24 22:07:58"
            )
        )
    }

    @Test
    fun acceptsNativeYaahlanHistoryRowInLiveRecentMatcher() {
        val nativeTimestamp = "2026-12-24 22:07:58"
        val parser = SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US).apply {
            isLenient = false
            timeZone = TimeZone.getDefault()
        }
        val nativeReference = parser.parse(nativeTimestamp)!!.time
        val nativeRow = listOf(
            listOf("-909", "ID:110784160", nativeTimestamp)
        )
        assertEquals(
            nativeTimestamp,
            HistoryEvidenceMatcher.findRecentTimestamp(
                nativeRow, "110784160", 909L, nativeReference
            )
        )
    }

    @Test
    fun rejectsScreenshotWhenAccessibilityAndBitmapCoordinateSpacesDiffer() {
        assertTrue(HistoryEvidenceMatcher.isScreenCoordinateSpaceCompatible(1080, 2400, 1080, 2400))
        assertTrue(!HistoryEvidenceMatcher.isScreenCoordinateSpaceCompatible(1080, 2400, 2400, 1080))
        assertTrue(!HistoryEvidenceMatcher.isScreenCoordinateSpaceCompatible(0, 2400, 1080, 2400))
    }

    @Test
    fun acceptsFullWidthCompactHistoryRowAsProofCrop() {
        assertTrue(
            HistoryEvidenceMatcher.isSafeProofCrop(
                width = 1536, height = 110, screenWidth = 1536, screenHeight = 441
            )
        )
    }

    @Test
    fun rejectsFullWidthTallOrBroadProofCrop() {
        assertTrue(
            !HistoryEvidenceMatcher.isSafeProofCrop(
                width = 1536, height = 300, screenWidth = 1536, screenHeight = 441
            )
        )
        assertTrue(
            !HistoryEvidenceMatcher.isSafeProofCrop(
                width = 100, height = 100, screenWidth = 0, screenHeight = 441
            )
        )
    }

    @Test
    fun liveProofRowMustBeNearTheRegionLearnedFromTrainingVideo() {
        val learned = org.json.JSONObject()
            .put("left", 0.05).put("top", 0.35)
            .put("right", 0.95).put("bottom", 0.52)
        assertTrue(
            HistoryEvidenceMatcher.isNearLearnedHistoryRegion(
                20, 160, 1480, 225, 1536, 441, learned
            )
        )
        assertTrue(
            !HistoryEvidenceMatcher.isNearLearnedHistoryRegion(
                20, 350, 1480, 420, 1536, 441, learned
            )
        )
    }

}
