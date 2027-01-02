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
    private val MAIN_TAB_RESOURCE_IDS = listOf("tab_game", "tab_room", "tab_msg", "tab_feed", "tab_profile")
    private val MAIN_TAB_GOALS = linkedMapOf(
        "tab_game" to arrayOf("الألعاب", "Game", "Games", "Oyun"),
        "tab_room" to arrayOf("الغرف", "الغرفة", "Room", "Rooms", "Oda", "Odam"),
        "tab_msg" to arrayOf("الرسائل", "رسائل", "Msg", "Messages", "Message", "Chat", "Mesajlar"),
        "tab_feed" to arrayOf("المنشورات", "الخلاصة", "Feed", "Anlar", "Moment", "Moments"),
        "tab_profile" to arrayOf("أنا", "انا", "ملفي", "صفحتي", "Profile", "My Profile", "Me", "Profil")
    )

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

        // MainActivity in the installed APK defines five bottom tabs:
        // tab_game, tab_room, tab_msg, tab_feed and tab_profile (indices 0..4).
        // Labels are localized, so match only exact observed label variants.
        val profileTabLabels = arrayOf("أنا", "انا", "ملفي", "صفحتي", "Profile", "My Profile", "Me", "Profil")
        val profileTabVisible = has(*profileTabLabels)
        val profileTabClickable = snapshot.elements.any { element ->
            element.clickable && element.enabled &&
                (element.resourceId.substringAfterLast('/').equals("tab_profile", ignoreCase = true) ||
                    listOf(element.text, element.description).any { candidate ->
                        profileTabLabels.any {
                            candidate.isNotBlank() && YaahlanUiBridge.matchesLabel(candidate, it)
                        }
                    })
        }
        val tabGroups = listOf(
            arrayOf("Game", "Games", "Oyun", "الألعاب", "الالعاب", "ألعاب", "العاب"),
            arrayOf("Room", "Rooms", "Oda", "Odam", "الغرف", "الغرفة"),
            arrayOf("Msg", "Messages", "Message", "Chat", "Mesajlar", "الرسائل", "رسائل", "الدردشات", "دردشات", "المحادثات"),
            arrayOf("Feed", "Anlar", "Moment", "Moments", "الخلاصة", "المنشورات"),
            profileTabLabels
        )
        val visibleTabCount = tabGroups.count { candidates -> has(*candidates) }
        // MainTab.setSelected() in the installed APK propagates selected state to its
        // label TextView, so AccessibilityNodeInfo.isSelected identifies the active tab.
        val selectedTabIndexByResource = selectedMainTabId(snapshot)
            ?.let { MAIN_TAB_RESOURCE_IDS.indexOf(it) }
            ?.takeIf { it >= 0 }
        val selectedTabIndex = selectedTabIndexByResource ?: tabGroups.indexOfFirst { candidates ->
            snapshot.elements.any { element ->
                element.selected && listOf(element.text, element.description).any { candidate ->
                    candidate.isNotBlank() && candidates.any {
                        YaahlanUiBridge.matchesLabel(candidate, it)
                    }
                }
            }
        }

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

        if (has("المساعد", "مساعد", "Assistant", "Asistan") &&
            (has("المحادثة", "الدعم", "المساعدة", "إرسال", "Support", "Destek", "Help", "Yardım") || has("$"))
        ) {
            return UiUnderstandingResult("assistant", .90, "مؤشرات صفحة المساعد ظاهرة.")
        }

        if (has("\u0645\u062D\u0641\u0638\u062A\u064A", "المحفظة", "My wallet", "Wallet", "Bakiye") &&
            has("الرصيد", "Balance", "Bakiye", "Elmaslar", "Diamonds", "Recharge", "Yükleme", "شحن", "سجل المعاملات", "المعاملات", "المساعد")
        ) {
            return UiUnderstandingResult("wallet", .93, "مؤشرات صفحة المحفظة ظاهرة.")
        }

        if (has("الملف الشخصي", "تعديل الملف", "الإعدادات الشخصية", "My Profile", "Edit Profile", "Profili düzenle", "Profilini görüntüle")) {
            return UiUnderstandingResult("profile", .90, "مؤشرات الملف الشخصي ظاهرة.")
        }

        if (has("Chat", "Messages", "Message", "Sohbet", "Mesaj", "رسالة", "المحادثة", "المحادثة الخاصة") &&
            has("Send", "Gönder", "Mesaj gönder", "إرسال") && snapshot.fields.isNotEmpty()
        ) {
            return UiUnderstandingResult("chat_conversation", .90, "واجهة محادثة مع حقل إدخال؛ لا تُرسل رسائل تلقائياً.")
        }

        if (has("Msg", "Messages", "Message", "Chat", "Mesajlar", "Sohbet", "الرسائل", "رسائل", "الدردشات", "المحادثات") &&
            has("Friends", "Arkadaşlar", "الأصدقاء", "Unread", "Okunmamış", "غير مقروءة", "All", "Tümü", "Chat History", "الكل")
        ) {
            return UiUnderstandingResult("chat_list", .89, "واجهة قائمة الرسائل أو المحادثات.")
        }

        val voiceSignals = listOf(
            arrayOf("Mic", "Mikrofon", "Mikrofonu aç", "Mikrofonda", "الميكروفون"),
            arrayOf("Seat", "Koltuk", "المقعد", "المقاعد"),
            arrayOf("Music", "Müzik", "الموسيقى"),
            arrayOf("Members", "Üyeler", "الأعضاء")
        ).count { signals -> has(*signals) }
        if (has("Room", "Rooms", "Oda", "Odam", "Voice Room", "Sesli oda", "الغرفة", "الغرف") && voiceSignals >= 2) {
            return UiUnderstandingResult("voice_room", .91, "واجهة غرفة صوتية مدعومة بمؤشرين مستقلين؛ لا يُفعّل الميكروفون ولا يتم الانضمام تلقائياً.")
        }

        if (snapshot.fields.isEmpty() &&
            has("Game", "Oyun", "الألعاب", "الالعاب") &&
            has("Room", "Oda", "الغرفة", "الغرف") &&
            has("Ready", "Hazır", "جاهز") && has("Invite", "Davet", "Oyun daveti", "دعوة")
        ) {
            return UiUnderstandingResult("game_room", .90, "واجهة غرفة لعبة مع مؤشرات الجاهزية والدعوة؛ لا يقبل العقل الدعوات ولا يبدأ اللعب تلقائياً.")
        }

        if (has("Games Center", "Game Center", "All Games", "All games", "Oyun Merkezi", "Tüm oyunlar", "مركز الألعاب", "كل الألعاب") ||
            (has("Game", "Oyun", "الألعاب", "الالعاب") &&
                has("Play", "Oyna", "Oyuna katıl", "العب", "اللعب") && has("All", "Tümü", "الكل"))
        ) {
            return UiUnderstandingResult("game_center", .88, "واجهة مركز الألعاب؛ لا يبدأ العقل لعبة أو ينفق رصيداً.")
        }

        if (has("Feed", "Anlar", "Moment", "Moments", "الخلاصة", "المنشورات") &&
            has("Topic", "Topics", "All topics", "Konular", "Tüm konular", "المواضيع", "موضوع", "Comments", "التعليقات")
        ) {
            return UiUnderstandingResult("feed", .86, "واجهة الخلاصة أو المنشورات.")
        }

        if (has("Gift", "Gifts", "Hediye", "Hediyeler", "الهدايا", "هدية") &&
            has("Diamonds", "Elmas", "Elmaslar", "Gift Price", "Hediye Fiyatı", "Send Gift", "Hediye Gönder", "الماسات", "إرسال هدية")
        ) {
            return UiUnderstandingResult("gift_panel", .90, "واجهة هدايا؛ لا تُرسل هدية ولا تنفق الماسات.")
        }

        if (has("Diamonds", "Elmas", "Elmaslar", "الماسات", "تفاصيل الماسات") &&
            has("Balance", "Bakiye", "Recharge", "Yükleme", "History", "Geçmiş", "Details", "Detaylar", "الرصيد", "شحن", "السجل", "التفاصيل")
        ) {
            return UiUnderstandingResult("diamond_activity", .89, "واجهة رصيد أو تفاصيل الماسات؛ لا تُنفذ عمليات مالية.")
        }

        if (has("Tasks", "Exclusive Tasks", "Görev", "Görevler", "المهام", "مهمة") &&
            has("Daily", "Günlük", "Reward", "Rewards", "Ödül", "Ödüller", "يومي", "مكافأة", "استلام")
        ) {
            return UiUnderstandingResult("task_center", .88, "واجهة المهام والمكافآت؛ لا يستلم العقل مكافآت نيابةً عن المستخدم.")
        }

        if (has("Settings", "Ayarlar", "الإعدادات") &&
            has("Account", "Hesap", "الحساب", "Privacy", "Gizlilik", "الخصوصية", "Notifications", "Bildirimler", "الإشعارات")
        ) {
            return UiUnderstandingResult("settings", .87, "واجهة إعدادات الحساب.")
        }

        if (has("موافق", "إلغاء", "اغلاق", "إغلاق") && snapshot.elements.any { it.clickable }) {
            return UiUnderstandingResult("popup", .72, "نافذة منبثقة محتملة؛ لا يتم إغلاقها تلقائياً.")
        }

        // The tab bar is present on sub-pages too. Use the selected state from the
        // actual MainTab view instead of treating tab visibility as proof of home.
        if (snapshot.fields.isEmpty() && selectedTabIndex >= 0 &&
            (selectedTabIndexByResource != null || visibleTabCount >= 4)
        ) {
            return when (selectedTabIndex) {
                0 -> UiUnderstandingResult(
                    "home",
                    if (profileTabClickable) .98 else .95,
                    "تبويب Game/Oyun محدد فعلياً في شريط Yaahlan Chat الرئيسي."
                )
                1 -> UiUnderstandingResult("room_hub", .88, "تبويب Room محدد فعلياً.")
                2 -> UiUnderstandingResult("chat_list", .88, "تبويب Msg محدد فعلياً.")
                3 -> UiUnderstandingResult("feed", .88, "تبويب Feed محدد فعلياً.")
                4 -> UiUnderstandingResult("profile", .88, "تبويب Profile محدد فعلياً.")
                else -> UiUnderstandingResult("main_shell", .80, "شريط التطبيق ظاهر دون تبويب نشط معروف.")
            }
        }
        if (snapshot.fields.isEmpty() && visibleTabCount >= 4) {
            return UiUnderstandingResult(
                "main_shell", .82,
                "شريط التبويبات الخمسة ظاهر، لكن لم تُقرأ حالة التبويب المحدد؛ لن يُفترض أن الصفحة الرئيسية نشطة."
            )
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

    /** Resolves only the five observed main-tab labels to their exact resource IDs. */
    fun mainTabIdForGoal(goalLabel: String): String? {
        val goal = goalLabel.trim()
        return MAIN_TAB_GOALS.entries.firstOrNull { (_, aliases) ->
            aliases.any { YaahlanUiBridge.matchesLabel(goal, it) }
        }?.key
    }

    /** Returns the verified active MainActivity tab ID, or null when evidence is absent. */
    fun selectedMainTabId(snapshot: AgentUiSnapshot): String? {
        if (snapshot.packageName != YAAHLAN_PACKAGE) return null
        return MAIN_TAB_RESOURCE_IDS.firstOrNull { tabId ->
            snapshot.elements.any { element ->
                element.selected && element.resourceId.substringAfterLast('/').equals(tabId, ignoreCase = true)
            }
        }
    }

    /**
     * Plans one explicit, allowlisted main-tab transition. This never clicks.
     * Sensitive forms, dialogs, conversations, rooms, and unknown screens are blocked.
     */
    fun planMainTabNavigation(snapshot: AgentUiSnapshot, goalLabel: String): UiNavigationPlan {
        val goal = goalLabel.trim()
        if (snapshot.packageName != YAAHLAN_PACKAGE || snapshot.isTransferScreen || snapshot.fields.isNotEmpty()) {
            return UiNavigationPlan(goal, emptyList(), false, "التطبيق أو الشاشة الحالية غير معتمدين للتنقل.")
        }
        val targetTabId = mainTabIdForGoal(goal)
            ?: return UiNavigationPlan(goal, emptyList(), false, "التبويب المطلوب غير موجود في قائمة التنقل المعتمدة.")

        val hasVerifiedMainTabBar = MAIN_TAB_RESOURCE_IDS.all { tabId ->
            snapshot.elements.any {
                it.resourceId.substringAfterLast('/').equals(tabId, ignoreCase = true)
            }
        }
        if (!hasVerifiedMainTabBar) {
            return UiNavigationPlan(goal, emptyList(), false, "لم تظهر معرّفات التبويبات الخمسة الفعلية؛ لا يمكن تأكيد أن هذه هي الواجهة الرئيسية.")
        }
        val currentScreen = local(snapshot).screen
        val safeScreens = setOf("home", "room_hub", "chat_list", "feed", "profile", "game_center")
        if (currentScreen !in safeScreens) {
            return UiNavigationPlan(goal, emptyList(), false, "الشاشة الحالية حساسة أو غير مؤكدة؛ تم إيقاف التنقل.")
        }
        if (selectedMainTabId(snapshot) == targetTabId) {
            return UiNavigationPlan(goal, emptyList(), true, "التبويب المطلوب محدد بالفعل.")
        }
        return UiNavigationPlan(
            goal,
            listOf(UiNavigationStep(goal, "select_main_tab:$targetTabId")),
            true,
            "خطوة تنقل واحدة إلى تبويب معتمد؛ يجب التحقق من حالة selected بعد النقر."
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

    /** Reads aggregate outcome counts for an allowlisted navigation step. */
    fun navigationOutcomeStats(
        context: android.content.Context,
        stepLabel: String
    ): Pair<Int, Int> = LocalUiLearningStore.navigationOutcomeStats(context, stepLabel)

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
