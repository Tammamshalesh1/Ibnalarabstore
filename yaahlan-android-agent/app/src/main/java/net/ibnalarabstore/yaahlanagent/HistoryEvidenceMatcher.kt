package net.ibnalarabstore.yaahlanagent

import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone

/**
 * Matches transfer evidence only inside one accessibility row/container.
 * Text from sibling rows is never combined.
 */
object HistoryEvidenceMatcher {
    private val dateTimePattern = Regex(
        """(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{4})[ T,]+\d{1,2}:\d{2}:\d{2}"""
    )
    private val amountPattern = Regex("[−-]?[0-9٠-٩][0-9٠-٩,٬.٫]*")
    private val amountLabels = listOf(
        "الماس", "الماسات", "ماسة", "المسحوب", "سحب",
        "withdraw", "diamond", "quantity", "amount"
    ).map(::normalizeText)

    fun findRecentTimestamp(
        groups: List<List<String>>,
        targetUserId: String,
        diamonds: Long,
        referenceTime: Long
    ): String? {
        for (group in groups) {
            if (!containsExactId(group, targetUserId) || !containsAmount(group, targetUserId, diamonds)) continue
            val joined = group.joinToString(" ")
            val timestamp = dateTimePattern.find(normalizeDigits(joined))?.value ?: continue
            if (isRecent(timestamp, referenceTime)) return timestamp
        }
        return null
    }

    fun findExactTimestampGroup(
        groups: List<List<String>>,
        targetUserId: String,
        diamonds: Long,
        expectedTimestamp: String
    ): Int? {
        val parts = expectedTimestamp.trim().split(Regex("[ T,]+"))
        val expectedDate = normalizeDigits(parts.firstOrNull().orEmpty())
        val expectedTime = normalizeDigits(parts.lastOrNull().orEmpty())
        if (expectedDate.isBlank() || expectedTime.isBlank()) return null
        val exactTimestamp = Regex(
            Regex.escape(expectedDate) + "[ T,]+" + Regex.escape(expectedTime),
            RegexOption.IGNORE_CASE
        )
        return groups.indexOfFirst { group ->
            if (!containsExactId(group, targetUserId) || !containsAmount(group, targetUserId, diamonds)) {
                false
            } else {
                exactTimestamp.containsMatchIn(normalizeDigits(group.joinToString(" ")))
            }
        }.takeIf { it >= 0 }
    }

    fun shouldCaptureRowContainer(isCandidate: Boolean, nestedCandidateCount: Int): Boolean =
        isCandidate && nestedCandidateCount == 0

    fun isNearLearnedHistoryRegion(
        left: Int, top: Int, right: Int, bottom: Int,
        screenWidth: Int, screenHeight: Int, region: org.json.JSONObject
    ): Boolean = isNearLearnedHistoryRegion(
        left, top, right, bottom, screenWidth, screenHeight,
        region.optDouble("left", Double.NaN),
        region.optDouble("top", Double.NaN),
        region.optDouble("right", Double.NaN),
        region.optDouble("bottom", Double.NaN)
    )

    /**
     * Pure coordinate matcher so local JVM tests do not depend on Android's
     * mock org.json implementation. Production JSON input delegates here.
     */
    fun isNearLearnedHistoryRegion(
        left: Int, top: Int, right: Int, bottom: Int,
        screenWidth: Int, screenHeight: Int,
        learnedLeft: Double, learnedTop: Double,
        learnedRight: Double, learnedBottom: Double
    ): Boolean {
        if (screenWidth <= 0 || screenHeight <= 0 || right <= left || bottom <= top) return false
        if (!learnedLeft.isFinite() || !learnedTop.isFinite() ||
            !learnedRight.isFinite() || !learnedBottom.isFinite() ||
            learnedLeft !in 0.0..1.0 || learnedTop !in 0.0..1.0 ||
            learnedRight !in 0.0..1.0 || learnedBottom !in 0.0..1.0 ||
            learnedRight <= learnedLeft || learnedBottom <= learnedTop
        ) return false
        val centerX = (left + right) / 2.0 / screenWidth
        val centerY = (top + bottom) / 2.0 / screenHeight
        val learnedCenterX = (learnedLeft + learnedRight) / 2.0
        val learnedCenterY = (learnedTop + learnedBottom) / 2.0
        return kotlin.math.abs(centerX - learnedCenterX) <= 0.22 &&
            kotlin.math.abs(centerY - learnedCenterY) <= 0.18
    }

    fun isScreenCoordinateSpaceCompatible(
        accessibilityWidth: Int, accessibilityHeight: Int,
        bitmapWidth: Int, bitmapHeight: Int
    ): Boolean = accessibilityWidth > 0 && accessibilityHeight > 0 &&
        bitmapWidth == accessibilityWidth && bitmapHeight == accessibilityHeight

