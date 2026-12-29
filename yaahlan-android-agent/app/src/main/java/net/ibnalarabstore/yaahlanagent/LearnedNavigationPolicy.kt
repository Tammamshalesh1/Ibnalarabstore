package net.ibnalarabstore.yaahlanagent

import java.security.MessageDigest

/**
 * A learned navigation decision is accepted only when independent training recordings
 * agree on source markers, exact accessibility layout, safe click target, and resulting layout.
 * Transfer, purchase, confirmation, and form actions are never executable skills.
 */
internal data class LearnedNavigationObservation(
    val recordingId: String,
    val screenKey: String,
    val layoutKey: String,
    val targetLabel: String,
    val resultScreenKey: String,
    val resultLayoutKey: String,
    val resultVerified: Boolean,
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
    val supportingRecordings: Int,
    val expectedResultScreenKey: String,
    val expectedResultLayoutKey: String
)

internal object LearnedNavigationPolicy {
    private val safeTargets = setOf("أنا", "المحفظة", "المساعد")

    fun signature(markers: List<String>): String {
        val normalized = markers.distinct().sorted()
        if (normalized.isEmpty()) return ""
        val bytes = MessageDigest.getInstance("SHA-256")
            .digest(normalized.joinToString("|").toByteArray(Charsets.UTF_8))
        return bytes.joinToString("") { "%02x".format(it) }
    }

    fun choose(
        currentScreenKey: String,
        currentLayoutKey: String,
        allowedTargets: Set<String>,
        observations: List<LearnedNavigationObservation>
    ): LearnedNavigationDecision? {
        if (currentScreenKey.isBlank() || currentLayoutKey.isBlank()) return null
        val eligible = observations.asSequence()
            .filter {
                it.screenKey == currentScreenKey &&
                    it.layoutKey == currentLayoutKey &&
                    it.resultVerified &&
                    it.resultScreenKey.isNotBlank() &&
                    it.resultScreenKey != currentScreenKey &&
                    it.resultLayoutKey.isNotBlank() &&
                    it.resultLayoutKey != currentLayoutKey &&
                    it.targetLabel in safeTargets &&
                    it.targetLabel in allowedTargets &&
                    it.recordingId.isNotBlank()
            }
            .groupBy { it.targetLabel }
            .mapNotNull { (label, rows) ->
                val independent = rows.distinctBy { it.recordingId }
                val resultKeys = independent.map { it.resultScreenKey }.distinct()
                val resultLayouts = independent.map { it.resultLayoutKey }.distinct()
                if (independent.size < 2 || resultKeys.size != 1 || resultLayouts.size != 1) null
                else Triple(label, independent, resultKeys.single() to resultLayouts.single())
            }
        // Different targets or different result states for the same source layout are ambiguous.
        if (eligible.size != 1) return null
        val (label, rows, expectedResult) = eligible.single()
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
        return LearnedNavigationDecision(label, bounds, rows.size, expectedResult.first, expectedResult.second)
    }
}
