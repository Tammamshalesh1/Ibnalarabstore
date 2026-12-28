package net.ibnalarabstore.yaahlanagent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class VideoLearningArchiveTest {
    @Test
    fun correlatesEveryTapWithItsNearestLocallyAnalyzedFrame() {
        val actions = JSONArray()
            .put(JSONObject().put("label", "tap").put("atMs", 1_000L).put("x", 0.42).put("y", 0.61).put("left", 0.30).put("top", 0.50).put("right", 0.50).put("bottom", 0.70))
            .put(JSONObject().put("label", "أنا").put("atMs", 4_500L).put("x", 0.15).put("y", 0.92).put("left", 0.10).put("top", 0.80).put("right", 0.20).put("bottom", 0.99))
        val frames = listOf(
            JSONObject().put("atMs", 900L).put("labels", JSONArray().put("أنا"))
                .put("touchPoints", JSONArray().put(JSONObject().put("x", 0.41).put("y", 0.62).put("confidence", 0.91).put("radius", 0.012)))
                .put("safeWordBoxes", JSONArray().put(JSONObject().put("label", "أنا").put("x", 0.41).put("y", 0.62))),
            JSONObject().put("atMs", 4_800L).put("labels", JSONArray().put("محفظتي"))
                .put("touchPoints", JSONArray().put(JSONObject().put("x", 0.14).put("y", 0.93).put("confidence", 0.88)))
        )

        val steps = VideoLearningArchive.correlateActionsWithFrames(actions, frames)

        assertEquals(2, steps.length())
        assertEquals(900L, steps.getJSONObject(0).getLong("frameAtMs"))
        assertEquals(0.42, steps.getJSONObject(0).getJSONObject("action").getDouble("x"), 0.0001)
        assertEquals("أنا", steps.getJSONObject(0).getJSONArray("visibleSafeLabels").getString(0))
        assertEquals(0.41, steps.getJSONObject(0).getJSONObject("visualTap").getDouble("x"), 0.0001)
        assertEquals(0.62, steps.getJSONObject(0).getJSONObject("visualTap").getDouble("y"), 0.0001)
        assertEquals("أنا", steps.getJSONObject(0).getJSONObject("action").getString("label"))
        assertEquals(4_800L, steps.getJSONObject(1).getLong("frameAtMs"))
        assertEquals(0.92, steps.getJSONObject(1).getJSONObject("action").getDouble("y"), 0.0001)
    }

    @Test
    fun keepsRepeatedTapsAndReturnsEmptyWhenThereAreNoFrames() {
        val actions = JSONArray()
            .put(JSONObject().put("label", "tap").put("atMs", 1_000L))
            .put(JSONObject().put("label", "tap").put("atMs", 1_100L))

        assertEquals(0, VideoLearningArchive.correlateActionsWithFrames(actions, emptyList()).length())
        val frames = listOf(JSONObject().put("atMs", 1_050L).put("labels", JSONArray()))
        assertEquals(2, VideoLearningArchive.correlateActionsWithFrames(actions, frames).length())
    }

    @Test
    fun touchIndicatorDetectorIncludesLargeVisibleTapHalos() {
        val radii = TouchIndicatorDetector.candidateRadii(480)

        assertTrue(radii.contains(24))
        assertTrue(radii.contains(28))
        assertTrue(radii.contains(5))
        assertTrue(TouchIndicatorDetector.candidateRadii(0).isEmpty())
    }

    @Test
    fun preservesVisualTapEvidenceWhenImportedVideoHasNoAccessibilityActions() {
        val snapshots = listOf(
            JSONObject().put("atMs", 900L)
                .put("labels", JSONArray())
                .put("touchPoints", JSONArray().put(JSONObject()
                    .put("x", 0.20).put("y", 0.80).put("confidence", 0.91).put("radius", 0.02))),
            JSONObject().put("atMs", 1_350L)
                .put("labels", JSONArray())
                .put("touchPoints", JSONArray().put(JSONObject()
                    .put("x", 0.205).put("y", 0.802).put("confidence", 0.84).put("radius", 0.02))),
            JSONObject().put("atMs", 2_000L)
                .put("labels", JSONArray().put("محفظتي"))
                .put("safeWordBoxes", JSONArray().put(JSONObject()
                    .put("label", "محفظتي").put("x", 0.21).put("y", 0.79)))
        )

        val steps = VideoLearningArchive.correlateVisualTapsWithoutActions(snapshots)

        assertEquals(1, steps.length())
        val step = steps.getJSONObject(0)
        assertEquals("visual_only", step.getString("evidenceType"))
        assertTrue(!step.getBoolean("replayEligible"))
        assertEquals("visual_tap", step.getJSONObject("action").getString("label"))
        assertEquals(0.20, step.getJSONObject("visualTap").getDouble("x"), 0.0001)
        assertEquals("محفظتي", step.getJSONObject("nearbySafeWord").getString("label"))
    }

    @Test
    fun samplesImportedVideoForVisibleTapsWithoutRecordedAccessibilityActions() {
        val ordinaryClipTimes = VideoLearningArchive.importedVideoVisualSampleTimes(40_800L)

        assertTrue(ordinaryClipTimes.isNotEmpty())
        assertEquals(0L, ordinaryClipTimes.first())
        assertEquals(40_800L, ordinaryClipTimes.last())
        assertTrue(ordinaryClipTimes.size <= 120)
        assertTrue(ordinaryClipTimes.zipWithNext().all { (first, second) -> second - first <= 450L })

        val longClipTimes = VideoLearningArchive.importedVideoVisualSampleTimes(180_000L)
        assertEquals(120, longClipTimes.size)
        assertEquals(0L, longClipTimes.first())
        assertEquals(180_000L, longClipTimes.last())
        assertTrue(longClipTimes.zipWithNext().all { (first, second) -> second > first })

        assertTrue(VideoLearningArchive.importedVideoVisualSampleTimes(0L).isEmpty())
    }
    @Test
    fun learnsNativeTransferRowLocationFromVideoOcrWithoutPersistingPersonalValues() {
        val words = listOf(
            LocalOcrWord("-909", 100, 180, 150, 220, 90),
            LocalOcrWord("ID:110784160", 400, 180, 650, 220, 92),
            LocalOcrWord("2026-12-24", 900, 235, 1120, 275, 88),
            LocalOcrWord("22:07:58", 1130, 235, 1280, 275, 89)
        )
        val region = VideoLearningArchive.extractNativeHistoryRowRegion(words, 1536, 441)

        assertTrue(region != null)
        assertTrue(region!!.getDouble("left") in 0.0..1.0)
        assertTrue(region.getDouble("right") > region.getDouble("left"))
        assertTrue(!region.has("id"))
        assertTrue(!region.has("amount"))
        assertTrue(!region.has("timestamp"))
    }

    @Test
    fun aggregatesRepeatedVideoHistoryRowLocations() {
        val first = VideoLearningArchive.extractNativeHistoryRowRegion(
            listOf(
                LocalOcrWord("-909", 100, 180, 150, 220, 90),
                LocalOcrWord("ID:110784160", 400, 180, 650, 220, 92),
                LocalOcrWord("2026-12-24", 900, 235, 1120, 275, 88),
                LocalOcrWord("22:07:58", 1130, 235, 1280, 275, 89)
            ), 1536, 441
        )!!
        val aggregate = VideoLearningArchive.aggregateHistoryRegion(listOf(first, first))!!
        assertEquals(2, aggregate.getInt("observations"))
        assertTrue(aggregate.getDouble("top") < 0.5)
    }

    @Test
    fun learnsNativeHistoryWhenOcrSplitsSignIdAndTimestampPunctuation() {
        val words = listOf(
            LocalOcrWord("-", 90, 180, 105, 220, 88),
            LocalOcrWord("909", 108, 180, 150, 220, 90),
            LocalOcrWord("ID", 400, 180, 440, 220, 92),
            LocalOcrWord(":", 442, 180, 450, 220, 80),
            LocalOcrWord("110784160", 452, 180, 650, 220, 92),
            LocalOcrWord("2026", 900, 235, 970, 275, 88),
            LocalOcrWord("-", 972, 235, 980, 275, 80),
            LocalOcrWord("12", 982, 235, 1010, 275, 88),
            LocalOcrWord("-", 1012, 235, 1020, 275, 80),
            LocalOcrWord("24", 1022, 235, 1050, 275, 88),
            LocalOcrWord("22", 1080, 235, 1110, 275, 89),
            LocalOcrWord(":", 1112, 235, 1120, 275, 80),
            LocalOcrWord("07", 1122, 235, 1150, 275, 89),
            LocalOcrWord(":", 1152, 235, 1160, 275, 80),
            LocalOcrWord("58", 1162, 235, 1190, 275, 89)
        )

        assertTrue(VideoLearningArchive.extractNativeHistoryRowRegion(words, 1536, 441) != null)
    }

    @Test
    fun rejectsNativeHistoryWhenTimestampLineAppearsAboveDebitLine() {
        val words = listOf(
            LocalOcrWord("-909", 100, 235, 150, 275, 90),
            LocalOcrWord("ID:110784160", 400, 235, 650, 275, 92),
            LocalOcrWord("2026-12-24", 900, 180, 1120, 220, 88),
            LocalOcrWord("22:07:58", 1130, 180, 1280, 220, 89)
        )

        assertTrue(VideoLearningArchive.extractNativeHistoryRowRegion(words, 1536, 441) == null)
    }

    @Test
    fun rejectsConflictingHistoryRegionObservationsInsteadOfAveragingThem() {
        val first = org.json.JSONObject()
            .put("left", 0.05).put("top", 0.35).put("right", 0.95).put("bottom", 0.52)
        val conflicting = org.json.JSONObject()
            .put("left", 0.05).put("top", 0.72).put("right", 0.95).put("bottom", 0.88)

        assertTrue(VideoLearningArchive.aggregateHistoryRegion(listOf(first, conflicting)) == null)
    }

    @Test
    fun importedVideoOcrSamplingIncludesBothEndsForVeryShortClips() {
        val oneMillisecond = VideoLearningArchive.importedVideoOcrSampleTimes(1L)
        assertEquals(listOf(0L, 1L), oneMillisecond)
        val oneSecond = VideoLearningArchive.importedVideoOcrSampleTimes(1_000L)
        assertEquals(2, oneSecond.size)
        assertEquals(0L, oneSecond.first())
        assertEquals(1_000L, oneSecond.last())
        assertEquals(listOf(0L), VideoLearningArchive.importedVideoOcrSampleTimes(1_000L, 1))
    }

    @Test
    fun importedVideoKeepsDistributedOcrFramesAlongsideVisualTapSamples() {
        val duration = 180_000L
        val ocr = VideoLearningArchive.importedVideoOcrSampleTimes(duration)
        val visual = VideoLearningArchive.importedVideoVisualSampleTimes(duration)
        val selected = VideoLearningArchive.selectVideoFrameTimes(ocr, ocr, visual)

        assertTrue(ocr.size <= 60)
        assertEquals(0L, ocr.first())
        assertEquals(duration, ocr.last())
        assertTrue(ocr.zipWithNext().all { (a, b) -> b > a })
        assertTrue(selected.size <= 120)
        assertTrue(ocr.all { it in selected })
        assertTrue(selected.contains(visual.first()))
        assertTrue(selected.contains(visual.last()))
    }

    @Test
    fun ocrFramesTakePriorityWhenVideoFrameBudgetIsLimited() {
        val selected = VideoLearningArchive.selectVideoFrameTimes(
            priorityOcrFrameTimes = listOf(0L, 2_000L, 4_000L),
            ocrFrameTimes = (0L..20_000L step 2_000L).toList(),
            visualFrameTimes = (0L..20_000L step 100L).toList(),
            maxFrames = 5
        )

        assertTrue(listOf(0L, 2_000L, 4_000L).all { it in selected })
        assertEquals(5, selected.size)
        assertTrue(selected.contains(20_000L))
    }


    @Test
    fun preservesClickOcrEvidenceBeforePeriodicFramesForLongRecordings() {
        val clicks = (0L..300_000L step 1_000L).toList()
        val periodic = (0L..300_000L step 2_000L).toList()
        val selected = VideoLearningArchive.selectVideoFrameTimes(
            priorityOcrFrameTimes = clicks,
            ocrFrameTimes = periodic,
            visualFrameTimes = emptyList(),
            maxFrames = 120
        )

        assertEquals(120, selected.size)
        assertTrue(selected.first() == clicks.first())
        assertTrue(selected.last() == clicks.last())
    }

}
