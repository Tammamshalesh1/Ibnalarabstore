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
        expectedText = label,
        expectedDescription = label,
        elementClassName = "android.widget.TextView",
        safeFallback = "stop_without_additional_click",
        left = left, top = top, right = right, bottom = bottom
    )

    private fun choose(vararg observations: LearnedNavigationObservation) =
        LearnedNavigationPolicy.choose(screen, layout, setOf("أنا", "المحفظة", "المساعد"), observations.toList())

    @Test fun requiresTwoIndependentTrainingRecordings() { assertNull(choose(observation("video-1"))) }

    @Test fun acceptsOnlyExactScreenLayoutElementAndResult() {
        val result = choose(observation("video-1"), observation("video-2", left = .11, right = .21))
        assertNotNull(result)
        assertEquals("أنا", result!!.label)
        assertEquals(2, result.supportingRecordings)
        assertEquals(profile, result.expectedResultScreenKey)
        assertEquals(profileLayout, result.expectedResultLayoutKey)
        assertEquals("أنا", result.expectedText)
        assertEquals("android.widget.TextView", result.elementClassName)
        assertEquals(10_000L, result.timeoutMs)
        assertEquals("stop_without_additional_click", result.safeFallback)
        assertNotNull(result.bounds)
    }

    @Test fun carriesSuccessFailureAndLastVerificationCounters() {
        val result = choose(
            observation("video-1").copy(successCount = 2, failureCount = 1, lastVerifiedAt = 100L),
            observation("video-2").copy(successCount = 5, failureCount = 3, lastVerifiedAt = 200L)
        )
        assertNotNull(result)
        assertEquals(5, result!!.successCount)
        assertEquals(3, result.failureCount)
        assertEquals(200L, result.lastVerifiedAt)
    }

    @Test fun refusesUnverifiedOrConflictingResults() {
        assertNull(choose(observation("video-1", verified = false), observation("video-2", verified = false)))
        assertNull(choose(observation("video-1"), observation("video-2", result = "screen-wallet")))
        assertNull(choose(observation("video-1"), observation("video-2", resultLayout = "profile-layout-b")))
    }

    @Test fun refusesChangedSourceLayoutOrScreen() {
        val rows = listOf(observation("video-1"), observation("video-2"))
        assertNull(LearnedNavigationPolicy.choose(screen, "different-layout-same-labels", setOf("أنا"), rows))
        assertNull(choose(
            observation("video-1").copy(screenKey = "different-screen"),
            observation("video-2").copy(screenKey = "different-screen")
        ))
    }

    @Test fun refusesAmbiguousOrFinancialTargets() {
        assertNull(choose(
            observation("video-1", "أنا"), observation("video-2", "أنا"),
            observation("video-3", "المساعد"), observation("video-4", "المساعد")
        ))
        assertNull(choose(
            observation("video-1", "تحويل"), observation("video-2", "تحويل"),
            observation("video-3", "شراء"), observation("video-4", "شراء")
        ))
    }

    @Test fun rejectsDisabledElements() {
        assertNull(choose(
            observation("video-1").copy(elementEnabled = false),
            observation("video-2").copy(elementEnabled = false)
        ))
    }

    @Test fun rejectsUnexpectedActionTypeAndUnsafeFallback() {
        assertNull(choose(observation("video-1").copy(actionType = "submit"), observation("video-2").copy(actionType = "submit")))
        assertNull(choose(observation("video-1").copy(safeFallback = "retry-transfer"), observation("video-2").copy(safeFallback = "retry-transfer")))
    }

    @Test fun rejectsUnexpectedElementDescriptionAndUnboundedTimeout() {
        assertNull(choose(observation("video-1").copy(expectedText = "رمز اتصال"), observation("video-2").copy(expectedText = "رمز اتصال")))
        assertNull(choose(observation("video-1").copy(expectedDescription = "زر تحويل"), observation("video-2").copy(expectedDescription = "زر تحويل")))
        assertNull(choose(observation("video-1").copy(timeoutMs = 90_000L), observation("video-2").copy(timeoutMs = 90_000L)))
    }

    @Test fun keepsLabelLearningWhenCoordinatesDisagreeOrAreInvalid() {
        val disagreement = choose(
            observation("video-1", left = .10),
            observation("video-2", left = .65, top = .70, right = .75, bottom = .80)
        )
        assertNotNull(disagreement)
        assertNull(disagreement!!.bounds)
        val invalid = choose(
            observation("video-1", left = -.1),
            observation("video-2", left = -.1)
        )
        assertNotNull(invalid)
        assertNull(invalid!!.bounds)
    }
}
