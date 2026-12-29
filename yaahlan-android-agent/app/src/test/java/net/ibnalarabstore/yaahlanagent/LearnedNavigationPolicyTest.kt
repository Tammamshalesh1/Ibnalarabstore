package net.ibnalarabstore.yaahlanagent

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class LearnedNavigationPolicyTest {
    private val screen = "screen-home"
    private val layout = "layout-home"
    private val profile = "screen-profile"
    private val profileLayout = "layout-profile"

    private fun observation(
        recording: String,
        label: String = "أنا",
        result: String = profile,
        resultLayout: String = profileLayout,
        verified: Boolean = true,
        left: Double? = .10,
        top: Double? = .10,
        right: Double? = .20,
        bottom: Double? = .20
    ) = LearnedNavigationObservation(
        recordingId = recording,
        screenKey = screen,
        layoutKey = layout,
        targetLabel = label,
        resultScreenKey = result,
        resultLayoutKey = resultLayout,
        resultVerified = verified,
        left = left, top = top, right = right, bottom = bottom
    )

    @Test
    fun requiresTwoIndependentTrainingRecordings() {
        assertNull(LearnedNavigationPolicy.choose(
            screen, layout, setOf("أنا"), listOf(observation("video-1"))
        ))
    }

    @Test
    fun selectsTransitionOnlyWhenIndependentRecordingsAgreeOnScreenAndLayout() {
        val observations = listOf(
            observation("video-1", left = .10),
            observation("video-2", left = .11, right = .21)
        )
        val result = LearnedNavigationPolicy.choose(screen, layout, setOf("أنا"), observations)
        assertNotNull(result)
        assertEquals("أنا", result!!.label)
        assertEquals(2, result.supportingRecordings)
        assertEquals(profile, result.expectedResultScreenKey)
        assertEquals(profileLayout, result.expectedResultLayoutKey)
        assertNotNull(result.bounds)
    }

    @Test
    fun refusesActionsWithoutVerifiedResultScreen() {
        val observations = listOf(
            observation("video-1", verified = false),
            observation("video-2", verified = false)
        )
        assertNull(LearnedNavigationPolicy.choose(screen, layout, setOf("أنا"), observations))
    }

    @Test
    fun refusesConflictingResultScreensAcrossRecordings() {
        val observations = listOf(
            observation("video-1", result = "screen-profile"),
            observation("video-2", result = "screen-wallet")
        )
        assertNull(LearnedNavigationPolicy.choose(screen, layout, setOf("أنا"), observations))
    }

    @Test
    fun refusesConflictingResultLayoutsAcrossRecordings() {
        val observations = listOf(
            observation("video-1", resultLayout = "profile-layout-a"),
            observation("video-2", resultLayout = "profile-layout-b")
        )
        assertNull(LearnedNavigationPolicy.choose(screen, layout, setOf("أنا"), observations))
    }

    @Test
    fun refusesOldSkillWhenSourceLayoutChangesEvenIfLabelsMatch() {
        val observations = listOf(
            observation("video-1"),
            observation("video-2")
        )
        assertNull(LearnedNavigationPolicy.choose(
            screen, "different-layout-same-labels", setOf("أنا"), observations
        ))
    }

    @Test
    fun refusesAmbiguousTargetsForTheSameSourceScreen() {
        val observations = listOf(
            observation("video-1", "أنا"),
            observation("video-2", "أنا"),
            observation("video-3", "المساعد"),
            observation("video-4", "المساعد")
        )
        assertNull(LearnedNavigationPolicy.choose(screen, layout, setOf("أنا", "المساعد"), observations))
    }

    @Test
    fun refusesUnsafeAndUnapprovedActions() {
        val observations = listOf(
            observation("video-1", "تحويل"),
            observation("video-2", "تحويل"),
            observation("video-3", "شراء"),
            observation("video-4", "شراء")
        )
        assertNull(LearnedNavigationPolicy.choose(screen, layout, setOf("تحويل", "شراء"), observations))
    }

    @Test
    fun keepsLabelLearningWhenCoordinatesDisagree() {
        val observations = listOf(
            observation("video-1", left = .10),
            observation("video-2", left = .65, top = .70, right = .75, bottom = .80)
        )
        val result = LearnedNavigationPolicy.choose(screen, layout, setOf("أنا"), observations)
        assertNotNull(result)
        assertEquals("أنا", result!!.label)
        assertNull(result.bounds)
    }

    @Test
    fun requiresExactCurrentScreenSignature() {
        val observations = listOf(
            observation("video-1").copy(screenKey = "different-screen"),
            observation("video-2").copy(screenKey = "different-screen")
        )
        assertNull(LearnedNavigationPolicy.choose(screen, layout, setOf("أنا"), observations))
    }
}
