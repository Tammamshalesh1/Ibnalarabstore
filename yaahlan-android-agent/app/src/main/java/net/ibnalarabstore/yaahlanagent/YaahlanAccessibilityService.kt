package net.ibnalarabstore.yaahlanagent

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.AccessibilityService.ScreenshotResult
import android.accessibilityservice.GestureDescription
import android.graphics.Bitmap
import android.graphics.Rect
import android.graphics.Path
import android.os.Build
import android.os.SystemClock
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import java.util.concurrent.atomic.AtomicBoolean
import java.io.ByteArrayOutputStream
import java.util.concurrent.Executors

class YaahlanAccessibilityService : AccessibilityService() {
    // One serialized, on-device OCR worker prevents concurrent native Tesseract calls.
    private val ocrExecutor = Executors.newSingleThreadExecutor()
    private val captureInProgress = AtomicBoolean(false)

    private var lastEventAt = 0L
    private var lastCaptureAt = 0L

    override fun onServiceConnected() {
        super.onServiceConnected()
        isRunning = true
        activeInstance = this
        latestUiSummary = "خدمة المراقبة متصلة؛ بانتظار ظهور تطبيق ياهلا شات."
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (event?.packageName?.toString() != TARGET_PACKAGE) return
        if (event.eventType == AccessibilityEvent.TYPE_VIEW_CLICKED) {
            try { VideoLearningArchive.recordClick(this, event) } catch (_: Exception) { }
        }
        val now = SystemClock.elapsedRealtime()
        if (now - lastEventAt < EVENT_THROTTLE_MS) return
        lastEventAt = now

        val root = rootInActiveWindow ?: return
        val labels = mutableListOf<String>()
        try {
            collectVisibleText(root, labels, 0)
        } finally {
            root.recycle()
        }

        val joined = labels.joinToString(" | ")
        val freshOcrText = latestOcrText.takeIf {
            latestOcrCapturedAt > 0L && now - latestOcrCapturedAt in 0..OCR_TEXT_MAX_AGE_MS
        }.orEmpty()
        val safeMarkers = (
            labels.map { it.trim().replace(WHITESPACE, " ") }.filter { it in SAFE_UI_MARKERS } +
                LocalUiLearningStore.extractSafeLabels(joined) +
                LocalUiLearningStore.extractSafeLabels(freshOcrText)
            ).distinct().sorted()
        latestSafeUiMarkers = safeMarkers
        latestSnapshotAt = now
        LocalUiLearningStore.observe(this, safeMarkers)

        val learnedCategory = LocalUiLearningStore.categoryForCurrentScreen(this, safeMarkers)
        val snapshot = YaahlanUiBridge.inspect(this)
        val snapshotFingerprint = snapshot.texts.take(100).joinToString("|")
        if (snapshotFingerprint != latestUiFingerprint) {
            latestUiFingerprint = snapshotFingerprint
            latestSuggestedAction = "none"
            latestSuggestedTargetLabel = ""
            latestUnderstandingConfidence = 0.0
            latestTargetBounds = null
        }
        val localUnderstanding = HybridUiUnderstanding.local(snapshot)
        latestScreenKind = localUnderstanding.screen
        latestSuggestedAction = localUnderstanding.suggestedAction
        latestSuggestedTargetLabel = localUnderstanding.targetLabel
        latestUnderstandingConfidence = localUnderstanding.confidence
        latestTargetBounds = if (localUnderstanding.suggestedAction != "none" &&
            localUnderstanding.targetLabel.isNotBlank()
        ) {
            val target = snapshot.elements.firstOrNull { element ->
                element.clickable && element.enabled &&
                    (YaahlanUiBridge.matchesLabel(element.text, localUnderstanding.targetLabel) ||
                        YaahlanUiBridge.matchesLabel(element.description, localUnderstanding.targetLabel))
            }
            val width = resources.displayMetrics.widthPixels.toFloat()
            val height = resources.displayMetrics.heightPixels.toFloat()
            if (target != null && width > 0f && height > 0f &&
                target.left >= 0 && target.top >= 0 && target.right <= width && target.bottom <= height &&
                target.right > target.left && target.bottom > target.top
            ) android.graphics.RectF(
                target.left / width, target.top / height,
                target.right / width, target.bottom / height
            ) else null
        } else null
        latestUiSummary = when {
            localUnderstanding.confidence >= 0.85 ->
                "فهم محلي تلقائي: ${localUnderstanding.screen} — ${localUnderstanding.reason}"
            learnedCategory != null ->
                "واجهة مطابقة محلياً لتصنيف سبق أن علّمه المستخدم: «$learnedCategory»."
            else -> describeNavigationEvidence(labels)
        }
        val clickableProfileTab = snapshot.elements.any { element ->
            element.clickable &&
                (YaahlanUiBridge.matchesLabel(element.text, "أنا") ||
                    YaahlanUiBridge.matchesLabel(element.description, "أنا"))
        }
        // Screen understanding and target selection remain strictly on-device. Unknown screens
        // never trigger remote analysis or speculative taps.

        // Read the complete Yaahlan screen locally, not only the transfer form. The OCR
        // output stays in volatile memory and is merged into the current UI snapshot.
        if (now - lastCaptureAt >= SCREENSHOT_COOLDOWN_MS &&
            (Build.VERSION.SDK_INT >= 30 || ScreenCaptureProvider.isReady)
        ) {
            lastCaptureAt = now
            captureForLocalOcr()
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
                    val displayMetrics = resources.displayMetrics
                    if (!HistoryEvidenceMatcher.isScreenCoordinateSpaceCompatible(
                            displayMetrics.widthPixels, displayMetrics.heightPixels,
                            fullBitmap.width, fullBitmap.height
                        )
                    ) {
                        fullBitmap.recycle()
                        captureInProgress.set(false)
                        callback(null, "تغيرت أبعاد الشاشة؛ أُلغي قص الإثبات لمنع التقاط منطقة خاطئة.")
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
                        val cropIsSafe = HistoryEvidenceMatcher.isSafeProofCrop(
                            crop.width(), crop.height(), fullBitmap.width, fullBitmap.height
                        )
                        if (!cropIsSafe) {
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
        val groups = mutableListOf<Pair<List<String>, Rect>>()
        val screenWidth = resources.displayMetrics.widthPixels
        val screenHeight = resources.displayMetrics.heightPixels
        try {
            collectProofRowGroups(root, groups, 0, screenWidth, screenHeight, intArrayOf(0))
        } finally {
            root.recycle()
        }
        // The learned video region narrows candidate selection, but every selected
        // candidate must still contain the exact live recipient, debit amount and timestamp.
        val learnedRegion = VideoLearningArchive.learnedHistoryRegion(this)
        val matchedIndex = groups.indices.firstOrNull { index ->
            val bounds = groups[index].second
            HistoryEvidenceMatcher.findExactTimestampGroup(
                listOf(groups[index].first), targetUserId, diamonds, expectedTimestamp
            ) == 0 && (learnedRegion == null ||
                HistoryEvidenceMatcher.isNearLearnedHistoryRegion(
                    bounds.left, bounds.top, bounds.right, bounds.bottom,
                    screenWidth, screenHeight, learnedRegion
                )
            )
        } ?: return null
        return Rect(groups[matchedIndex].second)
    }

    private fun collectProofRowGroups(
        node: AccessibilityNodeInfo,
        output: MutableList<Pair<List<String>, Rect>>,
        depth: Int,
        screenWidth: Int,
        screenHeight: Int,
        visitedNodes: IntArray
    ): List<String> {
        if (depth > MAX_TREE_DEPTH || visitedNodes[0]++ >= MAX_TREE_NODES) return emptyList()
        val ownTexts = listOfNotNull(node.text?.toString(), node.contentDescription?.toString())
            .map { it.trim() }.filter { it.isNotBlank() }.distinct()
        val subtreeTexts = (if (node.isVisibleToUser) ownTexts else emptyList()).toMutableList()
        val nestedCandidateCount = output.size
        for (index in 0 until node.childCount) {
            if (visitedNodes[0] >= MAX_TREE_NODES) break
            val child = node.getChild(index) ?: continue
            try {
                subtreeTexts.addAll(collectProofRowGroups(
                    child, output, depth + 1, screenWidth, screenHeight, visitedNodes
                ))
            } finally {
                child.recycle()
            }
        }
        val bounds = Rect()
        node.getBoundsInScreen(bounds)
        if (node.isVisibleToUser && node.childCount > 0 && subtreeTexts.size >= 2 &&
            HistoryEvidenceMatcher.shouldCaptureRowContainer(
                HistoryEvidenceMatcher.isCandidateRowContainer(
                node.className?.toString().orEmpty(),
                bounds.left, bounds.top, bounds.right, bounds.bottom,
                screenWidth, screenHeight
                ), output.size - nestedCandidateCount
            )
        ) {
            // Child groups are added first; the first matching group is the smallest available row.
            output.add(subtreeTexts.distinct() to Rect(bounds))
        }
        return subtreeTexts
    }

    private fun captureForLocalOcr() {
        if (!captureInProgress.compareAndSet(false, true)) return
        if (Build.VERSION.SDK_INT >= 30) {
            try {
                takeScreenshot(0, mainExecutor, object : TakeScreenshotCallback {
                    override fun onSuccess(result: ScreenshotResult) {
                        val buffer = result.hardwareBuffer
                        val bitmap = try {
                            Bitmap.wrapHardwareBuffer(buffer, result.colorSpace)
                        } catch (_: Exception) {
                            null
                        } finally {
                            buffer.close()
                        }
                        if (bitmap == null) {
                            latestOcrSummary = "تعذر تجهيز لقطة الشاشة للفحص المحلي."
                            captureInProgress.set(false)
                        } else {
                            runLocalOcr(bitmap)
                        }
                    }

                    override fun onFailure(errorCode: Int) {
                        latestOcrSummary = "تعذر التقاط الشاشة للفحص المحلي (رمز $errorCode)."
                        captureInProgress.set(false)
                    }
                })
            } catch (_: Exception) {
                latestOcrSummary = "تعذر بدء الفحص المحلي للشاشة."
                captureInProgress.set(false)
            }
        } else {
            ScreenCaptureProvider.captureFullBitmap { bitmap ->
                if (bitmap == null) {
                    latestOcrSummary = "لم تصل لقطة شاشة من جلسة MediaProjection."
                    captureInProgress.set(false)
                } else runLocalOcr(bitmap)
            }
        }
    }

    private fun runLocalOcr(bitmap: Bitmap) {
        try {
            ocrExecutor.execute {
                try {
                    val result = LocalArabicOcr.recognizeDetailed(this, bitmap)
                    val text = result.text.take(MAX_OCR_TEXT_CHARS)
                    latestOcrText = text
                    latestOcrWords = result.words.take(MAX_OCR_WORDS)
                    latestOcrCapturedAt = SystemClock.elapsedRealtime()
                    val markers = LocalUiLearningStore.extractSafeLabels(text)
                    if (markers.isNotEmpty()) {
                        latestSafeUiMarkers = (latestSafeUiMarkers + markers).distinct().sorted()
                        LocalUiLearningStore.observe(this, latestSafeUiMarkers, allowRapidUpdates = true)
                    }
                    latestOcrSummary = "OCR عربي/إنجليزي محلي: ${text.length} محرفاً و${result.words.size} كلمة مع إحداثياتها؛ لم تُحفظ النصوص أو المعرّفات المقروءة."
                    val snapshot = YaahlanUiBridge.inspect(this)
                    val understanding = HybridUiUnderstanding.local(snapshot, text)
                    latestScreenKind = understanding.screen
                    latestSuggestedAction = understanding.suggestedAction
                    latestSuggestedTargetLabel = understanding.targetLabel
                    latestUnderstandingConfidence = understanding.confidence
                    latestTargetBounds = if (understanding.suggestedAction != "none" &&
                        understanding.targetLabel.isNotBlank()
                    ) {
                        val target = snapshot.elements.firstOrNull { element ->
                            element.clickable && element.enabled &&
                                (YaahlanUiBridge.matchesLabel(element.text, understanding.targetLabel) ||
                                    YaahlanUiBridge.matchesLabel(element.description, understanding.targetLabel))
                        }
                        val width = resources.displayMetrics.widthPixels.toFloat()
                        val height = resources.displayMetrics.heightPixels.toFloat()
                        if (target != null && width > 0f && height > 0f &&
                            target.left >= 0 && target.top >= 0 && target.right <= width &&
                            target.bottom <= height && target.right > target.left && target.bottom > target.top
                        ) android.graphics.RectF(
                            target.left / width, target.top / height,
                            target.right / width, target.bottom / height
                        ) else null
                    } else null
                    latestUiSummary = if (understanding.confidence >= 0.85) {
                        "فهم محلي عربي/إنجليزي: ${understanding.screen} — ${understanding.reason}"
                    } else latestUiSummary
                } catch (error: Exception) {
                    latestOcrSummary = "تعذر إكمال OCR العربي المحلي: ${error.javaClass.simpleName}."
                } finally {
                    bitmap.recycle()
                    captureInProgress.set(false)
                }
            }
        } catch (_: Exception) {
            bitmap.recycle()
            latestOcrSummary = "تعذر تشغيل عامل OCR المحلي."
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
        ocrExecutor.shutdownNow()
        LocalArabicOcr.close()
        super.onDestroy()
    }

    companion object {
        private const val TARGET_PACKAGE = "com.immomo.biz.yaahlan"
        private const val EVENT_THROTTLE_MS = 400L
        private const val SCREENSHOT_COOLDOWN_MS = 2_500L
        private const val OCR_TEXT_MAX_AGE_MS = 6_000L
        private const val MAX_OCR_TEXT_CHARS = 8_000
        private const val MAX_OCR_WORDS = 500
        private const val MAX_TREE_DEPTH = 24
        private const val MAX_TREE_NODES = 500
        private val WHITESPACE = Regex("\\s+")

        // Observed navigation labels; persistent tabs may appear on multiple screens.
        private val NAVIGATION_MARKERS = listOf("أنا", "محفظتي", "المساعد")
        private val SAFE_UI_MARKERS = setOf(
            "أنا", "محفظتي", "المساعد", "معرّف التحويل", "عدد الماسات", "تحويل",
            "تخطي", "شراء", "عرض", "إلغاء", "إغلاق", "موافق", "تم", "التالي",
            "رجوع", "رصيد", "مهمة", "مكافأة", "يومية", "السبت", "الأحد",
            "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "إكمال",
            "استلام", "هدية", "تأكيد", "إعلان"
        )

        @Volatile private var latestUiFingerprint: String = ""
        @Volatile var latestSafeUiMarkers: List<String> = emptyList()
        @Volatile var latestSnapshotAt: Long = 0L
        @Volatile var activeInstance: YaahlanAccessibilityService? = null
            private set
        @Volatile var isRunning = false
            private set
        @Volatile var latestUiSummary = "لم يتم فحص واجهة ياهلا شات بعد."
        @Volatile var latestScreenKind = "unknown"
        @Volatile var latestSuggestedAction = "none"
        @Volatile var latestSuggestedTargetLabel = ""
        @Volatile var latestUnderstandingConfidence = 0.0
        @Volatile var latestTargetBounds: android.graphics.RectF? = null
        @Volatile var latestOcrText: String = ""
        @Volatile var latestOcrWords: List<LocalOcrWord> = emptyList()
        @Volatile var latestOcrCapturedAt: Long = 0L
        @Volatile var latestOcrSummary = "لم يبدأ فحص OCR العربي المحلي."
    }
}

