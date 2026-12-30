package net.ibnalarabstore.yaahlanagent

import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit
import java.util.TimeZone
import java.util.Locale
import java.text.SimpleDateFormat

data class PhoneExecutionReport(val state: String, val message: String)

object PhoneOrderExecutionCoordinator {
    private const val PACKAGE = "com.immomo.biz.yaahlan"
    private const val WAIT_AFTER_LAUNCH_MS = 6_000L
    private const val WAIT_BETWEEN_NAV_MS = 3_000L

    fun execute(
        token: String,
        order: PendingPhoneOrder,
        onProgress: (String) -> Unit = {}
    ): PhoneExecutionReport {
        if (!order.targetUserId.matches(Regex("^[A-Za-z0-9._-]{1,100}$")) ||
            order.diamonds !in 1_000L..10_000_000L) {
            return PhoneExecutionReport("blocked", "بيانات طلب ياهلا غير صالحة؛ لم يتم استلام الطلب.")
        }
        if (android.os.Build.VERSION.SDK_INT < 30 && !ScreenCaptureProvider.isReady) {
            return PhoneExecutionReport("waiting", "يلزم تفعيل إذن التقاط الشاشة أولاً؛ لم يتم استلام الطلب.")
        }
        var claimToken: String? = null
        var started = false
        try {
            onProgress("بدأ تجهيز طلب ياهلا والتحقق من شاشة التحويل.")
            val screen = openAndReachTransferScreen(onProgress)
                ?: return PhoneExecutionReport("waiting", "توقف التنقل عند آخر مرحلة مسجلة؛ لم يتم تأكيد شاشة التحويل ولم ألمس زر التحويل.")
            var balanceBefore = screen.merchantBalance
                ?: return PhoneExecutionReport("waiting", "تعذر قراءة رصيد حساب التاجر؛ بقي الطلب في الطابور.")
            onProgress("رصيد حساب التاجر: $balanceBefore ماسة — المطلوب ${order.diamonds} ماسة.")
            if (balanceBefore < order.diamonds) {
                try {
                    val alert = PhoneAgentApi.reportInsufficientMerchantBalance(
                        token, order.orderId, balanceBefore, order.diamonds
                    )
                    onProgress(
                        if (alert.optBoolean("notified", false))
                            "أُرسل تنبيه عاجل للإدارة بالرصيد الحالي والمقدار المطلوب؛ سيبقى الطلب منتظراً ويُعاد فحص الرصيد تلقائياً."
                        else
                            "التنبيه العاجل لهذا الطلب سبق إرساله؛ سيبقى الطلب منتظراً ويُعاد فحص الرصيد تلقائياً."
                    )
                } catch (_: Exception) {
                    onProgress("الرصيد غير كافٍ وتعذر تأكيد إرسال تنبيه الإدارة؛ سيبقى الطلب منتظراً دون بدء التحويل.")
                }
                return PhoneExecutionReport("waiting",
                    "رصيد التاجر غير كافٍ: المتاح $balanceBefore ماسة، والمطلوب ${order.diamonds}.")
            }
            if (screen.fields.any { it.isNotBlank() }) {
                return PhoneExecutionReport("waiting", "حقول التحويل ليست فارغة؛ أوقفت التنفيذ دون تغييرها.")
            }
            onProgress("الرصيد كافٍ؛ يتحقق الوكيل من بيانات الطلب قبل التحويل.")

            val claimed = PhoneAgentApi.claimOrder(token, order.orderId)
            if (claimed.optBoolean("alreadyTerminal", false)) {
                return PhoneExecutionReport("finished", "الطلب مسجل مسبقاً بحالة نهائية.")
            }
            claimToken = claimed.optString("claimToken").takeIf { it.isNotBlank() }
                ?: return PhoneExecutionReport("waiting", "لم يصل رمز استلام صالح؛ لم يتم تنفيذ التحويل.")
            onProgress("تم استلام الطلب؛ سأتحقق من هوية المستلم قبل إدخال كمية الماسات.")

            // Enter only the recipient ID first. Never populate the amount until Yaahlan
            // returns a fresh alias for this exact ID.
            if (!onMain { YaahlanUiBridge.setField(it, 0, order.targetUserId) }) {
                throw IllegalStateException("تعذر إدخال معرّف المستلم في ياهلا.")
            }
            Thread.sleep(700)
            val beforeAlias = inspect()
            if (!beforeAlias.isTransferScreen ||
                beforeAlias.fields.getOrNull(0)?.trim() != order.targetUserId ||
                beforeAlias.fields.getOrNull(1)?.isNotBlank() == true) {
                onMain { YaahlanUiBridge.clearFields(it) }
                return PhoneExecutionReport("waiting", "لم أتأكد من حقل معرّف المستلم أو أن حقل الكمية فارغ؛ لم أطلب الاسم المستعار ولم أبدأ التحويل.")
            }

            if (!onMain { YaahlanUiBridge.clickLabel(it, "الحصول على الاسم المستعار") }) {
                onMain { YaahlanUiBridge.clearFields(it) }
                return PhoneExecutionReport("waiting", "زر الحصول على الاسم المستعار غير متاح؛ أوقفت الطلب دون إدخال الكمية أو التحويل.")
            }
            onProgress("تم طلب الاسم المستعار؛ أنتظر رد ياهلا للتحقق من المستلم.")
            val aliasDeadline = SystemClock.elapsedRealtime() + 10_000L
            var aliasSnapshot = beforeAlias
            var verifiedAlias: String? = null
            var invalidRecipient = false
            while (SystemClock.elapsedRealtime() < aliasDeadline) {
                Thread.sleep(400)
                aliasSnapshot = inspect()
                if (aliasSnapshot.packageName != PACKAGE) break
                val aliasText = aliasSnapshot.texts.joinToString(" | ")
                if (isExactInvalidIdMessage(aliasText)) {
                    invalidRecipient = true
                    break
                }
                verifiedAlias = extractNewAlias(beforeAlias, aliasSnapshot, order)
                if (!verifiedAlias.isNullOrBlank() && aliasSnapshot.isTransferScreen) break
            }

            if (invalidRecipient) {
                onMain { YaahlanUiBridge.clearFields(it) }
                PhoneAgentApi.submitNotFoundRejection(token, order.orderId, claimToken, "user not found")
                return PhoneExecutionReport("rejected", "رفض ياهلا معرّف المستلم برسالة «المستخدم غير موجود»؛ لم يتم إدخال الكمية أو تنفيذ تحويل.")
            }
            if (verifiedAlias.isNullOrBlank() || !aliasSnapshot.isTransferScreen) {
                onMain { YaahlanUiBridge.clearFields(it) }
                return PhoneExecutionReport("waiting", "لم يظهر اسم مستعار جديد يمكن ربطه بمعرّف المستلم؛ أوقفت الطلب دون إدخال الكمية أو تنفيذ التحويل.")
            }

            onProgress("ظهر اسم مستعار جديد للمستلم وتم التحقق من رد ياهلا؛ جارٍ إدخال الكمية.")
            if (!onMain { YaahlanUiBridge.setField(it, 1, order.diamonds.toString()) }) {
                onMain { YaahlanUiBridge.clearFields(it) }
                return PhoneExecutionReport("waiting", "تم التحقق من المستلم لكن تعذر إدخال كمية الماسات؛ لم يبدأ التحويل.")
            }
            Thread.sleep(700)
            val filled = inspect()
            if (!filled.isTransferScreen ||
                filled.fields.getOrNull(0)?.trim() != order.targetUserId ||
                normalizeDigits(filled.fields.getOrNull(1).orEmpty()) != order.diamonds.toString()) {
                onMain { YaahlanUiBridge.clearFields(it) }
                return PhoneExecutionReport("waiting", "لم تتطابق حقول المستلم والكمية مع الطلب؛ أزلت المدخلات ولم أبدأ التحويل.")
            }

            // Re-read the merchant balance after both fields are filled and immediately
            // before the irreversible transfer. The initial balance may have changed while
            // Yaahlan was resolving the recipient alias.
            val finalPreflight = inspect()
            if (!finalPreflight.isTransferScreen ||
                finalPreflight.fields.getOrNull(0)?.trim() != order.targetUserId ||
                normalizeDigits(finalPreflight.fields.getOrNull(1).orEmpty()) != order.diamonds.toString()) {
                onMain { YaahlanUiBridge.clearFields(it) }
                return PhoneExecutionReport("waiting",
                    "تغيرت شاشة التحويل قبل البدء؛ أزلت المدخلات ولم أضغط زر التحويل.")
            }
            val finalMerchantBalance = finalPreflight.merchantBalance
            if (finalMerchantBalance == null || finalMerchantBalance < order.diamonds) {
                onMain { YaahlanUiBridge.clearFields(it) }
                if (finalMerchantBalance == null) {
                    return PhoneExecutionReport("waiting",
                        "تعذر تأكيد رصيد التاجر مباشرة قبل التحويل؛ أزلت المدخلات ولم أبدأ.")
                }
                try {
                    val alert = PhoneAgentApi.reportInsufficientMerchantBalance(
                        token, order.orderId, finalMerchantBalance, order.diamonds
                    )
                    onProgress(
                        if (alert.optBoolean("notified", false))
                            "انخفض الرصيد قبل التحويل؛ أُرسل تنبيه الإدارة وأُجّل هذا الطلب دون تعطيل بقية الطابور."
                        else
                            "انخفض الرصيد قبل التحويل؛ التنبيه سبق إرساله وأُجّل هذا الطلب دون تعطيل بقية الطابور."
                    )
                } catch (_: Exception) {
                    onProgress("انخفض الرصيد قبل التحويل وتعذر تأكيد التنبيه؛ لم يبدأ التحويل وسيبقى الطلب معلّقاً.")
                }
                return PhoneExecutionReport("waiting",
                    "الرصيد المتاح قبل التحويل $finalMerchantBalance، والمطلوب ${order.diamonds}؛ لم يبدأ التحويل.")
            }
            balanceBefore = finalMerchantBalance

            onProgress("تم التحقق من هوية المستلم والكمية؛ جارٍ بدء التحويل.")
            // From this point a network timeout may hide a committed /start;
            // treat every ambiguous response as non-retryable to prevent duplicate transfers.
            started = true
            val start = PhoneAgentApi.startOrder(token, order.orderId, claimToken)
            if (start.optBoolean("alreadyStarted", false)) {
                return markUncertain(token, order.orderId, claimToken,
                    "الخادم أفاد أن الطلب بدأ سابقاً؛ لم أكرر الضغط على زر التحويل.")
            }
            val transferStartedAt = System.currentTimeMillis()
            if (!onMain { YaahlanUiBridge.clickLabel(it, "تحويل") }) {
                return markUncertain(token, order.orderId, claimToken,
                    "بدأ تسجيل التنفيذ لكن زر التحويل لم يعد قابلاً للتحديد؛ يلزم فحص يدوي.")
            }

            onProgress("بدأ التحويل؛ جارٍ التحقق من نتيجة تطبيق ياهلا.")
            Thread.sleep(1_500)
            var resultScreen = inspect()
            val confirmation = listOf("تأكيد التحويل", "تأكيد", "Confirm")
                .firstOrNull { it in resultScreen.texts }
            if (confirmation != null) {
                if (!showsOrderData(resultScreen, order)) {
                    return markUncertain(token, order.orderId, claimToken,
                        "ظهرت نافذة تأكيد لا تعرض معرّف العميل والكمية معاً؛ لم أؤكدها.")
                }
                if (!onMain { YaahlanUiBridge.clickLabel(it, confirmation) }) {
                    return markUncertain(token, order.orderId, claimToken,
                        "تعذر تحديد زر التأكيد؛ لم أكرر أي إجراء.")
                }
            }

            Thread.sleep(5_000)
            resultScreen = inspect()
            val balanceAfter = resultScreen.merchantBalance
            val text = resultScreen.texts.joinToString(" | ")
            val balanceChangedExactly = balanceAfter != null &&
                balanceBefore - balanceAfter == order.diamonds
            val successText = Regex("تم الشحن بنجاح|تم التحويل|تم الإرسال|اكتمل التحويل|successful|success",
                RegexOption.IGNORE_CASE).containsMatchIn(text)
            val invalidId = isExactInvalidIdMessage(text)
            if (invalidId && balanceAfter == balanceBefore) {
                PhoneAgentApi.submitNotFoundRejection(token, order.orderId, claimToken, "user not found")
                return PhoneExecutionReport("rejected", "ظهر رفض صريح لمعرّف المستخدم ولم يتغير رصيد التاجر.")
            }

            onProgress(
                if (balanceChangedExactly || successText)
                    "ظهرت إشارة نجاح أولية؛ أتحقق الآن من سجل تفاصيل الماسات قبل اعتماد الطلب."
                else
                    "النتيجة الأولية غير حاسمة؛ أتحقق من سجل تفاصيل الماسات دون إعادة التحويل."
            )
            val historyTimestamp = verifyDiamondHistory(order, transferStartedAt, onProgress)
                ?: return markUncertain(token, order.orderId, claimToken,
                    "لم يطابق سجل «تفاصيل الماسات» معرّف المستلم والكمية وتاريخ/وقت العملية؛ لم أكرر التحويل.")
            onProgress("تطابق سجل تفاصيل الماسات مع المستلم والكمية ووقت العملية: $historyTimestamp.")
            val proof = captureProof(order, historyTimestamp)
                ?: return markUncertain(token, order.orderId, claimToken,
                    "تم العثور على سجل مطابق لكن تعذر التقاط صورة إثبات صالحة؛ أبقيت الطلب للمراجعة.")
            val result = submitCompletedWithRetry(token, order, claimToken, balanceAfter, proof)
            val remaining = balanceAfter?.toString() ?: "غير متاح"
            return PhoneExecutionReport("completed",
                if (result.optBoolean("balanceNotificationSent", true))
                    "تم تأكيد الشحن من سجل تفاصيل الماسات وإرسال الإثبات. وقت العملية: $historyTimestamp. رصيد التاجر المتبقي: $remaining."
                else "تم تأكيد الشحن من سجل تفاصيل الماسات وحفظ الإثبات؛ تعذر إرسال إشعار الرصيد حتى الآن.")
        } catch (error: Exception) {
            val detail = (error.message ?: "حدث خطأ غير متوقع أثناء التنفيذ.").take(240)
            if (!started && claimToken != null) {
                try {
                    val current = inspect()
                    if (current.isTransferScreen &&
                        (current.fields.getOrNull(0) == order.targetUserId ||
                         normalizeDigits(current.fields.getOrNull(1).orEmpty()) == order.diamonds.toString())) {
                        onMain { YaahlanUiBridge.clearFields(it) }
                    }
                } catch (_: Exception) { }
            }
            return if (started && claimToken != null) {
                markUncertain(token, order.orderId, claimToken, "توقف التنفيذ بعد بدئه: $detail")
            } else {
                PhoneExecutionReport("waiting",
                    if (claimToken != null) "استُلم الطلب دون بدء التحويل؛ سيُترك القفل المؤقت ينتهي تلقائياً. $detail"
                    else "تعذر تجهيز التنفيذ؛ لم يتم استلام الطلب. $detail")
            }
        }
    }

