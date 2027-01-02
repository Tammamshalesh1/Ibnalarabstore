package net.ibnalarabstore.yaahlanagent

import java.util.Locale

data class ParsedGameObservation(
    val winnerItem: String?,
    val winnerName: String?,
    val betCount: Int?,
    val betValues: List<String>,
    val profit: String?,
    val loss: String?,
    val round: String?,
    val duration: String?,
    val rawLines: List<String>
)

object GameScreenParser {
    private val winnerItemLabel = Regex("winning\\s+item|winning\\s+number|العنصر\\s+الفائز|الرقم\\s+الفائز|النتيجة\\s+الفائزة", RegexOption.IGNORE_CASE)
    private val winnerLabel = Regex("\\bwinner\\b|\\bwon\\b|الفائز(?:ة|ون)?|الفائزة", RegexOption.IGNORE_CASE)
    private val betLabel = Regex("\\bbets?\\b|\\bwagers?\\b|رهان(?:ات)?|مراهن(?:ة|ات)", RegexOption.IGNORE_CASE)
    private val countLabel = Regex("bet\\s+count|number\\s+of\\s+bets|عدد\\s+الرهانات|عدد\\s+المراهنات", RegexOption.IGNORE_CASE)
    private val profitLabel = Regex("profit|earnings|total\\s+win|ربح|الأرباح|ارباح|المكسب", RegexOption.IGNORE_CASE)
    private val lossLabel = Regex("loss|lost|total\\s+loss|خسارة|الخسائر", RegexOption.IGNORE_CASE)
    private val roundLabel = Regex("\\bround\\b|الجولة|جولة|الدور", RegexOption.IGNORE_CASE)
    private val durationLabel = Regex("duration|elapsed|time\\s+left|مدة|المدة|الوقت", RegexOption.IGNORE_CASE)
    private val numberPattern = Regex("(?<![\\p{L}\\p{N}])[+−-]?\\d+(?:[.,]\\d+)?")
    private val durationPattern = Regex("\\b\\d{1,2}:\\d{2}(?::\\d{2})?\\b|\\d+\\s*(?:s|sec|secs|seconds|دقيقة|دقائق|ثانية|ثواني)", RegexOption.IGNORE_CASE)

    fun parse(text: String): ParsedGameObservation {
        val lines = text.lineSequence()
            .map { normalizeDigits(it).replace(Regex("\\s+"), " ").trim() }
            .filter { it.isNotBlank() }
            .take(500)
            .toList()

        val winnerItem = extractLabelValue(lines, winnerItemLabel)
        val winnerName = if (winnerItem == null) extractLabelValue(lines, winnerLabel) else null

        val betLines = lines.filter { betLabel.containsMatchIn(it) && !countLabel.containsMatchIn(it) }
        val betCount = extractCount(lines)
        val betValues = betLines.flatMap { line ->
            val after = valueAfterLabel(line, betLabel)
            val candidate = if (after.isNotBlank()) after else line
            numberPattern.findAll(candidate).map { it.value }.toList()
        }.distinct().take(50)

        val profit = extractNumericLabelValue(lines, profitLabel, lossLabel)
        val loss = extractNumericLabelValue(lines, lossLabel, profitLabel)
        val round = extractLabelValue(lines, roundLabel)
        val duration = lines.firstNotNullOfOrNull { line ->
            if (!durationLabel.containsMatchIn(line)) null
            else durationPattern.find(line)?.value ?: numberPattern.find(line)?.value
        }

        return ParsedGameObservation(
            winnerItem = winnerItem,
            winnerName = winnerName,
            betCount = betCount,
            betValues = betValues,
            profit = profit,
            loss = loss,
            round = round,
            duration = duration,
            rawLines = lines
        )
    }

    private fun extractCount(lines: List<String>): Int? {
        for (line in lines) {
            if (countLabel.containsMatchIn(line)) {
                val value = numberPattern.find(valueAfterLabel(line, countLabel))?.value?.replace(",", "")?.toDoubleOrNull()
                if (value != null && value >= 0 && value <= 1_000_000) return value.toInt()
            }
            val before = Regex("([\\d,]{1,9})\\s*(?:bets?|wagers?|رهانات|رهان|مراهنات)", RegexOption.IGNORE_CASE)
                .find(line)?.groupValues?.getOrNull(1)?.replace(",", "")?.toIntOrNull()
            if (before != null) return before
        }
        return null
    }

    private fun extractNumericLabelValue(lines: List<String>, label: Regex, conflictingLabel: Regex): String? {
        for (line in lines) {
            if (!label.containsMatchIn(line) || conflictingLabel.containsMatchIn(line)) continue
            val value = valueAfterLabel(line, label)
            val number = numberPattern.find(value)?.value
                ?: numberPattern.find(line)?.value
            if (number != null) return number
        }
        return null
    }

    private fun extractLabelValue(lines: List<String>, label: Regex): String? {
        for (index in lines.indices) {
            val line = lines[index]
            val match = label.find(line) ?: continue
            val after = line.substring(match.range.last + 1)
                .trim(' ', ':', '=', '-', '—', '|')
            if (after.isNotBlank() && after.any { it.isLetterOrDigit() }) return after.take(120)
            val next = lines.getOrNull(index + 1)?.trim().orEmpty()
            if (next.isNotBlank() && next.length <= 120 && !numberPattern.matches(next)) return next
        }
        return null
    }

    private fun valueAfterLabel(line: String, label: Regex): String {
        val match = label.find(line) ?: return ""
        return line.substring(match.range.last + 1).trim(' ', ':', '=', '—', '|')
    }

    private fun normalizeDigits(value: String): String = value.map { char ->
        when (char) {
            in '٠'..'٩' -> ('0'.code + char.code - '٠'.code).toChar()
            in '۰'..'۹' -> ('0'.code + char.code - '۰'.code).toChar()
            else -> char
        }
    }.joinToString("")
}
