package net.ibnalarabstore.yaahlanagent

internal object ArabicUiText {
    fun normalizeDigits(value: String): String = buildString(value.length) {
        for (char in value) {
            when (char.code) {
                in 0x0660..0x0669 -> append(('0'.code + char.code - 0x0660).toChar())
                in 0x06F0..0x06F9 -> append(('0'.code + char.code - 0x06F0).toChar())
                else -> append(char)
            }
        }
    }

    fun normalize(value: String): String = buildString(value.length) {
        for (char in value) {
            when {
                char in ('\u064B'..'\u065F') -> Unit
                char == '\u0670' || char == '\u0640' -> Unit
                char == 'أ' || char == 'إ' || char == 'آ' || char == 'ٱ' -> append('ا')
                char == 'ى' -> append('ي')
                char in ('٠'..'٩') -> append(('0'.code + char.code - '٠'.code).toChar())
                char in ('۰'..'۹') -> append(('0'.code + char.code - '۰'.code).toChar())
                else -> if (char.isLetterOrDigit()) append(char.lowercaseChar())
            }
        }
    }

    fun extractKnownMarkers(text: String, allowlist: Collection<String>): List<String> {
        val lines = text.lineSequence()
            .map(::normalize)
            .filter { it.length >= 2 }
            .toList()
        return allowlist.filter { marker ->
            val normalizedMarker = normalize(marker)
            val aliases = if (marker == "المحفظة") {
                setOf(normalizedMarker, normalize("محفظتي"))
            } else setOf(normalizedMarker)
            aliases.any { alias ->
                alias.isNotEmpty() && lines.any { line ->
                    line == alias || line.startsWith(alias) || line.endsWith(alias)
                }
            }
        }.distinct()
    }
}