    private fun openAndReachTransferScreen(onProgress: (String) -> Unit): AgentUiSnapshot? {
        if (!YaahlanAccessibilityService.isRunning) { onProgress("خدمة إمكانية الوصول غير متصلة فعلياً."); return null }
        onProgress("تم استلام الطلب؛ أفحص تطبيق ياهلا وحالته الحالية.")
        var snapshot = inspect()
        onProgress("قرأت أول لقطة شاشة؛ التطبيق النشط: ${if (snapshot.packageName == PACKAGE) "ياهلا" else "تطبيق آخر"}؛ عناصر النص: ${snapshot.texts.size}.")
        if (snapshot.packageName != PACKAGE) {
            onProgress("ياهلا ليس في الواجهة؛ أفتح قائمة التطبيقات الأخيرة لاختيار جلسة ياهلا المفتوحة دون إعادة تشغيله.")
            val service = YaahlanAccessibilityService.activeInstance
                ?: run { onProgress("تعذر الوصول إلى خدمة إمكانية الوصول لفتح التطبيقات الأخيرة."); return null }
            val selected = onMain { service.switchToYaahlanFromRecents() }
            if (!selected) {
                onProgress("لم أجد بطاقة ياهلا في التطبيقات الأخيرة بعد البحث والتمرير؛ أفتح التطبيق المثبت باستخدام معرّف الحزمة.")
                val launched = onMain { service ->
                    val opened = service.launchYaahlanFromHome() || YaahlanUiBridge.launch(service)
                    SelfLearningMemory.recordHomeLaunch(service, opened)
                    opened
                }
                if (!launched) {
                    onProgress("تعذر فتح تطبيق ياهلا المثبت؛ لم يتم إدخال أي بيانات.")
                    return null
                }
                onProgress("تم فتح ياهلا من قائمة التطبيقات المثبتة؛ أنتظر تحميله.")
            } else {
                onProgress("تم اختيار جلسة ياهلا من التطبيقات الأخيرة؛ أنتظر استعادتها.")
            }
            Thread.sleep(WAIT_AFTER_LAUNCH_MS)
            snapshot = inspect()
            onProgress("بعد اختيار الجلسة، ${if (snapshot.packageName == PACKAGE) "أصبحت واجهة ياهلا نشطة" else "لم تصبح واجهة ياهلا نشطة"}؛ عناصر النص: ${snapshot.texts.size}.")
        }
        if (snapshot.packageName != PACKAGE) { onProgress("سبب التوقف: لم تصبح واجهة ياهلا نشطة بعد أمر الفتح."); return null }
        onProgress("تم تأكيد أن التطبيق الظاهر هو ياهلا.")
        snapshot = dismissKnownStartupAd(snapshot) ?: run { onProgress("سبب التوقف: تعذر تجاوز شاشة البداية بأمان."); return null }
        onProgress("اكتمل فحص شاشة البداية.")
        if (snapshot.isTransferScreen) { onProgress("تم التعرف على شاشة التحويل الحالية."); return snapshot }

        var roomBackPresses = 0
        repeat(4) { attempt ->
            val decision = AdaptiveUiRecovery.decide(snapshot)
            when (decision.action) {
                UiRecoveryAction.NONE -> return@repeat
                UiRecoveryAction.BLOCKED -> {
                    onProgress("تعذر استرداد الواجهة بأمان: ${decision.reason}")
                    return null
                }
                else -> {
                    if (decision.action == UiRecoveryAction.PRESS_BACK_FROM_ROOM && roomBackPresses >= 2) {
                        onProgress("استخدمت الرجوع مرتين وما زالت حالة الروم غير محسومة؛ أوقفت المحاولات بدلاً من الخروج المتكرر.")
                        return null
                    }
                    if (decision.action == UiRecoveryAction.PRESS_BACK_FROM_ROOM) roomBackPresses++
                    onProgress("استعادة الواجهة (محاولة ${attempt + 1}): ${decision.reason}")
                    val beforeTexts = snapshot.texts
                    val actionSucceeded = if (decision.action == UiRecoveryAction.PRESS_BACK_FROM_ROOM) {
                        onMain { service -> YaahlanUiBridge.back(service) }
                    } else {
                        onMain { service -> YaahlanUiBridge.clickLabel(service, decision.controlLabel) }
                    }
                    if (!actionSucceeded) {
                        onProgress("تعذر تنفيذ زر الرجوع أو عنصر التحكم الذي ظهر فعلياً؛ أوقفت المحاولة دون تخمين.")
                        return null
                    }
                    Thread.sleep(900L)
                    snapshot = inspect()
                    val afterRecovery = AdaptiveUiRecovery.decide(snapshot)
                    val recoverySucceeded = when (decision.action) {
                        UiRecoveryAction.PRESS_BACK_FROM_ROOM ->
                            snapshot.packageName == PACKAGE && snapshot.texts != beforeTexts
                        UiRecoveryAction.MINIMIZE_ROOM, UiRecoveryAction.CLOSE_ROOM_OVERLAY,
                        UiRecoveryAction.LEAVE_ROOM, UiRecoveryAction.CONFIRM_ROOM_EXIT ->
                            AdaptiveUiRecovery.screenKind(snapshot) != "room"
                        else -> afterRecovery.action != decision.action
                    }
                    onMain { service ->
                        SelfLearningMemory.recordRecovery(service, decision.action, recoverySucceeded)
                    }
                    if (snapshot.packageName != PACKAGE) {
                        onProgress("خرجت واجهة ياهلا من المقدمة أثناء الاستعادة؛ أوقفت التنقل.")
                        return null
                    }
                    if (snapshot.isTransferScreen) return snapshot
                }
            }
        }
        val remainingRecovery = AdaptiveUiRecovery.decide(snapshot)
        if (remainingRecovery.action != UiRecoveryAction.NONE) {
            onProgress("بقيت واجهة غير معالجة: ${remainingRecovery.reason}")
            return null
        }
        if (hasUnrelatedPopup(snapshot)) { onProgress("ظهرت نافذة غير متوقعة؛ أوقفت التنقل بأمان."); return null }

        var initialUnderstanding = HybridUiUnderstanding.local(snapshot)
        if (initialUnderstanding.screen == "unknown" && snapshot.elements.any { element ->
                element.clickable && element.enabled &&
                    (YaahlanUiBridge.matchesLabel(element.text, "أنا") ||
                        YaahlanUiBridge.matchesLabel(element.description, "أنا"))
            }
        ) {
            onProgress("الشاشة غير مصنفة، لكن تبويب «أنا» ظاهر وقابل للنقر؛ سأستخدمه للعودة إلى واجهة العمل.")
            if (onMain { YaahlanUiBridge.clickLabel(it, "أنا") }) {
                Thread.sleep(WAIT_BETWEEN_NAV_MS)
                snapshot = inspect()
                if (snapshot.packageName != PACKAGE) return null
                initialUnderstanding = HybridUiUnderstanding.local(snapshot)
            }
        }
        val initialScreen = initialUnderstanding.screen
        onProgress("فهم الشاشة الأولية: $initialScreen؛ الثقة ${(initialUnderstanding.confidence * 100).toInt()}%؛ عناصر النص ${snapshot.texts.size}.")
        val alreadyReached = when (initialScreen) {
            "profile" -> setOf("أنا")
            "wallet" -> setOf("أنا", "محفظتي")
            "assistant" -> setOf("أنا", "محفظتي", "المساعد")
            else -> emptySet()
        }
        if (alreadyReached.isNotEmpty()) onProgress("تعرّف الوكيل على الشاشة الحالية ($initialScreen) وسيتجاوز التبويبات التي وصل إليها.")
        val remainingNavigationLabels = listOf("أنا", "محفظتي", "المساعد")
            .filterNot { it in alreadyReached }.toMutableList()
        while (remainingNavigationLabels.isNotEmpty()) {
            val trainingService = YaahlanAccessibilityService.activeInstance
            val learnedScreenMarkers = YaahlanAccessibilityService.latestSafeUiMarkers.distinct().sorted()
            val learnedLayoutKey = YaahlanAccessibilityService.latestLayoutFingerprint
            val learnedTarget = trainingService?.let {
                VideoLearningArchive.findLearnedNavigationTarget(
                    it, learnedScreenMarkers, setOf("أنا", "المحفظة", "المساعد")
                )
            }
            val learnedLabel = when (learnedTarget?.label) {
                "المحفظة" -> "محفظتي"
                else -> learnedTarget?.label
            }
            val label = learnedLabel?.takeIf { it in remainingNavigationLabels }
                ?: remainingNavigationLabels.first()
            val usableLearnedTarget = learnedTarget?.takeIf { candidate ->
                learnedLabel == label && snapshot.elements.any { element ->
                    element.className == candidate.elementClassName && element.enabled &&
                        (YaahlanUiBridge.matchesLabel(element.text, candidate.expectedText) ||
                            (candidate.expectedDescription.isNotBlank() &&
                                YaahlanUiBridge.matchesLabel(element.description, candidate.expectedDescription)))
                }
            }
            if (learnedTarget != null && learnedLabel == label && usableLearnedTarget == null) {
                trainingService?.let { LocalSkillMemory.recordAttempt(it, learnedTarget, false) }
                onProgress("عنصر المهارة المتعلمة أو نوعه لا يطابق العنصر الحالي؛ سجلت إخفاق التحقق وانتقلت إلى قواعد التنقل الآمنة دون استخدام الإحداثيات القديمة.")
            }
            if (usableLearnedTarget != null) {
                val currentMarkers = YaahlanAccessibilityService.latestSafeUiMarkers.distinct().sorted()
                val markerAge = SystemClock.elapsedRealtime() - YaahlanAccessibilityService.latestSnapshotAt
                if (markerAge !in 0..1_500L ||
                    LearnedNavigationPolicy.signature(currentMarkers) != LearnedNavigationPolicy.signature(learnedScreenMarkers) ||
                    YaahlanAccessibilityService.latestLayoutFingerprint != learnedLayoutKey
                ) {
                    trainingService?.let { LocalSkillMemory.recordAttempt(it, usableLearnedTarget, false) }
                    onProgress("تغيرت الواجهة قبل تنفيذ المهارة المتعلّمة أو أصبحت قراءتها قديمة؛ ألغيت المهارة دون أي نقرة.")
                    return null
                }
            }
            remainingNavigationLabels.remove(label)
            onProgress(
                if (usableLearnedTarget != null)
                    "اختار التعلّم المحلي التبويب «$label» اعتماداً على ${usableLearnedTarget.supportingRecordings} تسجيلات مستقلة."
                else "بدأت مرحلة التبويب «$label» وفق مسار التنقل الآمن المعروف؛ لا يوجد تعلّم كافٍ لهذه الشاشة بعد."
            )
            var visible = snapshot.texts.any { YaahlanUiBridge.matchesLabel(it, label) }
            if (visible) onProgress("وجدت نص التبويب «$label» في شجرة إمكانية الوصول.")
            var clickedByVision = false
            val learnedBounds = usableLearnedTarget?.bounds?.let {
                android.graphics.RectF(it.left.toFloat(), it.top.toFloat(), it.right.toFloat(), it.bottom.toFloat())
            }
            if (!visible && learnedBounds != null) {
                val currentMarkers = YaahlanAccessibilityService.latestSafeUiMarkers.distinct().sorted()
                val markerAge = SystemClock.elapsedRealtime() - YaahlanAccessibilityService.latestSnapshotAt
                if (currentMarkers != learnedScreenMarkers || markerAge !in 0..1_500L ||
                    YaahlanAccessibilityService.latestLayoutFingerprint != learnedLayoutKey
                ) {
                    trainingService?.let { LocalSkillMemory.recordAttempt(it, usableLearnedTarget, false) }
                    onProgress("تغيّرت الشاشة أو أصبحت قراءة العلامات قديمة؛ ألغيت الإحداثيات المتعلّمة وأوقفت هذه الخطوة.")
                    return null
                }
                val learnedClick = onMain { YaahlanUiBridge.clickNormalizedBounds(it, learnedBounds) }
                if (!learnedClick) {
                    trainingService?.let { LocalSkillMemory.recordAttempt(it, usableLearnedTarget, false) }
                    onProgress("فشل استخدام موضع «$label» الذي تعلّمه الوكيل؛ أوقفت التنقل دون تجربة إحداثيات بديلة.")
                    return null
                }
                clickedByVision = true
                onProgress("استخدمت موضع «$label» المتفق عليه في تسجيلين تدريبيين مستقلين.")
            }
            if (!visible && !clickedByVision) {
                val deadline = SystemClock.elapsedRealtime() + 6000L
                while (!visible && SystemClock.elapsedRealtime() < deadline) {
                    Thread.sleep(300)
                    snapshot = inspect()
                    if (snapshot.packageName != PACKAGE) { onProgress("سبب التوقف أثناء البحث عن «$label»: انتقلت الواجهة إلى تطبيق آخر."); return null }
                    visible = snapshot.texts.any { YaahlanUiBridge.matchesLabel(it, label) }
                    val expectedAction = when (label) {
                        "أنا" -> "open_profile"
                        "محفظتي" -> "open_wallet"
                        else -> "open_assistant"
                    }
                    val service = YaahlanAccessibilityService.activeInstance
                    val localReady = service != null &&
                        YaahlanAccessibilityService.latestSuggestedAction == expectedAction &&
                        (YaahlanAccessibilityService.latestSuggestedTargetLabel.isBlank() ||
                            YaahlanUiBridge.matchesLabel(YaahlanAccessibilityService.latestSuggestedTargetLabel, label)) &&
                        YaahlanAccessibilityService.latestUnderstandingConfidence >= 0.92 &&
                        SystemClock.elapsedRealtime() - YaahlanAccessibilityService.latestSnapshotAt < 5000L &&
                        YaahlanAccessibilityService.latestTargetBounds != null
                    if (!visible && localReady) {
                        val bounds = YaahlanAccessibilityService.latestTargetBounds ?: run { onProgress("سبب التوقف عند «$label»: لم تصل إحداثيات صالحة للعنصر."); return null }
                        val clicked = onMain { YaahlanUiBridge.clickNormalizedBounds(it, bounds) }
                        if (!clicked) { onProgress("سبب التوقف عند «$label»: فشل الضغط على الموضع الذي حدده الفهم البصري."); return null }
                        onProgress("تم الضغط بصرياً على موضع «$label».")
                        clickedByVision = true
                        break
                    }
                }
            }
            var clicked = clickedByVision || (visible && onMain { YaahlanUiBridge.clickLabel(it, label) })
            if (!clicked) {
                val expectedAction = when (label) {
                    "أنا" -> "open_profile"
                    "محفظتي" -> "open_wallet"
                    else -> "open_assistant"
                }
                val deadline = SystemClock.elapsedRealtime() + 5000L
                while (!clicked && SystemClock.elapsedRealtime() < deadline) {
                    val localReady = YaahlanAccessibilityService.activeInstance != null &&
                        YaahlanAccessibilityService.latestSuggestedAction == expectedAction &&
                        (YaahlanAccessibilityService.latestSuggestedTargetLabel.isBlank() ||
                            YaahlanUiBridge.matchesLabel(YaahlanAccessibilityService.latestSuggestedTargetLabel, label)) &&
                        YaahlanAccessibilityService.latestUnderstandingConfidence >= 0.92 &&
                        YaahlanAccessibilityService.latestTargetBounds != null
                    if (localReady) {
                        val bounds = YaahlanAccessibilityService.latestTargetBounds ?: return null
                        clicked = onMain { YaahlanUiBridge.clickNormalizedBounds(it, bounds) }
                    } else Thread.sleep(250)
                }
            }
            if (!clicked) { onProgress("سبب التوقف عند «$label»: لم يظهر التبويب محلياً ولم يصل اقتراح بصري موثوق."); return null }
            if (!clickedByVision) onProgress("تم الضغط عبر إمكانية الوصول على «$label».")
            onProgress("تم الضغط على «$label»؛ أنتظر تحديث الواجهة.")
            if (usableLearnedTarget == null) {
                Thread.sleep(WAIT_BETWEEN_NAV_MS)
                snapshot = inspect()
            } else {
                val resultDeadline = SystemClock.elapsedRealtime() + usableLearnedTarget.timeoutMs
                var resultVerified = false
                while (SystemClock.elapsedRealtime() < resultDeadline) {
                    Thread.sleep(250)
                    snapshot = inspect()
                    if (snapshot.packageName != PACKAGE) break
                    val resultMarkers = YaahlanAccessibilityService.latestSafeUiMarkers.distinct().sorted()
                    val resultAge = SystemClock.elapsedRealtime() - YaahlanAccessibilityService.latestSnapshotAt
                    if (resultAge in 0..1_500L &&
                        LearnedNavigationPolicy.signature(resultMarkers) == usableLearnedTarget.expectedResultScreenKey &&
                        YaahlanAccessibilityService.latestLayoutFingerprint == usableLearnedTarget.expectedResultLayoutKey
                    ) {
                        resultVerified = true
                        break
                    }
                }
                if (!resultVerified) {
                    trainingService?.let { LocalSkillMemory.recordAttempt(it, usableLearnedTarget, false) }
                    onProgress("لم تظهر نتيجة الشاشة والتخطيط المتوقعة ضمن المهلة المحددة؛ ألغيت المهارة دون تكرار النقر.")
                    return null
                }
                trainingService?.let { LocalSkillMemory.recordAttempt(it, usableLearnedTarget, true) }
                onProgress("تم التحقق من تطابق الشاشة الناتجة والتخطيط مع شرط نجاح المهارة.")
            }
            onProgress("بعد الضغط على «$label»، قرأت الشاشة مجدداً؛ عناصر النص ${snapshot.texts.size}.")
            if (snapshot.packageName != PACKAGE) { onProgress("سبب التوقف بعد الضغط على «$label»: انتقلت الواجهة إلى تطبيق آخر."); return null }
            snapshot = dismissKnownStartupAd(snapshot) ?: run { onProgress("سبب التوقف بعد «$label»: تعذر التحقق من الشاشة بعد معالجة شاشة البداية."); return null }
            if (snapshot.isTransferScreen) { onProgress("تم تأكيد شاشة التحويل بعد «$label»."); return snapshot }
            val afterUnderstanding = HybridUiUnderstanding.local(snapshot)
            onProgress("تصنيف الشاشة بعد «$label»: ${afterUnderstanding.screen}؛ الثقة ${(afterUnderstanding.confidence * 100).toInt()}%.")
            when (afterUnderstanding.screen) {
                "profile" -> remainingNavigationLabels.remove("أنا")
                "wallet" -> { remainingNavigationLabels.remove("أنا"); remainingNavigationLabels.remove("محفظتي") }
                "assistant" -> remainingNavigationLabels.clear()
            }
            if (hasUnrelatedPopup(snapshot)) { onProgress("سبب التوقف بعد «$label»: ظهرت نافذة غير متوقعة؛ أوقفت التنقل."); return null }
        }
        if (!snapshot.isTransferScreen) onProgress("سبب التوقف النهائي: انتهى مسار التنقل لكن نموذج التحويل غير مؤكد؛ لم ألمس زر التحويل.")
        return snapshot.takeIf { it.isTransferScreen }
    }