    fun isSafeProofCrop(width: Int, height: Int, screenWidth: Int, screenHeight: Int): Boolean {
        if (width < 2 || height < 2 || screenWidth <= 0 || screenHeight <= 0) return false
        val cropArea = width.toLong() * height.toLong()
        val screenArea = screenWidth.toLong() * screenHeight.toLong()
        val fullWidthShortRow = width > screenWidth * 0.90f && width <= screenWidth &&
            height <= screenHeight * 0.25f && cropArea <= screenArea * 0.25
        return fullWidthShortRow || (
            width <= screenWidth * 0.90f &&
                height <= screenHeight * 0.55f &&
                cropArea <= screenArea * 0.45
            )
    }

    fun isCandidateRowContainer(
        className: String,
        left: Int, top: Int, right: Int, bottom: Int,
        screenWidth: Int, screenHeight: Int
    ): Boolean {
        val type = className.substringAfterLast('.')
        val supported = type.endsWith("LinearLayout") || type.endsWith("RelativeLayout") ||
            type.endsWith("FrameLayout") || type.endsWith("ConstraintLayout") ||
            type.endsWith("TableRow") || type.contains("RecyclerView")
        val width = right - left
        val height = bottom - top
        return supported && screenWidth > 0 && screenHeight > 0 &&
            width >= screenWidth * 0.45f &&
            height >= 12 && height <= screenHeight * 0.35f &&
            left >= 0 && top >= 0 && right <= screenWidth && bottom <= screenHeight
    }

    fun containsExactId(texts: List<String>, targetUserId: String): Boolean {
        val id = normalizeDigits(targetUserId).trim()
        if (id.isBlank()) return false
        val pattern = Regex(
            "(?<![A-Za-z0-9._-])" + Regex.escape(id) + "(?![A-Za-z0-9._-])",
            RegexOption.IGNORE_CASE
        )
        return texts.any { pattern.containsMatchIn(normalizeDigits(it)) }
    }

    private fun containsAmount(texts: List<String>, targetUserId: String, diamonds: Long): Boolean {
        val id = normalizeDigits(targetUserId).trim()
        val idPattern = if (id.isBlank()) null else Regex(
            "(?<![A-Za-z0-9._-])" + Regex.escape(id) + "(?![A-Za-z0-9._-])",
            RegexOption.IGNORE_CASE
        )
        for (raw in texts) {
            val normalizedRaw = normalizeText(raw)
            val hasAmountLabelInSameField = amountLabels.any { label ->
                normalizedRaw.contains(label)
            }
            val withoutDate = dateTimePattern.replace(normalizeDigits(raw), " ")
            val withoutId = idPattern?.replace(withoutDate, " ") ?: withoutDate
            val isDateOrTimeOnly = Regex("""\d{1,2}:\d{2}:\d{2}""").containsMatchIn(withoutId) ||
                Regex("""\d{4}[-/.]\d{1,2}[-/.]\d{1,2}""").containsMatchIn(withoutId)
            if (isDateOrTimeOnly) continue
            for (match in amountPattern.findAll(withoutId)) {
                val parsed = parseAmount(match.value) ?: continue
                val explicitDebit = match.value.startsWith("-") || match.value.startsWith("−")
                if (parsed == diamonds && (hasAmountLabelInSameField || explicitDebit)) {
                    return true
                }
            }
        }
        return false
    }

    private fun parseAmount(raw: String): Long? {
        val value = normalizeDigits(raw.trim().removePrefix("-").removePrefix("−").removePrefix("+"))
        val groups = value.split(Regex("[.,٬٫]"))
        if (groups.size > 1 && groups.drop(1).any { it.length != 3 }) return null
        return value.filter { it in '0'..'9' }.toLongOrNull()
    }

    private fun normalizeDigits(value: String): String = value.map { c ->
        when (c) {
            in '٠'..'٩' -> ('0'.code + c.code - '٠'.code).toChar()
            in '۰'..'۹' -> ('0'.code + c.code - '۰'.code).toChar()
            else -> c
        }
    }.joinToString("")

    private fun normalizeText(value: String): String = normalizeDigits(value)
        .lowercase(Locale.ROOT).filter(Char::isLetterOrDigit)

    private fun isRecent(timestamp: String, referenceTime: Long): Boolean {
        val normalized = normalizeDigits(timestamp)
            .replace('T', ' ').replace(',', ' ').replace(Regex(" +"), " ").trim()
        val patterns = listOf(
            "yyyy-MM-dd HH:mm:ss", "yyyy/MM/dd HH:mm:ss",
            "dd-MM-yyyy HH:mm:ss", "dd/MM/yyyy HH:mm:ss",
            "dd.MM.yyyy HH:mm:ss", "MM/dd/yyyy HH:mm:ss"
        )
        for (zone in listOf(TimeZone.getDefault(), TimeZone.getTimeZone("UTC"))) {
            for (pattern in patterns) {
                val parser = SimpleDateFormat(pattern, Locale.US).apply {
                    isLenient = false
                    timeZone = zone
                }
                val parsed = try { parser.parse(normalized) } catch (_: Exception) { null } ?: continue
                if (kotlin.math.abs(parsed.time - referenceTime) <= 15 * 60 * 1000L) return true
            }
        }
        return false
    }
}
