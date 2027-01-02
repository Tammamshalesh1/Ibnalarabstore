package net.ibnalarabstore.yaahlanagent

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.graphics.Bitmap
import android.graphics.Rect
import android.graphics.Path
import android.os.Build
import android.os.Handler
import android.os.SystemClock
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import java.io.ByteArrayOutputStream
import java.util.concurrent.atomic.AtomicBoolean

data class GameScreenCapture(
    val screenKind: String,
    val accessibilityText: List<String>,
    val bitmap: Bitmap
)

class YaahlanAccessibilityService : AccessibilityService() {
    // Arabic UI labels are verified through Accessibility text. ML Kit's bundled Latin
    // recognizer is supplementary for Latin IDs and digits, not Arabic-language OCR.
    private val recognizerDelegate = lazy {
        TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)
    }
    private val recognizer by recognizerDelegate
    private val captureInProgress = AtomicBoolean(false)
    private val gameCaptureInProgress = AtomicBoolean(false)
    private var gameCaptureLease: YaahlanUiLease.Lease? = null
    private var gameCaptureCompletion: AtomicBoolean? = null
    private var gameCaptureTimeout: Runnable? = null

    private var lastEventAt = 0L
    private var lastCaptureAt = 0L

    override fun onServiceConnected() {
        super.onServiceConnected()
        isRunning = true
        activeInstance = this
        latestUiSummary = "خدمة المراقبة متصلة؛ بانتظار ظهور تطبيق ياهلا شات."
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (event?.packageName?.toString() != TARGET_PACKAGE) {
            GameCatalogStore.markInactive()
            return
        }
        if (event.eventType == AccessibilityEvent.TYPE_VIEW_CLICKED) {
            try { VideoLearningArchive.recordClick(this, event) } catch (_: Exception) { }
        }
        val now = SystemClock.elapsedRealtime()
        if (now - lastEventAt < EVENT_THROTTLE_MS &&
            event.eventType != AccessibilityEvent.TYPE_VIEW_SCROLLED
        ) return
        lastEventAt = now

        val root = rootInActiveWindow ?: run {
            GameCatalogStore.markInactive()
            return
        }
        val labels = mutableListOf<String>()
        try {
            GameCatalogStore.captureIfVisible(this, root, event)
            collectVisibleText(root, labels, 0)
        } finally {
            root.recycle()
        }

        val joined = labels.joinToString(" | ")
        val safeMarkers = labels.map { raw ->
            raw.trim().replace(WHITESPACE, " ").let { if (it == "\u0645\u062D\u0641\u0638\u062A\u064A") "المحفظة" else it }
        }
            .filter { it in SAFE_UI_MARKERS }
            .distinct()
            .sorted()
        latestSafeUiMarkers = safeMarkers
        latestSnapshotAt = now
        UnifiedUiIntelligence.observe(this, safeMarkers)

        val isKnownTransferScreen = joined.contains("معرّف التحويل") &&
            joined.contains("عدد الماسات") && joined.contains("تحويل")
        val snapshot = YaahlanUiBridge.inspect(this)
        val localUnderstanding = UnifiedUiIntelligence.analyze(this, snapshot, safeMarkers)
        latestScreenKind = localUnderstanding.screen
        latestUiSummary = when {
            localUnderstanding.confidence >= 0.85 ->
                "فهم محلي تلقائي: ${localUnderstanding.screen} — ${localUnderstanding.reason}"
            localUnderstanding.learnedCategory != null ->
                "واجهة مطابقة محلياً لتصنيف سبق أن علّمه المستخدم: «${localUnderstanding.learnedCategory}»."
            else -> describeNavigationEvidence(labels)
        }
        if (localUnderstanding.videoPatternObserved) {
            latestUiSummary += " — تطابق مع نمط واجهة محفوظ من فيديو تعليم محلي."
        }
        // Screenshots and OCR remain on-device, rate-limited, and are not persisted.
        if (Build.VERSION.SDK_INT >= 30 &&
            isKnownTransferScreen &&
            now - lastCaptureAt >= SCREENSHOT_COOLDOWN_MS
        ) {
            lastCaptureAt = now
            captureForLocalOcr()
        }
    }

    /**
     * Performs one explicitly requested transition between the five verified Yaahlan Chat
     * MainActivity tabs. The action is allowed only from a known, non-sensitive screen and
     * succeeds only when the next Accessibility snapshot confirms the target tab is selected.
     */
    fun navigateMainTab(goalLabel: String, callback: (Boolean, String) -> Unit) {
        val handler = Handler(mainLooper)
        handler.post {
            val lease = YaahlanUiLease.tryAcquire("navigation:$goalLabel")
            if (lease == null) {
                callback(false, "واجهة ياهلا مشغولة بتنفيذ مهمة أخرى؛ لم أغيّر الشاشة.")
                return@post
            }
            val completed = AtomicBoolean(false)
            fun finish(success: Boolean, message: String) {
                if (completed.compareAndSet(false, true)) {
                    lease.close()
                    callback(success, message)
                }
            }
            try {
                val before = YaahlanUiBridge.inspect(this)
                val plan = UnifiedUiIntelligence.planMainTabNavigation(before, goalLabel)
                if (!plan.allowed) {
                    finish(false, plan.reason)
                    return@post
                }
                if (plan.steps.isEmpty()) {
                    val targetTabId = UnifiedUiIntelligence.mainTabIdForGoal(goalLabel)
                    val alreadySelected = targetTabId != null &&
                        UnifiedUiIntelligence.selectedMainTabId(before) == targetTabId
                    if (alreadySelected) {
                        UnifiedUiIntelligence.recordNavigationOutcome(this, "tab:$targetTabId", true)
                    }
                    finish(alreadySelected, if (alreadySelected)
                        "التبويب المطلوب محدد بالفعل." else "تعذر إثبات أن التبويب المطلوب هو النشط.")
                    return@post
                }
                val action = plan.steps.single().action
                val tabId = action.removePrefix("select_main_tab:")
                val (successes, failures) = UnifiedUiIntelligence.navigationOutcomeStats(this, "tab:$tabId")
                if (failures >= 3 && failures >= successes) {
                    finish(false, "تكرر فشل الوصول إلى هذا التبويب؛ أوقفت المحاولة التلقائية حتى تتوفر ملاحظة جديدة.")
                    return@post
                }
                if (!action.startsWith("select_main_tab:") ||
                    !YaahlanUiBridge.selectMainTab(this, tabId)
                ) {
                    UnifiedUiIntelligence.recordNavigationOutcome(this, "tab:$tabId", false)
                    finish(false, "تعذر تحديد التبويب المطلوب بمعرّف المورد المعتمد.")
                    return@post
                }
                handler.postDelayed({
                    val after = YaahlanUiBridge.inspect(this)
                    val succeeded = after.packageName == TARGET_PACKAGE &&
                        UnifiedUiIntelligence.selectedMainTabId(after) == tabId
                    UnifiedUiIntelligence.recordNavigationOutcome(this, "tab:$tabId", succeeded)
                    finish(
                        succeeded,
                        if (succeeded) "تم التحقق من تحديد التبويب «${plan.goalLabel}»."
                        else "لم تتأكد حالة التبويب المطلوبة بعد النقر؛ أوقفت التنقل."
                    )
                }, MAIN_TAB_VERIFY_DELAY_MS)
                handler.postDelayed({
                    finish(false, "انتهت مهلة التحقق من انتقال التبويب؛ أُطلق القفل دون افتراض نجاح.")
                }, NAVIGATION_LEASE_TIMEOUT_MS)
            } catch (error: Exception) {
                finish(false, "تعذر تنفيذ انتقال التبويب: ${error.javaClass.simpleName}.")
            }
        }
    }

    private fun describeNavigationEvidence(labels: List<String>): String {
        val normalized = labels.map { it.trim().replace(WHITESPACE, " ") }
            .filter { it.isNotEmpty() }
            .toSet()
        val matches = NAVIGATION_MARKERS.filter { it in normalized }

        return when {
            matches.isEmpty() ->
                "تطبيق ياهلا شات ظاهر؛ لم تُطابق الواجهة أياً من علامات التنقل المعروفة."
            matches.size > 1 ->
                "ظهرت عدة علامات تنقل (${matches.joinToString("، ")})؛ لا يمكن تأكيد الشاشة الحالية."
            else ->
                "ظهرت علامة «${matches.single()}» ضمن الواجهة. هذا دليل مبدئي فقط، وليس تأكيداً للشاشة أو إذناً بالتنفيذ."
        }
    }

    private fun collectVisibleText(node: AccessibilityNodeInfo, out: MutableList<String>, depth: Int) {
        if (depth > MAX_TREE_DEPTH || out.size > MAX_TREE_NODES) return
        node.text?.toString()?.takeIf { it.isNotBlank() }?.let(out::add)
        node.contentDescription?.toString()?.takeIf { it.isNotBlank() }?.let(out::add)
        for (i in 0 until node.childCount) {
            val child = node.getChild(i) ?: continue
            try {
                collectVisibleText(child, out, depth + 1)
            } finally {
                child.recycle()
            }
        }
    }

    /**
     * Captures a proof image when the visible Yaahlan result screen contains the exact requested
     * user ID and diamond quantity. These are the two fields shown by the normal result screen;
     * no extra success text or ID label is assumed. The crop is returned in memory only.
     */
    fun captureSuccessfulTransferProofLegacy(
        targetUserId: String,
        diamonds: Long,
        verifiedTransferSuccess: Boolean,
        expectedTimestamp: String,
        callback: (ByteArray?, String?) -> Unit
    ) {
        if (!verifiedTransferSuccess || targetUserId.isBlank() || diamonds <= 0L ||
            !captureInProgress.compareAndSet(false, true)) {
            callback(null, "لا تتوفر شروط التقاط إثبات الشحن.")
            return
        }
        val evidence = try { collectProofEvidence(targetUserId, diamonds, expectedTimestamp) }
        catch (_: Exception) { null }
        if (evidence == null) {
            captureInProgress.set(false)
            callback(null, "لم يظهر معرّف العميل والكمية المطلوبان معاً.")
            return
        }
        val currentEvidence = try { collectProofEvidence(targetUserId, diamonds, expectedTimestamp) }
        catch (_: Exception) { null }
        if (currentEvidence == null) {
            captureInProgress.set(false)
            callback(null, "اختفت بيانات الإثبات من شاشة ياهلا قبل التقاط الصورة.")
            return
        }
        ScreenCaptureProvider.captureCrop(currentEvidence) { bytes, reason ->
            val stillVisible = try { collectProofEvidence(targetUserId, diamonds, expectedTimestamp) != null }
            catch (_: Exception) { false }
            captureInProgress.set(false)
            if (!stillVisible) callback(null, "تغيرت شاشة ياهلا أثناء التقاط الإثبات.")
            else callback(bytes, reason)
        }
    }

    @android.annotation.TargetApi(30)
    fun captureSuccessfulTransferProof(
        targetUserId: String,
        diamonds: Long,
        verifiedTransferSuccess: Boolean,
        expectedTimestamp: String,
        callback: (ByteArray?, String?) -> Unit
    ) {
        if (!verifiedTransferSuccess) {
            callback(null, "لم يتم إثبات نجاح التحويل؛ لن تُلتقط صورة إثبات.")
            return
        }
        if (targetUserId.isBlank() || diamonds <= 0L || !captureInProgress.compareAndSet(false, true)) {
            callback(null, "بيانات إثبات الشحن غير صالحة أو توجد لقطة أخرى قيد التنفيذ.")
            return
        }
        val evidence = try {
            collectProofEvidence(targetUserId, diamonds, expectedTimestamp)
        } catch (_: Exception) {
            captureInProgress.set(false)
            callback(null, "تعذر قراءة عناصر إثبات الشحن من واجهة ياهلا.")
            return
        }
        if (evidence == null) {
            captureInProgress.set(false)
            callback(null, "لم يظهر معرّف العميل والكمية المطلوبان معاً؛ لم تُرسل صورة.")
            return
        }
        try {
            takeScreenshot(0, mainExecutor, object : TakeScreenshotCallback {
                override fun onSuccess(result: ScreenshotResult) {
                    val hardwareBuffer = result.hardwareBuffer
                    val fullBitmap = try {
                        Bitmap.wrapHardwareBuffer(hardwareBuffer, result.colorSpace)
                    } catch (_: Exception) {
                        null
                    } finally {
                        hardwareBuffer.close()
                    }
                    if (fullBitmap == null) {
                        captureInProgress.set(false)
                        callback(null, "تعذر تجهيز لقطة الشاشة.")
                        return
                    }
                    val currentEvidence = try { collectProofEvidence(targetUserId, diamonds, expectedTimestamp) }
                    catch (_: Exception) { null }
                    if (currentEvidence == null) {
                        fullBitmap.recycle()
                        captureInProgress.set(false)
                        callback(null, "اختفت بيانات الإثبات من شاشة ياهلا قبل التقاط الصورة.")
                        return
                    }
                    try {
                        val crop = Rect(currentEvidence)
                        val padding = (16 * resources.displayMetrics.density).toInt()
                        crop.inset(-padding, -padding)
                        crop.left = crop.left.coerceIn(0, fullBitmap.width)
                        crop.top = crop.top.coerceIn(0, fullBitmap.height)
                        crop.right = crop.right.coerceIn(0, fullBitmap.width)
                        crop.bottom = crop.bottom.coerceIn(0, fullBitmap.height)
                        val cropArea = crop.width().toLong() * crop.height().toLong()
                        val screenArea = fullBitmap.width.toLong() * fullBitmap.height.toLong()
                        val cropIsOverbroad = crop.width() > fullBitmap.width * 0.90f ||
                            crop.height() > fullBitmap.height * 0.55f ||
                            cropArea > screenArea * 0.45
                        if (crop.width() < 2 || crop.height() < 2 || cropIsOverbroad) {
                            callback(null, "منطقة إثبات الشحن واسعة أو غير صالحة؛ لم تُرسل لقطة قد تكشف بيانات إضافية.")
                            return
                        }
                        val cropped = Bitmap.createBitmap(
                            fullBitmap, crop.left, crop.top, crop.width(), crop.height()
                        )
                        try {
                            val output = ByteArrayOutputStream()
                            cropped.compress(Bitmap.CompressFormat.PNG, 100, output)
                            val bytes = output.toByteArray()
                            if (bytes.size !in 100..(600 * 1024)) {
                                callback(null, "حجم صورة إثبات الشحن خارج الحد المسموح.")
                            } else {
                                callback(bytes, null)
                            }
                        } finally {
                            cropped.recycle()
                        }
                    } finally {
                        fullBitmap.recycle()
                        captureInProgress.set(false)
                    }
                }

                override fun onFailure(errorCode: Int) {
                    captureInProgress.set(false)
                    callback(null, "تعذر التقاط إثبات الشاشة (رمز $errorCode).")
                }
            })
        } catch (_: Exception) {
            captureInProgress.set(false)
            callback(null, "تعذر بدء التقاط إثبات الشاشة.")
        }
    }

    private fun collectProofEvidence(targetUserId: String, diamonds: Long, expectedTimestamp: String): Rect? {
        val root = rootInActiveWindow ?: return null
        if (root.packageName?.toString() != TARGET_PACKAGE) {
            root.recycle()
            return null
        }
        val evidence = mutableListOf<Pair<String, Rect>>()
        try {
            collectProofNodes(root, evidence, 0)
        } finally {
            root.recycle()
        }
        val normalizedId = normalizeProofText(targetUserId)
        val normalizedQuantity = normalizeProofText(diamonds.toString())
        if (normalizedId.isBlank() || normalizedQuantity.isBlank()) return null

        // The history row must expose the exact recipient, exact amount token, and
        // its date/time. Include all three bounds in the evidence crop.
        val idBounds = evidence.firstOrNull {
            normalizeProofText(normalizeProofDigits(it.first)) == normalizedId
        }?.second ?: evidence.firstOrNull {
            normalizeProofText(normalizeProofDigits(it.first)).contains(normalizedId)
        }?.second ?: return null

        val quantityToken = Regex("(?<![0-9])" + Regex.escape(normalizedQuantity) + "(?![0-9])")
        val quantityBounds = evidence.firstOrNull {
            quantityToken.containsMatchIn(normalizeProofText(normalizeProofDigits(it.first)))
        }?.second ?: return null

        val expectedParts = expectedTimestamp.trim().split(Regex("[ T,]+"))
        val expectedDate = expectedParts.firstOrNull().orEmpty()
        val expectedTime = expectedParts.lastOrNull().orEmpty()
        if (expectedDate.isBlank() || expectedTime.isBlank()) return null
        val expectedCompact = normalizeProofText(normalizeProofDigits(expectedTimestamp))
        val dateCompact = normalizeProofText(normalizeProofDigits(expectedDate))
        val timeCompact = normalizeProofText(normalizeProofDigits(expectedTime))
        val timestampBounds = evidence.firstOrNull {
            normalizeProofText(normalizeProofDigits(it.first)).contains(expectedCompact)
        }?.second
        val dateBounds = evidence.firstOrNull {
            normalizeProofText(normalizeProofDigits(it.first)).contains(dateCompact)
        }?.second
        val timeBounds = evidence.firstOrNull {
            normalizeProofText(normalizeProofDigits(it.first)).contains(timeCompact)
        }?.second
        if (timestampBounds == null && (dateBounds == null || timeBounds == null)) return null

        return Rect(idBounds).apply {
            union(quantityBounds)
            if (timestampBounds != null) union(timestampBounds)
            else {
                union(dateBounds!!)
                union(timeBounds!!)
            }
        }
    }

    private fun collectProofNodes(
        node: AccessibilityNodeInfo,
        output: MutableList<Pair<String, Rect>>,
        depth: Int
    ) {
        if (depth > MAX_TREE_DEPTH || output.size >= MAX_TREE_NODES) return
        val text = listOfNotNull(node.text?.toString(), node.contentDescription?.toString())
            .filter { it.isNotBlank() }
            .joinToString(" ")
        if (text.isNotBlank()) {
            val bounds = Rect()
            node.getBoundsInScreen(bounds)
            if (!bounds.isEmpty) output.add(text to bounds)
        }
        for (index in 0 until node.childCount) {
            val child = node.getChild(index) ?: continue
            try {
                collectProofNodes(child, output, depth + 1)
            } finally {
                child.recycle()
            }
        }
    }

    private fun normalizeProofDigits(value: String): String = value.map { c ->
        if (c in '٠'..'٩') ('0'.code + c.code - '٠'.code).toChar() else c
    }.joinToString("")

    private fun normalizeProofText(value: String): String {
        val latinDigits = value.map { char ->
            if (char in '٠'..'٩') ('0'.code + (char.code - '٠'.code)).toChar() else char
        }.joinToString("")
        return latinDigits.lowercase().filter { it.isLetterOrDigit() }
    }

    private data class GameRegion(
        val kind: String,
        val bounds: Rect,
        val text: List<String>
    )

    @android.annotation.TargetApi(30)
    fun captureGameScreen(callback: (GameScreenCapture?, String) -> Unit) {
        if (Build.VERSION.SDK_INT < 30) {
            callback(null, "إصدار Android لا يدعم التقاط الشاشة عبر Accessibility.")
            return
        }
        Handler(mainLooper).post {
            val lease = YaahlanUiLease.tryAcquire("game-monitor-snapshot")
            if (lease == null) {
                callback(null, "واجهة ياهلا مشغولة بتنفيذ طلب شحن؛ تم تجاوز هذه العينة.")
                return@post
            }
            if (!gameCaptureInProgress.compareAndSet(false, true)) {
                lease.close()
                callback(null, "هناك عينة مراقبة أخرى قيد الالتقاط.")
                return@post
            }
            gameCaptureLease = lease
            val completed = AtomicBoolean(false)
            val captureHandler = Handler(mainLooper)
            val timeout = Runnable {
                if (completed.compareAndSet(false, true)) {
                    gameCaptureLease?.close()
                    gameCaptureLease = null
                    gameCaptureInProgress.set(false)
                    callback(null, "انتهت مهلة التقاط واجهة اللعبة؛ تم تحرير قفل الواجهة.")
                }
            }
            gameCaptureCompletion = completed
            gameCaptureTimeout = timeout
            fun finish(capture: GameScreenCapture?, reason: String) {
                if (!completed.compareAndSet(false, true)) {
                    if (capture != null && !capture.bitmap.isRecycled) capture.bitmap.recycle()
                    return
                }
                captureHandler.removeCallbacks(timeout)
                if (gameCaptureTimeout === timeout) gameCaptureTimeout = null
                if (gameCaptureCompletion === completed) gameCaptureCompletion = null
                gameCaptureLease?.close()
                gameCaptureLease = null
                gameCaptureInProgress.set(false)
                callback(capture, reason)
            }
            captureHandler.postDelayed(timeout, 10_000L)

            val root = rootInActiveWindow
            if (root == null) {
                finish(null, "لا توجد نافذة Yaahlan نشطة.")
                return@post
            }
            val region = try {
                if (root.packageName?.toString() != TARGET_PACKAGE) null
                else findGameRegion(root)?.let { current ->
                    val titleText = if (current.kind.startsWith("room_")) emptyList()
                        else collectGameTitleText(root)
                    current.copy(text = (current.text + titleText).distinct().take(250))
                }
            } catch (_: Exception) {
                null
            } finally {
                root.recycle()
            }
            if (region == null) {
                finish(null, "الشاشة الحالية ليست منطقة لعبة معروفة؛ لم تُلتقط بيانات الغرف أو المحادثات.")
                return@post
            }

            try {
                takeScreenshot(0, mainExecutor, object : TakeScreenshotCallback {
                    override fun onSuccess(result: ScreenshotResult) {
                        val hardwareBuffer = result.hardwareBuffer
                        val fullBitmap = try {
                            Bitmap.wrapHardwareBuffer(hardwareBuffer, result.colorSpace)
                        } catch (_: Exception) {
                            null
                        } finally {
                            hardwareBuffer.close()
                        }
                        if (fullBitmap == null) {
                            finish(null, "تعذر تجهيز لقطة واجهة اللعبة.")
                            return
                        }
                        try {
                            val bounds = Rect(region.bounds)
                            bounds.left = bounds.left.coerceIn(0, fullBitmap.width)
                            bounds.top = bounds.top.coerceIn(0, fullBitmap.height)
                            bounds.right = bounds.right.coerceIn(0, fullBitmap.width)
                            bounds.bottom = bounds.bottom.coerceIn(0, fullBitmap.height)
                            val area = bounds.width().toLong() * bounds.height().toLong()
                            val screenArea = fullBitmap.width.toLong() * fullBitmap.height.toLong()
                            val maxAreaRatio = if (region.kind.startsWith("room_")) 0.72 else 0.98
                            if (bounds.width() < 40 || bounds.height() < 40 ||
                                area <= 0L || area > screenArea * maxAreaRatio
                            ) {
                                finish(null, "منطقة اللعبة غير محددة بدقة كافية؛ تم منع التقاط مساحة قد تتضمن المحادثات.")
                                return
                            }
                            val cropped = Bitmap.createBitmap(
                                fullBitmap, bounds.left, bounds.top, bounds.width(), bounds.height()
                            )
                            val software = if (cropped.config == Bitmap.Config.ARGB_8888 && cropped.isMutable) {
                                cropped
                            } else {
                                cropped.copy(Bitmap.Config.ARGB_8888, false)?.also { cropped.recycle() }
                                    ?: run {
                                        cropped.recycle()
                                        finish(null, "تعذر تحويل لقطة اللعبة إلى صورة قابلة للتحليل المحلي.")
                                        return
                                    }
                            }
                            finish(GameScreenCapture(region.kind, region.text, software), "")
                        } catch (_: Exception) {
                            finish(null, "فشل قص منطقة اللعبة المحددة.")
                        } finally {
                            fullBitmap.recycle()
                        }
                    }

                    override fun onFailure(errorCode: Int) {
                        finish(null, "تعذر التقاط واجهة اللعبة (رمز $errorCode).")
                    }
                })
            } catch (_: Exception) {
                finish(null, "تعذر بدء التقاط واجهة اللعبة.")
            }
        }
    }

    private fun collectGameTitleText(root: AccessibilityNodeInfo): List<String> {
        val lines = mutableListOf<String>()
        for (id in listOf(
            "title_bar", "txt_game_name", "tv_game_name", "txt_title", "game_title",
            "tv_game_title", "txt_match_status", "txt_match_hint", "count_down", "waiting"
        )) {
            val nodes = try {
                root.findAccessibilityNodeInfosByViewId("$TARGET_PACKAGE:id/$id")
            } catch (_: Exception) {
                emptyList()
            } ?: emptyList()
            try {
                nodes.filter { it.isVisibleToUser }.forEach { collectVisibleText(it, lines, 0) }
            } finally {
                nodes.forEach { it.recycle() }
            }
        }
        return lines.map { it.trim() }.filter { it.isNotBlank() }.distinct().take(50)
    }

    private fun findGameRegion(root: AccessibilityNodeInfo): GameRegion? {
        findGameRegionById(root, "web_layout", "web_game")?.let { return it }
        findGameRegionById(root, "layout_content", "match_game")?.let { return it }
        findGameRegionById(root, "layout_root", "match_game")?.let { return it }
        findGameRegionById(root, "game_container", "sud_game")?.let { return it }
        findGameRegionById(root, "viewGroup", "legacy_game_view")?.let { return it }

        val resultContainers = try {
            root.findAccessibilityNodeInfosByViewId("$TARGET_PACKAGE:id/game_result_view_container")
        } catch (_: Exception) { emptyList() } ?: emptyList()
        try {
            for (resultContainer in resultContainers) {
                if (!resultContainer.isVisibleToUser) continue
                for (innerId in listOf("container", "content", "content_container")) {
                    val innerNodes = try {
                        resultContainer.findAccessibilityNodeInfosByViewId("$TARGET_PACKAGE:id/$innerId")
                    } catch (_: Exception) { emptyList() } ?: emptyList()
                    try {
                        val node = innerNodes.firstOrNull { it.isVisibleToUser } ?: continue
                        return regionFromNode(node, "room_game_result")
                    } finally {
                        innerNodes.forEach { it.recycle() }
                    }
                }
            }
        } finally {
            resultContainers.forEach { it.recycle() }
        }

        val roomFrame = findNodeByClass(root, "RoomGameFrame", 0) ?: return null
        return try { regionFromNode(roomFrame, "room_game_frame") }
        finally { roomFrame.recycle() }
    }

    private fun findGameRegionById(
        root: AccessibilityNodeInfo,
        id: String,
        kind: String
    ): GameRegion? {
        val nodes = try {
            root.findAccessibilityNodeInfosByViewId("$TARGET_PACKAGE:id/$id")
        } catch (_: Exception) { emptyList() } ?: emptyList()
        return try {
            val node = nodes.firstOrNull { it.isVisibleToUser } ?: return null
            regionFromNode(node, kind)
        } finally {
            nodes.forEach { it.recycle() }
        }
    }

    private fun regionFromNode(node: AccessibilityNodeInfo, kind: String): GameRegion? {
        val bounds = Rect()
        node.getBoundsInScreen(bounds)
        if (bounds.width() < 40 || bounds.height() < 40) return null
        val text = mutableListOf<String>()
        collectVisibleText(node, text, 0)
        return GameRegion(kind, bounds, text.distinct().take(200))
    }

    private fun findNodeByClass(
        node: AccessibilityNodeInfo,
        classMarker: String,
        depth: Int
    ): AccessibilityNodeInfo? {
        if (depth > MAX_TREE_DEPTH) return null
        if (node.isVisibleToUser && node.className?.toString()?.contains(classMarker) == true) {
            return AccessibilityNodeInfo.obtain(node)
        }
        for (index in 0 until node.childCount) {
            val child = try { node.getChild(index) } catch (_: Exception) { null } ?: continue
            val found = try { findNodeByClass(child, classMarker, depth + 1) }
            finally { child.recycle() }
            if (found != null) return found
        }
        return null
    }

    @android.annotation.TargetApi(30)
    private fun captureForLocalOcr() {
        if (!captureInProgress.compareAndSet(false, true)) return
        try {
            takeScreenshot(0, mainExecutor, object : TakeScreenshotCallback {
                override fun onSuccess(result: ScreenshotResult) {
                    val buffer = result.hardwareBuffer
                    val bitmap = try {
                        Bitmap.wrapHardwareBuffer(buffer, result.colorSpace)
                    } finally {
                        buffer.close()
                    }
                    if (bitmap == null) {
                        latestOcrSummary = "تعذر تجهيز لقطة الشاشة للفحص المحلي."
                        captureInProgress.set(false)
                        return
                    }
                    recognizer.process(InputImage.fromBitmap(bitmap, 0))
                        .addOnSuccessListener { recognized ->
                            latestOcrSummary = "OCR محلي مساعد: تمت قراءة " + recognized.text.length +
                                " محرفاً لاتينياً/رقمياً. تسميات الشاشة العربية تؤخذ من Accessibility."
                        }
                        .addOnFailureListener {
                            latestOcrSummary = "تعذر إكمال OCR المحلي المساعد."
                        }
                        .addOnCompleteListener {
                            bitmap.recycle()
                            captureInProgress.set(false)
                        }
                }

                override fun onFailure(errorCode: Int) {
                    latestOcrSummary = "تعذر التقاط الشاشة للفحص المحلي (رمز " + errorCode + ")."
                    captureInProgress.set(false)
                }
            })
        } catch (_: Exception) {
            latestOcrSummary = "تعذر بدء الفحص المحلي للشاشة."
            captureInProgress.set(false)
        }
    }

    /**
     * Finds the installed Yaahlan package in Android Recents, scrolling through cards
     * before reporting failure. It never force-stops or clears the existing app session.
     */
    fun switchToYaahlanFromRecents(): Boolean {
        if (!performGlobalAction(GLOBAL_ACTION_RECENTS)) return false
        SystemClock.sleep(900L)
        val appLabel = try {
            packageManager.getApplicationLabel(
                packageManager.getApplicationInfo(TARGET_PACKAGE, 0)
            ).toString()
        } catch (_: Exception) { "Yaahlan" }
        val queries = listOf(
            appLabel, "Yaahlan", "yaahlan", "YAAHLAN", "YaaHlan",
            "ياهلان", "ياهلا", "يا أهلان"
        ).map { it.trim() }.filter { it.isNotEmpty() }.distinct()

        repeat(8) { page ->
            val root = rootInActiveWindow ?: return false
            var found = false
            try {
                for (query in queries) {
                    val matches = try {
                        root.findAccessibilityNodeInfosByText(query)
                    } catch (_: Exception) { emptyList() }
                    for (index in matches.indices) {
                        if (clickRecentsMatchAndRecycle(matches[index])) {
                            for (remaining in index + 1 until matches.size) {
                                try { matches[remaining].recycle() } catch (_: Exception) { }
                            }
                            found = true
                            break
                        }
                    }
                    if (found) break
                }
                if (!found) {
                    val scrolled = scrollRecentsForward(root, 0)
                    if (!scrolled && page < 7) swipeRecentsCards()
                }
            } finally {
                root.recycle()
            }
            if (found) return true
            if (page < 7) SystemClock.sleep(500L)
        }
        return false
    }

    private fun clickRecentsMatchAndRecycle(match: AccessibilityNodeInfo): Boolean {
        var current: AccessibilityNodeInfo? = match
        repeat(10) {
            val node = current ?: return@repeat
            val parent = try { node.parent } catch (_: Exception) { null }
            val clicked = try {
                node.isVisibleToUser && node.isClickable && node.isEnabled &&
                    node.performAction(AccessibilityNodeInfo.ACTION_CLICK)
            } catch (_: Exception) { false }
            try { node.recycle() } catch (_: Exception) { }
            if (clicked) {
                try { parent?.recycle() } catch (_: Exception) { }
                return true
            }
            current = parent
        }
        try { current?.recycle() } catch (_: Exception) { }
        return false
    }

    private fun scrollRecentsForward(node: AccessibilityNodeInfo, depth: Int): Boolean {
        if (depth > 18) return false
        try {
            if (node.isVisibleToUser && node.isEnabled && node.isScrollable &&
                node.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD)) return true
        } catch (_: Exception) { }
        for (index in 0 until node.childCount) {
            val child = try { node.getChild(index) } catch (_: Exception) { null } ?: continue
            val scrolled = try { scrollRecentsForward(child, depth + 1) }
                finally { try { child.recycle() } catch (_: Exception) { } }
            if (scrolled) return true
        }
        return false
    }

    private fun swipeRecentsCards(): Boolean {
        val width = resources.displayMetrics.widthPixels.toFloat()
        val height = resources.displayMetrics.heightPixels.toFloat()
        if (width <= 0f || height <= 0f) return false
        val path = Path().apply {
            moveTo(width * 0.82f, height * 0.52f)
            lineTo(width * 0.18f, height * 0.52f)
        }
        val gesture = GestureDescription.Builder()
            .addStroke(GestureDescription.StrokeDescription(path, 0L, 320L))
            .build()
        return try { dispatchGesture(gesture, null, null) } catch (_: Exception) { false }
    }

    override fun onInterrupt() {
        latestUiSummary = "تم إيقاف خدمة مراقبة الشاشة."
    }

    override fun onDestroy() {
        isRunning = false
        if (activeInstance === this) activeInstance = null
        gameCaptureTimeout?.let { Handler(mainLooper).removeCallbacks(it) }
        gameCaptureTimeout = null
        gameCaptureCompletion?.set(true)
        gameCaptureCompletion = null
        gameCaptureLease?.close()
        gameCaptureLease = null
        gameCaptureInProgress.set(false)
        if (recognizerDelegate.isInitialized()) recognizer.close()
        super.onDestroy()
    }

    companion object {
        private const val TARGET_PACKAGE = "com.immomo.biz.yaahlan"
        private const val EVENT_THROTTLE_MS = 400L
        private const val MAIN_TAB_VERIFY_DELAY_MS = 650L
        private const val NAVIGATION_LEASE_TIMEOUT_MS = 5_000L
        private const val SCREENSHOT_COOLDOWN_MS = 10_000L
        private const val MAX_TREE_DEPTH = 24
        private const val MAX_TREE_NODES = 500
        private val WHITESPACE = Regex("\\s+")

        // Observed navigation labels; persistent tabs may appear on multiple screens.
        private val NAVIGATION_MARKERS = listOf("الألعاب", "الغرف", "الرسائل", "المنشورات", "انا", "أنا", "المحفظة", "المساعد", "Game", "Games", "Room", "Rooms", "Msg", "Messages", "Chat", "Feed", "Profile", "Oyun", "Oda", "Mesajlar", "Anlar", "Profil")
        private val SAFE_UI_MARKERS = setOf(
            "الألعاب", "الغرف", "الرسائل", "رسائل", "المنشورات", "الخلاصة", "الملف الشخصي", "انا",
            "أنا", "المحفظة", "المساعد", "معرّف التحويل", "عدد الماسات", "تحويل",
            "رسالة", "إرسال", "الدردشات", "دردشات", "المحادثات", "الأصدقاء", "غير مقروءة", "الكل",
            "مركز الألعاب", "كل الألعاب", "الميكروفون", "المقعد", "المقاعد", "الموسيقى", "الأعضاء",
            "جاهز", "دعوة", "المواضيع", "التعليقات", "الهدايا", "تفاصيل الماسات", "المهام",
            "Game", "Games", "Room", "Rooms", "Msg", "Messages", "Message", "Chat", "Feed", "Profile", "My Profile", "Me",
            "Friends", "Unread", "All", "Game Center", "All Games", "Mic", "Seat", "Topic", "Settings", "Account",
            "Privacy", "Notifications", "Search", "Tasks", "Daily", "Reward", "Diamonds", "Chat History", "My wallet",
            "Oyun", "Oda", "Mesajlar", "Anlar", "Profil", "Oyun Merkezi", "Tüm oyunlar", "Arkadaşlar",
            "Okunmamış", "Tümü", "Konular", "Bakiye", "Elmaslar", "Ayarlar", "Hesap", "Gizlilik",
            "Bildirimler", "Görevler", "Günlük", "Ödüller", "Hediye", "Hediyeler", "Mikrofon", "Sesli Sohbet", "Sesli oda",
            "الإعدادات", "الحساب", "الخصوصية", "الإشعارات", "بحث", "الرصيد", "شحن", "سجل المعاملات",
            "تخطي", "شراء", "عرض", "إلغاء", "إغلاق", "موافق", "تم", "التالي",
            "رجوع", "رصيد", "مهمة", "مكافأة", "يومية", "السبت", "الأحد",
            "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "إكمال",
            "استلام", "هدية", "تأكيد", "إعلان"
        )

        @Volatile var latestSafeUiMarkers: List<String> = emptyList()
        @Volatile var latestSnapshotAt: Long = 0L
        @Volatile var activeInstance: YaahlanAccessibilityService? = null
            private set
        @Volatile var isRunning = false
            private set
        @Volatile var latestUiSummary = "لم يتم فحص واجهة ياهلا شات بعد."
        @Volatile var latestScreenKind = "unknown"
        @Volatile var latestOcrSummary = "لم يبدأ فحص OCR المحلي."
    }
}

