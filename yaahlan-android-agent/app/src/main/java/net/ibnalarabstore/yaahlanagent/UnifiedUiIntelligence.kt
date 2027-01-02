package net.ibnalarabstore.yaahlanagent

data class UiUnderstandingResult(
    val screen: String,
    val confidence: Double,
    val reason: String,
    val learnedCategory: String? = null,
    val videoPatternObserved: Boolean = false
)

object UnifiedUiIntelligence {
    private const val YAAHLAN_PACKAGE = "com.immomo.biz.yaahlan"

    fun local(snapshot: AgentUiSnapshot): UiUnderstandingResult {
        if (snapshot.packageName != YAAHLAN_PACKAGE) return understandGenericApp(snapshot)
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
        }
        val secondaryTabCount = listOf(
            arrayOf("الألعاب", "الالعاب", "ألعاب", "العاب"),
            arrayOf("المجموعات", "مجموعة", "المجموعات"),
            arrayOf("الدردشات", "دردشات", "المحادثات")
        ).count { candidates -> has(*candidates) }

        if (has("معرف التحويل", "معرّف التحويل") && has("عدد الماسات", "الماس") &&
            has("تحويل") && has("رصيد حساب التاجر", "رصيد التاجر")
        ) {
            return UiUnderstandingResult("transfer", .99, "حقول التحويل ورصيد التاجر ظاهرة.")
        }

        if (has("مهمة يومية", "المهمة اليومية", "مكافأة يومية", "استلام المهمة")) {
            return UiUnderstandingResult("daily_task", .94, "ظهرت مؤشرات مهمة يومية.")
        }

        if (has("إعلان", "اعلان") && has("تخطي", "إغلاق الإعلان", "اغلاق الاعلان")) {
            return UiUnderstandingResult("advertisement", .96, "إعلان مع خيار تخطٍ ظاهر.")
        }

        // The home tab bar can expose only some labels through accessibility.
        // Require Yaahlan's package plus multiple independent tab signals; only
        // offer a tap when the profile tab itself is visibly clickable.
        if (snapshot.packageName == YAAHLAN_PACKAGE && profileTabVisible && secondaryTabCount >= 1) {
            return UiUnderstandingResult(
                "home",
                if (profileTabClickable) .97 else .91,
                "تم التعرف على شريط التنقل من تبويب الملف الشخصي مع تبويب رئيسي آخر."
            )
        }
        if (snapshot.packageName == YAAHLAN_PACKAGE && secondaryTabCount >= 3) {
            return UiUnderstandingResult(
                "home", .88,
                "ظهرت ثلاثة مؤشرات مستقلة من تبويبات الصفحة الرئيسية؛ لم يظهر هدف الملف الشخصي القابل للنقر.",
                "none"
            )
        }

        if (has("المساعد", "مساعد") &&
            (has("المحادثة", "الدعم", "المساعدة", "إرسال") || has("$"))
        ) {
            return UiUnderstandingResult("assistant", .90, "مؤشرات صفحة المساعد ظاهرة.")
        }

        if (has("\u0645\u062D\u0641\u0638\u062A\u064A", "المحفظة") &&
            has("الرصيد", "شحن", "سجل المعاملات", "المعاملات", "المساعد")
        ) {
            return UiUnderstandingResult("wallet", .93, "مؤشرات صفحة المحفظة ظاهرة.")
        }

        if (has("الملف الشخصي", "تعديل الملف", "الإعدادات الشخصية")) {
            return UiUnderstandingResult("profile", .90, "مؤشرات الملف الشخصي ظاهرة.")
        }

        if (has("موافق", "إلغاء", "اغلاق", "إغلاق") && snapshot.elements.any { it.clickable }) {
            return UiUnderstandingResult("popup", .72, "نافذة منبثقة محتملة؛ لا يتم إغلاقها تلقائياً.")
        }