    private fun dismissKnownStartupAd(snapshot: AgentUiSnapshot): AgentUiSnapshot? {
        if ("إعلان" !in snapshot.texts || "تخطي" !in snapshot.texts) return snapshot
        if (!onMain { YaahlanUiBridge.clickLabel(it, "تخطي") }) return null
        Thread.sleep(WAIT_BETWEEN_NAV_MS)
        val after = inspect()
        return after.takeIf { it.packageName == PACKAGE && "إعلان" !in it.texts }
    }

    private fun hasUnrelatedPopup(snapshot: AgentUiSnapshot): Boolean {
        val joined = snapshot.texts.joinToString(" ")
        return listOf("مهمة يومية", "مكافأة يومية", "شراء", "كلمة المرور", "رمز التحقق")
            .any { joined.contains(it) }
    }

    private fun inspect(): AgentUiSnapshot = onMain { YaahlanUiBridge.inspect(it) }

    private fun <T> onMain(block: (YaahlanAccessibilityService) -> T): T {
        val future = CompletableFuture<T>()
        val accepted = Handler(Looper.getMainLooper()).post {
            try {
                val service = YaahlanAccessibilityService.activeInstance
                    ?: throw IllegalStateException("خدمة إمكانية الوصول غير متصلة.")
                future.complete(block(service))
            } catch (error: Throwable) {
                future.completeExceptionally(error)
            }
        }
        if (!accepted) throw IllegalStateException("تعذر جدولة إجراء الهاتف.")
        return future.get(12, TimeUnit.SECONDS)
    }

