package net.ibnalarabstore.yaahlanagent

import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit

data class PhoneExecutionReport(val state: String, val message: String)

object PhoneOrderExecutionCoordinator {
    private const val PACKAGE = "com.immomo.biz.yaahlan"
    private const val WAIT_AFTER_LAUNCH_MS = 6_000L
    private const val WAIT_BETWEEN_NAV_MS = 3_000L
    private const val NAVIGATION_DIAGNOSTIC_ONLY = true

    fun execute(
        token: String,
        order: PendingPhoneOrder,
        onProgress: (String) -> Unit = {}
    ): PhoneExecutionReport {
        if (!order.targetUserId.matches(Regex("^[A-Za-z0-9._-]{1,100}$")) ||
            order.diamonds !in 1_000L..1_000_000_000L) {
            return PhoneExecutionReport("blocked", "بيانات طلب ياهلا غير صالحة؛ لم يتم استلام الطلب.")
        }
        if (android.os.Build.VERSION.SDK_INT < 30 && !ScreenCaptureProvider.isReady) {
            return PhoneExecutionReport("waiting", "يلزم تفعيل إذن التقاط الشاشة أولاً؛ لم يتم استلام الطلب.")
        }
        var claimToken: String? = null
        var started = false
        try {
            onProgress("بدأ مسار التنقل التشخيصي؛ لن يتم إدخال بيانات أو تنفيذ تحويل.")
            val screen = openAndReachTransferScreen(onProgress)
                ?: return PhoneExecutionReport("waiting", "توقف التنقل عند آخر مرحلة مسجلة؛ لم يتم تأكيد شاشة التحويل ولم ألمس زر التحويل.")
            if (NAVIGATION_DIAGNOSTIC_ONLY) {
                return PhoneExecutionReport("waiting", "اكتمل فحص التنقل التشخيصي. لم يتم استلام الطلب أو إدخال بيانات أو بدء أي تحويل.")
            }
            val balanceBefore = screen.merchantBalance
                ?: return PhoneExecutionReport("waiting", "تعذر قراءة رصيد حساب التاجر؛ بقي الطلب في الطابور.")
            onProgress("رصيد حساب التاجر: $balanceBefore ماسة — المطلوب ${order.diamonds} ماسة.")
            if (balanceBefore < order.diamonds) {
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
            onProgress("تم استلام الطلب؛ جارٍ إدخال بيانات التحويل والتحقق منها.")

            onMain { service ->
                if (!YaahlanUiBridge.setField(service, 0, order.targetUserId) ||
                    !YaahlanUiBridge.setField(service, 1, order.diamonds.toString())) {
                    throw IllegalStateException("تعذر إدخال بيانات الطلب في حقول ياهلا.")
                }
            }
            Thread.sleep(700)
            val filled = inspect()
            if (!filled.isTransferScreen ||
                filled.fields.getOrNull(0)?.trim() != order.targetUserId ||
                normalizeDigits(filled.fields.getOrNull(1).orEmpty()) != order.diamonds.toString()) {
                onMain { YaahlanUiBridge.clearFields(it) }
                return PhoneExecutionReport("waiting", "لم تتطابق الحقول مع الطلب؛ أزلت المدخلات ولم أبدأ التحويل.")
            }

            onProgress("تم التحقق من معرّف العميل والكمية؛ جارٍ بدء التحويل.")
            // From this point a network timeout may hide a committed /start;
            // treat every ambiguous response as non-retryable to prevent duplicate transfers.
            started = true
            val start = PhoneAgentApi.startOrder(token, order.orderId, claimToken)
            if (start.optBoolean("alreadyStarted", false)) {
                return markUncertain(token, order.orderId, claimToken,
                    "الخادم أفاد أن الطلب بدأ سابقاً؛ لم أكرر الضغط على زر التحويل.")
            }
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
            if ((balanceChangedExactly || successText) && showsOrderData(resultScreen, order)) {
                val proof = captureProof(order)
                    ?: return markUncertain(token, order.orderId, claimToken,
                        "ظهرت علامة نجاح لكن تعذر التقاط إثبات مقصوص صالح؛ بقيت المحفظة محجوزة للمراجعة.")
                val result = submitCompletedWithRetry(token, order, claimToken, balanceAfter, proof)
                val remaining = balanceAfter?.toString() ?: "غير متاح"
                return PhoneExecutionReport("completed",
                    if (result.optBoolean("balanceNotificationSent", true))
                        "تم تأكيد الشحن وإرسال إثباته. رصيد التاجر المتبقي: $remaining."
                    else "تم تأكيد الشحن وحفظ الإثبات؛ تعذر إرسال إشعار رصيد التاجر حتى الآن.")
            }
            if (invalidId && balanceAfter == balanceBefore) {
                PhoneAgentApi.submitNotFoundRejection(token, order.orderId, claimToken, "user not found")
                return PhoneExecutionReport("rejected", "ظهر رفض صريح لمعرّف المستخدم ولم يتغير رصيد التاجر.")
            }
            return markUncertain(token, order.orderId, claimToken,
                "لم تتطابق دلائل نجاح التحويل أو فشله بشكل قاطع؛ لا توجد إعادة محاولة تلقائية.")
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
                onProgress("لم أتمكن من تحديد بطاقة ياهلا في قائمة التطبيقات الأخيرة؛ لم أحاول تشغيل التطبيق من الأيقونة.")
                return null
            }
            onProgress("تم اختيار ياهلا من التطبيقات الأخيرة؛ أنتظر استعادة جلسته المفتوحة.")
            Thread.sleep(WAIT_AFTER_LAUNCH_MS)
            snapshot = inspect()
            onProgress("بعد اختيار الجلسة، ${if (snapshot.packageName == PACKAGE) "أصبحت واجهة ياهلا نشطة" else "لم تصبح واجهة ياهلا نشطة"}؛ عناصر النص: ${snapshot.texts.size}.")
        }
        if (snapshot.packageName != PACKAGE) { onProgress("سبب التوقف: لم تصبح واجهة ياهلا نشطة بعد أمر الفتح."); return null }
        onProgress("تم تأكيد أن التطبيق الظاهر هو ياهلا.")
        snapshot = dismissKnownStartupAd(snapshot) ?: run { onProgress("سبب التوقف: تعذر تجاوز شاشة البداية بأمان."); return null }
        onProgress("اكتمل فحص شاشة البداية.")
        if (snapshot.isTransferScreen) { onProgress("تم التعرف على شاشة التحويل الحالية."); return snapshot }
        if (hasUnrelatedPopup(snapshot)) { onProgress("ظهرت نافذة غير متوقعة؛ أوقفت التنقل بأمان."); return null }

        val initialUnderstanding = HybridUiUnderstanding.local(snapshot)
        val initialScreen = initialUnderstanding.screen
        onProgress("فهم الشاشة الأولية: $initialScreen؛ الثقة ${(initialUnderstanding.confidence * 100).toInt()}%؛ عناصر النص ${snapshot.texts.size}.")
        val alreadyReached = when (initialScreen) {
            "profile" -> setOf("أنا")
            "wallet" -> setOf("أنا", "محفظتي")
            "assistant" -> setOf("أنا", "محفظتي", "المساعد")
            else -> emptySet()
        }
        if (alreadyReached.isNotEmpty()) onProgress("تعرّف الوكيل على الشاشة الحالية ($initialScreen) وسيتجاوز التبويبات التي وصل إليها.")
        for (label in listOf("أنا", "محفظتي", "المساعد").filterNot { it in alreadyReached }) {
            onProgress("بدأت مرحلة التبويب «$label»: أبحث عن العنصر.")
            var visible = snapshot.texts.any { YaahlanUiBridge.matchesLabel(it, label) }
            if (visible) onProgress("وجدت نص التبويب «$label» في شجرة إمكانية الوصول.")
            var clickedByVision = false
            if (!visible) {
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
                    val cloudReady = service != null &&
                        YaahlanAccessibilityService.latestSuggestedAction == expectedAction &&
                        (YaahlanAccessibilityService.latestSuggestedTargetLabel.isBlank() ||
                            YaahlanUiBridge.matchesLabel(YaahlanAccessibilityService.latestSuggestedTargetLabel, label)) &&
                        YaahlanAccessibilityService.latestUnderstandingConfidence >= 0.92 &&
                        SystemClock.elapsedRealtime() - YaahlanAccessibilityService.latestSnapshotAt < 5000L &&
                        YaahlanAccessibilityService.latestTargetBounds != null
                    if (!visible && cloudReady) {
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
                    val cloudReady = YaahlanAccessibilityService.activeInstance != null &&
                        YaahlanAccessibilityService.latestSuggestedAction == expectedAction &&
                        (YaahlanAccessibilityService.latestSuggestedTargetLabel.isBlank() ||
                            YaahlanUiBridge.matchesLabel(YaahlanAccessibilityService.latestSuggestedTargetLabel, label)) &&
                        YaahlanAccessibilityService.latestUnderstandingConfidence >= 0.92 &&
                        YaahlanAccessibilityService.latestTargetBounds != null
                    if (cloudReady) {
                        val bounds = YaahlanAccessibilityService.latestTargetBounds ?: return null
                        clicked = onMain { YaahlanUiBridge.clickNormalizedBounds(it, bounds) }
                    } else Thread.sleep(250)
                }
            }
            if (!clicked) { onProgress("سبب التوقف عند «$label»: لم يظهر التبويب محلياً ولم يصل اقتراح بصري موثوق."); return null }
            if (!clickedByVision) onProgress("تم الضغط عبر إمكانية الوصول على «$label».")
            onProgress("تم الضغط على «$label»؛ أنتظر تحديث الواجهة.")
            Thread.sleep(WAIT_BETWEEN_NAV_MS)
            snapshot = inspect()
            onProgress("بعد الضغط على «$label»، قرأت الشاشة مجدداً؛ عناصر النص ${snapshot.texts.size}.")
            if (snapshot.packageName != PACKAGE) { onProgress("سبب التوقف بعد الضغط على «$label»: انتقلت الواجهة إلى تطبيق آخر."); return null }
            snapshot = dismissKnownStartupAd(snapshot) ?: run { onProgress("سبب التوقف بعد «$label»: تعذر التحقق من الشاشة بعد معالجة شاشة البداية."); return null }
            if (snapshot.isTransferScreen) { onProgress("تم تأكيد شاشة التحويل بعد «$label»."); return snapshot }
            val afterUnderstanding = HybridUiUnderstanding.local(snapshot)
            onProgress("تصنيف الشاشة بعد «$label»: ${afterUnderstanding.screen}؛ الثقة ${(afterUnderstanding.confidence * 100).toInt()}%.")
            if (hasUnrelatedPopup(snapshot)) { onProgress("سبب التوقف بعد «$label»: ظهرت نافذة غير متوقعة؛ أوقفت التنقل."); return null }
        }
        if (NAVIGATION_DIAGNOSTIC_ONLY && snapshot.packageName == PACKAGE) {
            onProgress("انتهت مراحل التبويبات؛ شاشة التحويل: ${if (snapshot.isTransferScreen) "تم التعرف عليها" else "لم يتم التعرف عليها"}؛ تصنيف الشاشة ${HybridUiUnderstanding.local(snapshot).screen}.")
            onProgress("وضع التشخيص: وصلت عملية التنقل إلى نهاية المسار؛ سأوقف التنفيذ قبل إدخال أي بيانات أو لمس زر التحويل.")
            return snapshot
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

    private fun showsOrderData(snapshot: AgentUiSnapshot, order: PendingPhoneOrder): Boolean {
        val values = snapshot.texts.map(::normalizeProofText)
        return normalizeProofText(order.targetUserId) in values &&
            normalizeProofText(order.diamonds.toString()) in values
    }

    private fun normalizeDigits(value: String): String = value.map { c ->
        if (c in '٠'..'٩') ('0'.code + c.code - '٠'.code).toChar() else c
    }.joinToString("").replace(",", "").replace("٬", "").replace(" ", "")

    private fun normalizeProofText(value: String): String =
        normalizeDigits(value).lowercase().filter { it.isLetterOrDigit() }

    private fun isExactInvalidIdMessage(value: String): Boolean {
        val compact = value.lowercase()
            .replace(Regex("[\\s،,:;.!؟?_-]+"), "")
            .replace("أ", "ا").replace("إ", "ا").replace("آ", "ا")
        return compact.contains("usernotfound") ||
            (compact.contains("تعذرالشحن") && compact.contains("تحققمن") &&
                compact.contains("الايديالصحيح"))
    }

    private fun captureProof(order: PendingPhoneOrder): ByteArray? {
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
                service.captureSuccessfulTransferProof(order.targetUserId, order.diamonds, true, callback)
            } else {
                service.captureSuccessfulTransferProofLegacy(order.targetUserId, order.diamonds, true, callback)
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
