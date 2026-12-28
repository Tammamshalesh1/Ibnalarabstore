package net.ibnalarabstore.yaahlanagent

import android.graphics.Bitmap
import android.graphics.Color
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

data class VisualTapPoint(
    val x: Float,
    val y: Float,
    val confidence: Float,
    val radius: Float
)

/**
 * Finds the short-lived circular touch indicator drawn by Android's visible-taps setting.
 * Coordinates are normalized to the original video frame. Results are training evidence only;
 * they are never replayed as executable taps without separate screen/target verification.
 */
object TouchIndicatorDetector {
    internal fun candidateRadii(minSide: Int): List<Int> {
        if (minSide <= 0) return emptyList()
        // Redmi 8's recording shows a translucent touch halo roughly 24 px in
        // radius after normalization to a 480 px short side. Keep smaller
        // candidates for compact indicators and include larger accessibility
        // overlay rings without relying on a specific color.
        return listOf(5, 7, 9, 12, 16, 20, 24, 28)
            .map { (it * minSide / 480f).toInt().coerceIn(3, 32) }
            .distinct()
    }

    fun detect(bitmap: Bitmap): List<VisualTapPoint> {
        if (bitmap.width < 32 || bitmap.height < 32) return emptyList()
        val maxSide = 480
        val scale = min(1f, maxSide.toFloat() / max(bitmap.width, bitmap.height))
        val sample = if (scale < 1f) {
            Bitmap.createScaledBitmap(
                bitmap,
                (bitmap.width * scale).toInt().coerceAtLeast(1),
                (bitmap.height * scale).toInt().coerceAtLeast(1),
                true
            )
        } else bitmap
        val width = sample.width
        val height = sample.height
        val pixels = IntArray(width * height)
        sample.getPixels(pixels, 0, width, 0, 0, width, height)
        if (sample !== bitmap) sample.recycle()

        fun luminance(x: Int, y: Int): Float {
            if (x !in 0 until width || y !in 0 until height) return 0f
            val color = pixels[y * width + x]
            return (Color.red(color) * 0.299f + Color.green(color) * 0.587f + Color.blue(color) * 0.114f)
        }

        val minSide = min(width, height)
        val radii = candidateRadii(minSide)
        val step = max(3, minSide / 120)
        val candidates = mutableListOf<VisualTapPoint>()
        val angleCount = 16
        for (y in 24 until height - 24 step step) {
            for (x in 24 until width - 24 step step) {
                for (radius in radii) {
                    var ringSum = 0f
                    var outerSum = 0f
                    var innerSum = 0f
                    var ringHits = 0
                    for (index in 0 until angleCount) {
                        val angle = 2.0 * PI * index / angleCount
                        val dx = cos(angle).toFloat()
                        val dy = sin(angle).toFloat()
                        val ring = luminance(x + (dx * radius).toInt(), y + (dy * radius).toInt())
                        val outer = luminance(x + (dx * radius * 1.65f).toInt(), y + (dy * radius * 1.65f).toInt())
                        ringSum += ring
                        outerSum += outer
                        if (kotlin.math.abs(ring - outer) >= 12f) ringHits++
                        innerSum += luminance(x + (dx * radius * 0.45f).toInt(), y + (dy * radius * 0.45f).toInt())
                    }
                    val ringContrast = kotlin.math.abs(ringSum / angleCount - outerSum / angleCount)
                    val dotContrast = kotlin.math.abs(innerSum / angleCount - outerSum / angleCount)
                    val circularity = ringHits.toFloat() / angleCount
                    val score = max(dotContrast * 0.8f, ringContrast) * (0.45f + 0.55f * circularity)
                    if (score >= 18f && (dotContrast >= 20f || (ringContrast >= 18f && ringHits >= 10))) {
                        candidates.add(
                            VisualTapPoint(
                                x.toFloat() / width,
                                y.toFloat() / height,
                                (score / 72f).coerceIn(0f, 1f),
                                radius.toFloat() / minSide
                            )
                        )
                    }
                }
            }
        }
        val selected = mutableListOf<VisualTapPoint>()
        for (candidate in candidates.sortedByDescending { it.confidence }) {
            if (selected.none {
                val dx = (it.x - candidate.x) * width
                val dy = (it.y - candidate.y) * height
                sqrt(dx * dx + dy * dy) <= max(12f, candidate.radius * minSide * 2.2f)
            }) selected.add(candidate)
            if (selected.size >= 8) break
        }
        return selected
    }
}
