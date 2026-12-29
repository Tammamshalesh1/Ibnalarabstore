package net.ibnalarabstore.yaahlanagent

internal object ArabicUiText {
    fun normalize(value: String): String = buildString(value.length) {
        for (char in value) {
            when (char) {
                in '\u064B'..'\u065F', '\u0670', '\u0640' -> Unit
                'أ', 'إ', 'آ', 'ٱ' -> append('ا')
                'ى' -> append('ي')
                '٠'..'٩' -> append(('0'.code + char.code - '٠'.code).toChar())
                '۰'..'۹' -> append(('0'.code + char.code - '۰'.code).toChar())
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