    private fun extractNewAlias(
        before: AgentUiSnapshot,
        after: AgentUiSnapshot,
        order: PendingPhoneOrder
    ): String? {
        if (after.packageName != PACKAGE) return null
        val previous = before.texts.map(::normalizeProofText).toSet()
        val excluded = setOf(
            "انا", "محفظتي", "المساعد", "معرفالتحويل", "ادخل معرفالتحويل",
            "عددالماسات", "تحويل", "الحصولعلىالاسمالمستعار", "رصيدحسابالتاجر",
            "الاسمالمستعار", "اسمالمستخدم", "تأكيد", "تأكيدالتحويل",
            "جارالحصولعلىالاسمالمستعار", "المستخدمغيرموجود", "usernotfound",
            normalizeProofText(order.targetUserId),
            normalizeProofText(order.diamonds.toString())
        )
        val labelPattern = Regex(
            "^(?:الاسم المستعار|اسم المستخدم|nickname|username|alias)[ ]*[:：-][ ]*(.+)$",
            RegexOption.IGNORE_CASE
        )
        for (raw in after.texts) {
            val text = raw.trim()
            val labeled = labelPattern.matchEntire(text)?.groupValues?.getOrNull(1)?.trim()
            val candidate = labeled?.takeIf { it.isNotBlank() } ?: text
            val normalized = normalizeProofText(candidate)
            if (normalized.isBlank() || normalized in previous || normalized in excluded) continue
            if (candidate.length !in 2..64 || candidate.none { it.isLetter() }) continue
            val compact = normalizeProofText(candidate)
            if (listOf("معرف", "الماسات", "تحويل", "رصيد", "مستخدم", "اسمالمستعار",
                    "غيرموجود", "تعذر", "خطأ", "error", "loading")
                    .any { compact.contains(it) }) continue
            return candidate
        }
        return null
    }

