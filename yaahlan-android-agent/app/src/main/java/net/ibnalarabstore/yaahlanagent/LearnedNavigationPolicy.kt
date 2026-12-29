package net.ibnalarabstore.yaahlanagent

/**
 * A learned navigation decision is accepted only when independent training recordings
 * agree on the same safe target for the exact current UI-state signature.
 *
 * This policy intentionally excludes transfer, confirmation, purchase, and form actions.
 */
internal data class LearnedNavigationObservation(
    val recordingId: String,
    val screenKey: String,
    val targetLabel: String,
    val left: Double? = null,
    val top: Double? = null,
    val right: Double? = null,
    val bottom: Double? = null
)

internal data class LearnedNavigationBounds(
    val left: Double,
    val top: Double,
    val right: Double,
    val bottom: Double
)

internal data class LearnedNavigationDecision(
    val label: String,
    val bounds: LearnedNavigationBounds?,
    val supportingRecordings: Int
)

internal object LearnedNavigationPolicy {
    private val safeTargets = setOf("أنا", "المحفظة", "المساعد")

    fun choose(
        currentScreenKey: String,
        allowedTargets: Set<String>,
        observations: List<LearnedNavigationObservation>
    ): LearnedNavigationDecision? {
        if (currentScreenKey.isBlank()) return null
        val eligible = observations.asSequence()
            .filter { it.screenKey == currentScreenKey && it.targetLabel in safeTargets &&
                it.targetLabel in allowedTargets && it.recordingId.isNotBlank() }
            .groupBy { it.targetLabel }
            .mapNotNull { (label, rows) ->
                val independent = rows.distinctBy { it.recordingId }
                if (independent.map { it.recordingId }.distinct().size < 2) null
                else label to independent
            }
        // Two different learned targets for the same screen are ambiguous. Do not guess.
        if (eligible.size != 1) return null
        val (label, rows) = eligible.single()
        val validBounds = rows.mapNotNull { row ->
            val l = row.left ?: return@mapNotNull null
            val t = row.top ?: return@mapNotNull null
            val r = row.right ?: return@mapNotNull null
            val b = row.bottom ?: return@mapNotNull null
            if (!l.isFinite() || !t.isFinite() || !r.isFinite() || !b.isFinite() ||
                l < 0.0 || t < 0.0 || r > 1.0 || b > 1.0 ||
                r <= l || b <= t || r - l > 0.55 || b - t > 0.55
            ) null else LearnedNavigationBounds(l, t, r, b)
        }
        val bounds = if (validBounds.size >= 2) {
            val first = validBounds.first()
            val consistent = validBounds.filter {
                kotlin.math.abs((it.left + it.right) / 2.0 - (first.left + first.right) / 2.0) <= 0.025 &&
                    kotlin.math.abs((it.top + it.bottom) / 2.0 - (first.top + first.bottom) / 2.0) <= 0.025
            }
            if (consistent.size >= 2) LearnedNavigationBounds(
                consistent.map { it.left }.average(),
                consistent.map { it.top }.average(),
                consistent.map { it.right }.average(),
                consistent.map { it.bottom }.average()
            ) else null
        } else null
        return LearnedNavigationDecision(label, bounds, rows.size)
    }
}