        return UiUnderstandingResult("unknown", 0.0, "لم تكفِ الأدلة المحلية لتحديد الشاشة.")
    }

    /**
     * Generic read-only classification for non-Yaahlan applications.
     * It describes interface roles but never proposes or performs an action.
     */
    private fun understandGenericApp(snapshot: AgentUiSnapshot): UiUnderstandingResult {
        val labels = buildList {
            addAll(snapshot.texts)
            snapshot.elements.forEach {
                if (it.text.isNotBlank()) add(it.text)
                if (it.description.isNotBlank()) add(it.description)
            }
        }.map { it.trim().lowercase() }.filter { it.isNotBlank() }

        fun hasAny(vararg terms: String): Boolean =
            labels.any { label -> terms.any { term -> label.contains(term.lowercase()) } }

        val permissionSignals = hasAny("السماح", "allow", "رفض", "deny", "while using")
        if (permissionSignals && hasAny("permission", "إذن", "السماح") &&
            hasAny("رفض", "deny", "not now", "عدم السماح")
        ) {
            return UiUnderstandingResult("generic_permission", .88, "واجهة طلب إذن محتملة؛ لا يُتخذ قرار منح الإذن تلقائياً.")
        }

        if (hasAny("كلمة المرور", "password", "رمز الدخول") &&
            hasAny("تسجيل الدخول", "sign in", "log in", "دخول")
        ) {
            return UiUnderstandingResult("generic_login", .90, "واجهة تسجيل دخول؛ لا تُقرأ القيم السرية ولا تُدخل تلقائياً.")
        }

        if (hasAny("الإعدادات", "settings") && hasAny("الحساب", "account", "الخصوصية", "privacy", "الإشعارات", "notifications")) {
            return UiUnderstandingResult("generic_settings", .84, "واجهة إعدادات عامة.")
        }

        if (hasAny("بحث", "search") && (hasAny("نتائج", "results") || snapshot.fields.isNotEmpty())) {
            return UiUnderstandingResult("generic_search", .82, "واجهة بحث عامة.")
        }

        if (hasAny("العب", "ابدأ اللعب", "play", "start game") &&
            hasAny("مستوى", "level", "نقاط", "score", "مرحلة", "stage")
        ) {
            return UiUnderstandingResult("generic_game", .86, "واجهة لعبة محتملة؛ لا توجد أي صلاحية للعب أو إجراء مشتريات.")
        }

        if (hasAny("موافق", "ok", "إلغاء", "cancel", "إغلاق", "close") &&
            snapshot.elements.any { it.clickable }
        ) {
            return UiUnderstandingResult("generic_dialog", .72, "نافذة حوار عامة؛ لا يتم اختيار أي زر تلقائياً.")
        }

        return UiUnderstandingResult("generic_unknown", 0.0, "تمت قراءة واجهة تطبيق آخر، لكن الأدلة لا تكفي لتصنيفها.")
    }

    /**
     * Single entry point for UI understanding. Rule evidence, learned labels and video-derived
     * evidence are fused here; storage remains a persistence adapter, not a second reasoner.
     * Learned labels never authorize actions or override a high-confidence live classification.
     */
    fun analyze(
        context: android.content.Context,
        snapshot: AgentUiSnapshot,
        observedLabels: List<String> = snapshot.texts
    ): UiUnderstandingResult {
        val live = local(snapshot)
        // Until memory keys are package-scoped, only Yaahlan observations may consult
        // the existing learning store; this prevents cross-app label collisions.
        val isYaahlan = snapshot.packageName == YAAHLAN_PACKAGE
        val learned = if (isYaahlan) {
            LocalUiLearningStore.categoryForCurrentScreen(context, observedLabels)
        } else null
        val videoObserved = isYaahlan &&
            LocalUiLearningStore.matchesVideoObservedPattern(context, observedLabels)
        val memoryNote = learned?.let { "ذاكرة مؤكدة: $it" }
        val videoNote = if (videoObserved) "دليل إضافي من نمط فيديو تدريبي محفوظ." else null
        val notes = listOfNotNull(live.reason, memoryNote, videoNote)
        return live.copy(
            reason = notes.joinToString("؛ ").take(240),
            learnedCategory = learned,
            videoPatternObserved = videoObserved
        )
    }

    /** Single public entry point for all UI-learning ingestion and correction operations. */
    fun observe(
        context: android.content.Context,
        visibleLabels: List<String>,
        allowRapidUpdates: Boolean = false,
        fromVideo: Boolean = false
    ): Boolean = LocalUiLearningStore.observe(context, visibleLabels, allowRapidUpdates, fromVideo)

    fun teachCurrentScreen(context: android.content.Context, category: String): Boolean =
        LocalUiLearningStore.teachCurrentScreen(context, category)

    fun currentSummary(context: android.content.Context): String =
        LocalUiLearningStore.currentSummary(context)

    /** Retains a safe ordered training sequence as a non-executable skill candidate. */
    fun observeActionSequence(context: android.content.Context, labels: List<String>): Boolean =
        LocalUiLearningStore.observeActionSequence(context, labels)

    /** Records a verified navigation outcome through the local learning store. */
    fun recordNavigationOutcome(
        context: android.content.Context,
        stepLabel: String,
        succeeded: Boolean
    ) {
        LocalUiLearningStore.recordNavigationOutcome(context, stepLabel, succeeded)
    }

    /**
     * Produces a conservative navigation plan from an explicit goal and current evidence.
     * Planning is separate from execution: this method never clicks, edits fields, or submits
     * transactions. Unknown screens and unsupported goals return a blocked plan.
     */
    fun planNavigation(
        context: android.content.Context,
        goalLabel: String,
        snapshot: AgentUiSnapshot
    ): UiNavigationPlan {
        val goal = goalLabel.trim()
        val allowedGoals = setOf("أنا", "المحفظة", "المساعد")
        if (snapshot.packageName != YAAHLAN_PACKAGE || goal !in allowedGoals) {
            return UiNavigationPlan(goal, emptyList(), false, "الهدف أو التطبيق غير معتمد للتنقل.")
        }
        val current = local(snapshot).screen
        if (current == "assistant") {
            return UiNavigationPlan(
                goal, emptyList(), goal == "المساعد",
                if (goal == "المساعد") "الهدف ظاهر بالفعل." else "لا ينفذ المحرك تنقلاً عكسياً تلقائياً."
            )
        }
        val routeToGoal = when (current) {
            "home" -> listOf("أنا", "المحفظة", "المساعد")
            "profile" -> listOf("المحفظة", "المساعد")
            "wallet" -> listOf("المساعد")
            else -> return UiNavigationPlan(goal, emptyList(), false, "الشاشة الحالية غير مؤكدة؛ لا يمكن بناء مسار آمن.")
        }
        val goalPosition = routeToGoal.indexOf(goal)
        if (goalPosition < 0) {
            return UiNavigationPlan(goal, emptyList(), false, "لا يوجد مسار آمن من الشاشة الحالية إلى الهدف.")
        }
        val steps = routeToGoal.take(goalPosition + 1).map { label ->
            val action = when (label) {
                "أنا" -> "open_profile"
                "المحفظة" -> "open_wallet"
                else -> "open_assistant"
            }
            UiNavigationStep(label, action)
        }
        val repeatedFailure = steps.firstOrNull { step ->
            val (successes, failures) = LocalUiLearningStore.navigationOutcomeStats(context, step.targetLabel)
            failures >= 3 && failures >= successes
        }
        if (repeatedFailure != null) {
            return UiNavigationPlan(
                goal, emptyList(), false,
                "تكرر فشل خطوة «${repeatedFailure.targetLabel}» في الخبرات المحفوظة؛ يلزم رصد جديد قبل إعادة المحاولة."
            )
        }
        return UiNavigationPlan(goal, steps, true, "خطة تنقل مقترحة؛ يجب التحقق من كل انتقال قبل الخطوة التالية.")
    }
}

data class UiNavigationStep(val targetLabel: String, val action: String)

data class UiNavigationPlan(
    val goalLabel: String,
    val steps: List<UiNavigationStep>,
    val allowed: Boolean,
    val reason: String
)