    private fun showsOrderData(snapshot: AgentUiSnapshot, order: PendingPhoneOrder): Boolean {
        val values = snapshot.texts.map(::normalizeProofText)
        return normalizeProofText(order.targetUserId) in values &&
            normalizeProofText(order.diamonds.toString()) in values
    }

    private fun normalizeDigits(value: String): String =
        ArabicUiText.normalizeDigits(value).replace(",", "").replace("٬", "").replace(" ", "")

    private fun normalizeProofText(value: String): String =
        normalizeDigits(value).lowercase().filter { it.isLetterOrDigit() }

    private fun isExactInvalidIdMessage(value: String): Boolean {
        val compact = value.lowercase()
            .replace(Regex("[\\s،,:;.!؟?_-]+"), "")
            .replace("أ", "ا").replace("إ", "ا").replace("آ", "ا")
        return compact.contains("usernotfound") ||
            compact.contains("المستخدمغيرموجود") ||
            (compact.contains("تعذرالشحن") && compact.contains("تحققمن") &&
                compact.contains("الايديالصحيح"))
    }

    private val historyDateTimePattern = Regex(
        """(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{4})[ T,]+\d{1,2}:\d{2}:\d{2}"""
    )

    /**
     * Read-only reconciliation in Yaahlan's «تفاصيل الماسات» history.
     * It never touches the transfer button and only reports success when the exact
     * recipient, withdrawn amount, and a recent date/time (with seconds) all match.
     */
    private fun verifyDiamondHistory(
        order: PendingPhoneOrder,
        transferStartedAt: Long,
        onProgress: (String) -> Unit
    ): String? {
        var screen = inspect()
        if (screen.packageName != PACKAGE) return null

        if (!isDiamondDetailsScreen(screen)) {
            onProgress("أفتح «أنا» للوصول إلى سجل تفاصيل الماسات.")
            if (!onMain { YaahlanUiBridge.clickLabel(it, "أنا") }) return null
            Thread.sleep(WAIT_BETWEEN_NAV_MS)
            screen = inspect()
            if (screen.packageName != PACKAGE) return null

            onProgress("أفتح «محفظتي».")
            if (!onMain { YaahlanUiBridge.clickLabel(it, "محفظتي") }) return null
            Thread.sleep(WAIT_BETWEEN_NAV_MS)
            screen = inspect()
            if (screen.packageName != PACKAGE) return null

            onProgress("أفتح «تفاصيل الماسات» للقراءة فقط.")
            if (!onMain { YaahlanUiBridge.clickLabel(it, "تفاصيل الماسات") }) return null
            Thread.sleep(WAIT_BETWEEN_NAV_MS)
            screen = inspect()
        }

        if (!isDiamondDetailsScreen(screen) || screen.fields.size != 1) return null
        if (!onMain { YaahlanUiBridge.setField(it, 0, order.targetUserId) }) return null
        Thread.sleep(700)
        screen = inspect()
        if (screen.packageName != PACKAGE ||
            screen.fields.getOrNull(0)?.trim() != order.targetUserId) return null

        var verified = extractVerifiedHistoryTimestamp(screen, order, transferStartedAt)
        if (verified != null) return verified

        // Search controls are read-only. Never click a generic confirmation/action button here.
        val searchLabels = listOf("بحث", "استعلام", "Search", "查询", "搜索", "عرض")
        for (label in searchLabels) {
            val visible = screen.texts.any { YaahlanUiBridge.matchesLabel(it, label) } ||
                screen.elements.any {
                    YaahlanUiBridge.matchesLabel(it.text, label) ||
                        YaahlanUiBridge.matchesLabel(it.description, label)
                }
            if (visible && onMain { YaahlanUiBridge.clickLabel(it, label) }) {
                onProgress("تم البحث عن معرّف المستلم داخل سجل الماسات.")
                break
            }
        }

        val deadline = SystemClock.elapsedRealtime() + 15_000L
        while (SystemClock.elapsedRealtime() < deadline) {
            Thread.sleep(500)
            screen = inspect()
            if (screen.packageName != PACKAGE) return null
            verified = extractVerifiedHistoryTimestamp(screen, order, transferStartedAt)
            if (verified != null) return verified
        }
        return null
    }

