package net.ibnalarabstore.yaahlanagent

/**
 * Unified local reasoning facade for live UI evidence and retained learning.
 *
 * Learning can enrich explanations, but it cannot authorize an action or replace
 * contradictory live evidence. This class is deliberately side-effect free.
 */
object UnifiedUiIntelligence {
    fun analyze(
        context: android.content.Context,
        snapshot: AgentUiSnapshot,
        observedLabels: List<String> = snapshot.texts
    ): UiUnderstandingResult {
        val live = HybridUiUnderstanding.local(snapshot)
        val learned = LocalUiLearningStore.categoryForCurrentScreen(context, observedLabels)
        val videoObserved = LocalUiLearningStore.matchesVideoObservedPattern(context, observedLabels)
        val notes = listOfNotNull(
            live.reason,
            learned?.let { "ذاكرة مؤكدة: $it" },
            if (videoObserved) "دليل إضافي من نمط فيديو تدريبي محفوظ." else null
        )
        return live.copy(
            reason = notes.joinToString("؛ ").take(240),
            learnedCategory = learned,
            videoPatternObserved = videoObserved
        )
    }

    /**
     * Plans only allowlisted navigation. A plan is a proposal, never an instruction
     * to execute; the caller must re-read and validate the UI after every step.
     */
    fun planNavigation(goalLabel: String, snapshot: AgentUiSnapshot): UiNavigationPlan {
        val goal = goalLabel.trim()
        val allowedGoals = setOf("أنا", "المحفظة", "المساعد")
        if (snapshot.packageName != "com.immomo.biz.yaahlan" || goal !in allowedGoals) {
            return UiNavigationPlan(goal, emptyList(), false, "الهدف أو التطبيق غير معتمد للتنقل.")
        }
        val current = HybridUiUnderstanding.local(snapshot).screen
        val alreadyThere = when (goal) {
            "أنا" -> current == "profile"
            "المحفظة" -> current == "wallet"
            else -> current == "assistant"
        }
        if (alreadyThere) return UiNavigationPlan(goal, emptyList(), true, "الهدف ظاهر بالفعل.")
        val steps = when (goal) {
            "أنا" -> listOf(UiNavigationStep("أنا", "open_profile"))
            "المحفظة" -> listOf(
                UiNavigationStep("أنا", "open_profile"),
                UiNavigationStep("المحفظة", "open_wallet")
            )
            else -> listOf(
                UiNavigationStep("أنا", "open_profile"),
                UiNavigationStep("المحفظة", "open_wallet"),
                UiNavigationStep("المساعد", "open_assistant")
            )
        }
        return UiNavigationPlan(goal, steps, true, "خطة مقترحة؛ يجب التحقق من كل انتقال قبل الخطوة التالية.")
    }
}

data class UiNavigationStep(val targetLabel: String, val action: String)

data class UiNavigationPlan(
    val goalLabel: String,
    val steps: List<UiNavigationStep>,
    val allowed: Boolean,
    val reason: String
)
