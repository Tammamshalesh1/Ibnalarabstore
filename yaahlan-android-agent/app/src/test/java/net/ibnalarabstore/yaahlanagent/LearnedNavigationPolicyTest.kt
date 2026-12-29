package net.ibnalarabstore.yaahlanagent

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class LearnedNavigationPolicyTest {
    private val screen = "screen-home"

    @Test
    fun requiresTwoIndependentTrainingRecordings() {
        val oneRecording = listOf(
            LearnedNavigationObservation("video-1", screen, "أنا", .10, .10, .20, .20)
        )
        assertNull(LearnedNavigationPolicy.choose(screen, setOf("أنا"), oneRecording))
    }

    @Test
    fun selectsOnlyTargetConfirmedByIndependentRecordings() {
        val observations = listOf(
            LearnedNavigationObservation("video-1", screen, "أنا", .10, .10, .20, .20),
            LearnedNavigationObservation("video-2", screen, "أنا", .11, .10, .21, .20)
        )
        val result = LearnedNavigationPolicy.choose(screen, setOf("أنا"), observations)
        assertNotNull(result)
        assertEquals("أنا", result!!.label)
        assertEquals(2, result.supportingRecordings)
        assertNotNull(result.bounds)
    }

    @Test
    fun refusesAmbiguousTargetsForTheSameScreen() {
        val observations = listOf(
            LearnedNavigationObservation("video-1", screen, "أنا"),
            LearnedNavigationObservation("video-2", screen, "أنا"),
            LearnedNavigationObservation("video-3", screen, "المساعد"),
            LearnedNavigationObservation("video-4", screen, "المساعد")
        )
        assertNull(LearnedNavigationPolicy.choose(screen, setOf("أنا", "المساعد"), observations))
    }

    @Test
    fun refusesUnsafeAndUnapprovedActions() {
        val observations = listOf(
            LearnedNavigationObservation("video-1", screen, "تحويل"),
            LearnedNavigationObservation("video-2", screen, "تحويل"),
            LearnedNavigationObservation("video-3", screen, "شراء"),
            LearnedNavigationObservation("video-4", screen, "شراء")
        )
        assertNull(LearnedNavigationPolicy.choose(screen, setOf("تحويل", "شراء"), observations))
    }

    @Test
    fun keepsLabelLearningWhenCoordinatesDisagree() {
        val observations = listOf(
            LearnedNavigationObservation("video-1", screen, "أنا", .10, .10, .20, .20),
            LearnedNavigationObservation("video-2", screen, "أنا", .65, .70, .75, .80)
        )
        val result = LearnedNavigationPolicy.choose(screen, setOf("أنا"), observations)
        assertNotNull(result)
        assertEquals("أنا", result!!.label)
        assertNull(result.bounds)
    }

    @Test
    fun requiresExactCurrentScreenSignature() {
        val observations = listOf(
            LearnedNavigationObservation("video-1", "different-screen", "أنا"),
            LearnedNavigationObservation("video-2", "different-screen", "أنا")
        )
        assertNull(LearnedNavigationPolicy.choose(screen, setOf("أنا"), observations))
    }
}