    private fun isDiamondDetailsScreen(snapshot: AgentUiSnapshot): Boolean {
        if (snapshot.packageName != PACKAGE) return false
        val allText = snapshot.texts + snapshot.elements.flatMap { listOf(it.text, it.description) }
        val hasTitle = allText.any {
            normalizeProofText(it).contains(normalizeProofText("تفاصيل الماسات"))
        }
        val hasUserIdHint = allText.any {
            YaahlanUiBridge.matchesLabel(it, "يرجى إدخال معرف المستخدم")
        }
        return hasTitle && hasUserIdHint && snapshot.fields.isNotEmpty()
    }

    private fun extractVerifiedHistoryTimestamp(
        snapshot: AgentUiSnapshot,
        order: PendingPhoneOrder,
        transferStartedAt: Long
    ): String? {
        if (snapshot.packageName != PACKAGE) return null
        // Recipient, exact debit amount and recent timestamp must belong to one
        // compact accessibility row. Adjacent/sibling rows are never combined.
        return HistoryEvidenceMatcher.findRecentTimestamp(
            snapshot.historyGroups,
            order.targetUserId,
            order.diamonds,
            transferStartedAt
        )
    }

    private fun historyAmountMatches(
        rowTexts: List<String>,
        order: PendingPhoneOrder
    ): Boolean {
        val id = normalizeDateDigits(order.targetUserId)
        val amountLabels = listOf(
            "الماس", "الماسات", "ماسة", "المسحوب", "سحب",
            "withdraw", "diamond", "quantity", "amount"
        ).map(::normalizeProofText)
        val amountPattern = Regex("[−-]?[0-9٠-٩][0-9٠-٩,٬.٫]*")
        val timeOnlyPattern = Regex("""\d{1,2}:\d{2}:\d{2}""")
        val dateOnlyPattern = Regex("""\d{4}[-/.]\d{1,2}[-/.]\d{1,2}""")

        for (index in rowTexts.indices) {
            val raw = rowTexts[index]
            val normalized = normalizeProofText(raw)
            val hasAmountLabel = amountLabels.any { normalized.contains(it) }
            val nearbyStart = (index - 2).coerceAtLeast(0)
            val nearbyEnd = (index + 3).coerceAtMost(rowTexts.size)
            val nearby = rowTexts.subList(nearbyStart, nearbyEnd)
            val hasAmountLabelNear = nearby.any { nearbyText ->
                val nearbyNormalized = normalizeProofText(nearbyText)
                amountLabels.any { nearbyNormalized.contains(it) }
            }
            val hasIdNear = nearby.any { containsExactHistoryId(it, order.targetUserId) }
            val hasId = containsExactHistoryId(raw, order.targetUserId)
            val withoutFullTimestamp = historyDateTimePattern.replace(normalizeDateDigits(raw), " ")
            val withoutId = withoutFullTimestamp.replace(
                Regex("(?<![A-Za-z0-9._-])" + Regex.escape(id) + "(?![A-Za-z0-9._-])"),
                " "
            )
            val isDateOrTimeOnly = dateOnlyPattern.containsMatchIn(withoutId) ||
                timeOnlyPattern.containsMatchIn(withoutId)
            if (!isDateOrTimeOnly) {
                for (match in amountPattern.findAll(withoutId)) {
                    val amount = parseHistoryAmount(match.value) ?: continue
                    val explicitDebit = match.value.startsWith("-") || match.value.startsWith("−")
                    if (amount == order.diamonds &&
                        (hasAmountLabelNear || hasIdNear || hasAmountLabel || hasId || explicitDebit)) {
                        return true
                    }
                }
            }

            if (hasAmountLabel) {
                for (next in rowTexts.drop(index + 1).take(3)) {
                    val normalizedNext = normalizeDateDigits(next)
                    if (historyDateTimePattern.containsMatchIn(normalizedNext) ||
                        dateOnlyPattern.containsMatchIn(normalizedNext) ||
                        timeOnlyPattern.containsMatchIn(normalizedNext)) continue
                    val nextWithoutId = normalizedNext.replace(
                        Regex("(?<![A-Za-z0-9._-])" + Regex.escape(id) + "(?![A-Za-z0-9._-])"),
                        " "
                    )
                    val amount = amountPattern.find(nextWithoutId)?.value
                        ?.let(::parseHistoryAmount)
                    if (amount == order.diamonds) return true
                }
            }
        }
        return false
    }

