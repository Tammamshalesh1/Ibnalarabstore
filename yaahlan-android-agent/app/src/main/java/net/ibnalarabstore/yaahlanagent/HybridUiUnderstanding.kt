package net.ibnalarabstore.yaahlanagent

import android.graphics.RectF

data class UiUnderstandingResult(
    val screen: String, val confidence: Double, val reason: String,
    val suggestedAction: String = "none", val targetLabel: String = "",
    val source: String = "local", val targetBounds: RectF? = null
)

class CloudUiReasoningException(val statusCode: Int) :
    java.io.IOException("Cloud UI reasoning HTTP $statusCode")

object HybridUiUnderstanding {
    private const val YAAHLAN_PACKAGE = "com.immomo.biz.yaahlan"

    fun local(snapshot: AgentUiSnapshot): UiUnderstandingResult {
        val labels = buildList {
            addAll(snapshot.texts)
            snapshot.elements.forEach {
                if (it.text.isNotBlank()) add(it.text)
                if (it.description.isNotBlank()) add(it.description)
            }
        }

        fun has(vararg options: String) = labels.any { candidate ->
            options.any { YaahlanUiBridge.matchesLabel(candidate, it) }
        }

        val profileTabVisible = has("أنا", "انا", "ملفي", "صفحتي")
        val profileTabClickable = snapshot.elements.any { element ->
            element.clickable && element.enabled &&
                (listOf(element.text, element.description).any { candidate ->
                    listOf("أنا", "انا", "ملفي", "صفحتي").any {
                        candidate.isNotBlank() && YaahlanUiBridge.matchesLabel(candidate, it)
                    }
                })
���q�^