    private fun containsExactHistoryId(text: String, targetUserId: String): Boolean {
        val normalizedText = normalizeDateDigits(text).lowercase(Locale.ROOT)
        val normalizedId = normalizeDateDigits(targetUserId).lowercase(Locale.ROOT)
        if (normalizedId.isBlank()) return false
        val pattern = Regex(
            "(?<![A-Za-z0-9._-])" + Regex.escape(normalizedId) + "(?![A-Za-z0-9._-])",
            RegexOption.IGNORE_CASE
        )
        return pattern.containsMatchIn(normalizedText)
    }

    private fun parseHistoryAmount(raw: String): Long? {
        val value = normalizeDateDigits(raw.trim().removePrefix("-").removePrefix("−").removePrefix("+"))
        val groups = value.split(Regex("[.,٬٫]"))
        if (groups.size > 1 && groups.drop(1).any { it.length != 3 }) return null
        val digits = value.filter { it in '0'..'9' }
        return digits.toLongOrNull()
    }

    private fun normalizeDateDigits(value: String): String = value.map { c ->
        if (c in '٠'..'٩') ('0'.code + c.code - '٠'.code).toChar() else c
    }.joinToString("")

    private fun isRecentHistoryTimestamp(timestamp: String, referenceTime: Long): Boolean {
        val normalized = normalizeDateDigits(timestamp)
            .replace('T', ' ')
            .replace(',', ' ')
            .replace(Regex(" +"), " ")
            .trim()
        val patterns = listOf(
            "yyyy-MM-dd HH:mm:ss", "yyyy/MM/dd HH:mm:ss",
            "dd-MM-yyyy HH:mm:ss", "dd/MM/yyyy HH:mm:ss",
            "dd.MM.yyyy HH:mm:ss", "MM/dd/yyyy HH:mm:ss"
        )
        val zones = listOf(TimeZone.getDefault(), TimeZone.getTimeZone("UTC"))
        for (zone in zones) {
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

    private fun captureProof(order: PendingPhoneOrder, expectedTimestamp: String): ByteArray? {
        val service = YaahlanAccessibilityService.activeInstance ?: return null
        val result = java.util.concurrent.atomic.AtomicReference<ByteArray?>(null)
        val error = java.util.concurrent.atomic.AtomicReference<String?>(null)
        val latch = java.util.concurrent.CountDownLatch(1)
        onMain { service ->
            val callback: (ByteArray?, String?) -> Unit = { bytes, reason ->
                result.set(bytes)
                error.set(reason)
                latch.countDown()
            }
            if (android.os.Build.VERSION.SDK_INT >= 30) {
                service.captureSuccessfulTransferProof(order.targetUserId, order.diamonds, true, expectedTimestamp, callback)
            } else {
                service.captureSuccessfulTransferProofLegacy(order.targetUserId, order.diamonds, true, expectedTimestamp, callback)
            }
        }
        if (!latch.await(20, TimeUnit.SECONDS)) return null
        return result.get()
    }

    private fun markUncertain(
        token: String,
        orderId: String,
        claimToken: String,
        detail: String
    ): PhoneExecutionReport {
        var lastError: Exception? = null
        repeat(3) { attempt ->
            try {
                val result = PhoneAgentApi.submitUncertainResult(token, orderId, claimToken, detail)
                when (result.optString("status")) {
                    "completed" -> return PhoneExecutionReport("completed",
                        "أكد الخادم أن الطلب اكتمل مسبقاً؛ لم تُكرر عملية الشحن.")
                    "rejected" -> return PhoneExecutionReport("rejected",
                        "أكد الخادم أن الطلب رُفض مسبقاً؛ لم تُكرر عملية الشحن.")
                }
                return PhoneExecutionReport("uncertain",
                    "الطلب معلّق للمراجعة اليدوية، ولن يعاد شحنه تلقائياً.")
            } catch (error: Exception) {
                lastError = error
                if (attempt < 2) Thread.sleep(1_000L * (attempt + 1))
            }
        }
        return PhoneExecutionReport("uncertain",
            "النتيجة غير مؤكدة وتعذر تحديث الخادم؛ لا تعاود الشحن قبل مراجعة سجل ياهلا. " +
                (lastError?.message ?: "خطأ اتصال"))
    }

    private fun submitCompletedWithRetry(
        token: String,
        order: PendingPhoneOrder,
        claimToken: String,
        balanceAfter: Long?,
        proof: ByteArray
    ): org.json.JSONObject {
        var lastError: Exception? = null
        repeat(3) { attempt ->
            try {
                val result = PhoneAgentApi.submitCompletedResult(
                    token, order.orderId, claimToken, order.targetUserId,
                    order.diamonds, balanceAfter, proof
                )
                if (result.optBoolean("balanceNotificationSent", true)) return result
                lastError = IllegalStateException("إشعار رصيد التاجر لم يؤكد الإرسال بعد.")
            } catch (error: Exception) {
                lastError = error
            }
            if (attempt < 2) Thread.sleep(1_000L * (attempt + 1))
        }
        throw lastError ?: IllegalStateException("تعذر إرسال نتيجة الشحن.")
    }
}
