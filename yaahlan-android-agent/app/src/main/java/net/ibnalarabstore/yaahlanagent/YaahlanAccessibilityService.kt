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
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import java.util.concurrent.atomic.AtomicBoolean
import java.io.ByteArrayOutputStream
import java.util.concurrent.Executors

class YaahlanAccessibilityService : AccessibilityService() {
    // Accessibility and bundled offline Arabic/English OCR provide local UI evidence.
    // ML Kit remains supplementary for Latin IDs and digits.
    private val recognizerDelegate = lazy {
        TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)
    }
    private val recognizer by recognizerDelegate
    private val captureInProgress = AtomicBoolean(false)
    private val cloudReasoningInProgress = AtomicBoolean(false)
    @Volatile private var cloudUnavailableUntil = 0L
    private val cloudExecutor = Executors.newSingleThreadExecutor()
    private val localOcrExecutor = Executors.newSingleThreadExecutor()
    private var lastCloudReasoningAt = 0L

    private var lastEventAt = 0L
    private var lastCaptureAt = 0L

    override fun onServiceConnected() {
        super.onServiceConnected()
        isRunning = true
        activeInstance = this
        latestUiSummary = "خدمة المراقبة متصلة؛ بانتظار ظهور تطبيق ياهلا شات."
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        val activeEvent = event ?: return
        if (activeEvent.packageName?.toString() != TARGET_PACKAGE) return
        if (activeEvent.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED ||
            activeEvent.eventType == AccessibilityEvent.TYPE_WINDOWS_CHANGED ||
            activeEvent.eventType == AccessibilityEvent.TYPE_VIEW_SCROLLED
        ) {
            latestOcrText = ""
            latestOcrWords = emptyList()
            latestOcrCapturedAt = 0L
            latestOcrPackageName = null
        }
        if (activeEvent.eventType == AccessibilityEvent.TYPE_VIEW_CLICKED) {
            try { VideoLearningArchive.recordClick(this, activeEvent) } catch (_: Exception) { }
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
            labels.map { raw -> raw.trim().replace(WHITESPACE, " ") }
                .filter { it in SAFE_UI_MARKERS } +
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
        latestUiSummary = when {
            localUnderstanding.confidence >= 0.85 ->
                "فهم محلي تلقائي: ${localUnderstanding.screen} — ${localUnderstanding.reason}"
            learnedCategory != null ->
                "واجهة مطابقة محلياً لتصنيف سبق أن علّمه المستخدم: «$learnedCategory»."
            else -> describeNavigationEvidence(labels)
        }
        if (LocalUiLearningStore.matchesVideoObservedPattern(this, safeMarkers)) {
            latestUiSummary += " — تطابق مع نمط واجهة محفوظ من فيديو تعليم محلي."
        }
        val clickableProfileTab = snapshot.elements.any { element ->
            element.clickable &&
                (YaahlanUiBridge.matchesLabel(element.text, "أنا") ||
                    YaahlanUiBridge.matchesLabel(element.description, "أنا"))
        }
        val clickableWalletTab = snapshot.elements.any { element ->
            element.clickable &&
                (YaahlanUiBridge.matchesLabel(element.text, "المحفظة") ||
                    YaahlanUiBridge.matchesLabel(element.text, "\u0645\u062D\u0641\u0638\u062A\u064A") ||
                    YaahlanUiBridge.matchesLabel(element.description, "المحفظة") ||
                    YaahlanUiBridge.matchesLabel(element.description, "\u0645\u062D\u0641\u0638\u062A\u064A"))
        }
        val clickableAssistantTab = snapshot.elements.any { element ->
            element.clickable &&
                (YaahlanUiBridge.matchesLabel(element.text, "المساعد") ||
                    YaahlanUiBridge.matchesLabel(element.description, "المساعد"))
        }
        val needsCloudReasoning = localUnderstanding.screen == "unknown" ||
            (localUnderstanding.screen == "home" && !clickableProfileTab) ||
            (localUnderstanding.screen == "profile" && !clickableWalletTab) ||
            (localUnderstanding.screen == "wallet" && !clickableAssistantTab)
        if (needsCloudReasoning &&
            now - lastCloudReasoningAt >= CLOUD_REASONING_COOLDOWN_MS &&
            now >= cloudUnavailableUntil &&
            AgentCredentialStore.load(this) != null &&
            cloudReasoningInProgress.compareAndSet(false, true)) {
            lastCloudReasoningAt = now
            captureForCloudUnderstanding { jpeg ->
                cloudExecutor.execute {
                    try {
                        val cloud = HybridUiUnderstanding.remote(this, snapshot, jpeg)
                        if (cloud != null && cloud.confidence >= 0.65 &&
                            latestUiFingerprint == snapshotFingerprint) {
                            latestScreenKind = cloud.screen
                            latestSuggestedAction = cloud.suggestedAction
                            latestSuggestedTargetLabel = cloud.targetLabel
                            latestUnderstandingConfidence = cloud.confidence
                            latestTargetBounds = cloud.targetBounds
                            latestUiSummary = "فهم اصطناعي سحابي: ${cloud.screen} (${(cloud.confidence * 100).toInt()}%) — ${cloud.reason}"
                        }
                    } catch (error: Exception) {
                        val status = (error as? CloudUiReasoningException)?.statusCode
                        val failedAt = System.currentTimeMillis()
                        cloudUnavailableUntil = failedAt + if (status == 503) 5 * 60_000L else 60_000L
                        latestUiSummary = if (status == 503) {
                            "الفهم السحابي غير مهيأ حالياً (503)؛ يستمر الوكيل بالفهم المحلي دون نقر تخميني."
                        } else {
                            "تعذر الوصول إلى الفهم السحابي مؤقتاً؛ يستمر الوكيل بالفهم المحلي."
                        }
                    } finally { cloudReasoningInProgress.set(false) }
                }
            }
        }

        // Screenshots and OCR remain on-device, rate-limited, and are not persisted.
        if ((Build.VERSION.SDK_INT >= 30 || ScreenCaptureProvider.isReady) &&
            now - lastCaptureAt >= SCREENSHOT_COOLDOWN_MS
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
        // The learned video region only narrows the search. Exact recipient, debit,
        // and timestamp evidence must still coexist in the same live accessibility row.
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
            output.add(subtreeTexts.distinct() to Rect(bounds))
        }
        return subtreeTexts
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

    private fun captureForCloudUnderstanding(callback: (ByteArray?) -> Unit) {
        if (Build.VERSION.SDK_INT < 30) {
            ScreenCaptureProvider.captureFullFrame(callback)
            return
        }
        try {
            takeScreenshot(0, mainExecutor, object : TakeScreenshotCallback {
                override fun onSuccess(result: ScreenshotResult) {
                    val buffer = result.hardwareBuffer
                    val bitmap = try { Bitmap.wrapHardwareBuffer(buffer, result.colorSpace) }
                    catch (_: Exception) { null } finally { buffer.close() }
                    if (bitmap == null) { callback(null); return }
                    try {
                        val width = minOf(480, bitmap.width)
                        val height = (bitmap.height * width.toFloat() / bitmap.width).toInt().coerceAtLeast(1)
                        val scaled = Bitmap.createScaledBitmap(bitmap, width, height, true)
                        try {
                            var quality = 48
                            var bytes: ByteArray
                            do {
                                val output = ByteArrayOutputStream()
                                scaled.compress(Bitmap.CompressFormat.JPEG, quality, output)
                                bytes = output.toByteArray()
                                quality -= 8
                            } while (bytes.size > 64 * 1024 && quality >= 16)
                            callback(bytes.takeIf { it.size in 100..(64 * 1024) })
                        } finally { scaled.recycle() }
                    } finally { bitmap.recycle() }
                }
                override fun onFailure(errorCode: Int) { callback(null) }
            })
        } catch (_: Exception) { callback(null) }
    }

    @android.annotation.TargetApi(30)
    private fun captureForLocalOcr() {
        if (!captureInProgress.compareAndSet(false, true)) return
        if (Build.VERSION.SDK_INT < 30) {
            if (!ScreenCaptureProvider.isReady) {
                latestOcrSummary = "يلزم تفعيل إذن تسجيل الشاشة للفحص المحلي على هذا الإصدار."
                captureInProgress.set(false)
                return
            }
            ScreenCaptureProvider.captureFullBitmap { bitmap ->
                if (bitmap == null) {
                    latestOcrSummary = "لم تصل لقطة شاشة حديثة للفحص المحلي."
                    captureInProgress.set(false)
                } else {
                    processCapturedBitmap(bitmap)
                }
            }
            return
        }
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
                    processCapturedBitmap(bitmap)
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

    private fun processCapturedBitmap(bitmap: Bitmap) {
        try {
            localOcrExecutor.execute {
                try {
                    val softwareBitmap = if (bitmap.config == Bitmap.Config.ARGB_8888 && bitmap.isMutable) {
                        bitmap
                    } else {
                        bitmap.copy(Bitmap.Config.ARGB_8888, false)
                            ?: throw IllegalStateException("تعذر تحويل لقطة الشاشة إلى صورة محلية قابلة للقراءة.")
                    }
                    val localResult = try {
                        LocalArabicOcr.recognizeDetailed(this@YaahlanAccessibilityService, softwareBitmap)
                    } finally {
                        if (softwareBitmap !== bitmap) softwareBitmap.recycle()
                    }
                    latestOcrText = localResult.text.take(MAX_OCR_TEXT_CHARS)
                    latestOcrWords = localResult.words.take(MAX_OCR_WORDS)
                    latestOcrCapturedAt = SystemClock.elapsedRealtime()
                    latestOcrPackageName = TARGET_PACKAGE
                    val learnedLabels = LocalUiLearningStore.extractSafeLabels(latestOcrText)
                    if (learnedLabels.isNotEmpty()) {
                        latestSafeUiMarkers = (latestSafeUiMarkers + learnedLabels).distinct().sorted()
                        LocalUiLearningStore.observe(
                            this@YaahlanAccessibilityService, latestSafeUiMarkers,
                            allowRapidUpdates = true
                        )
                    }
                    latestOcrSummary = "OCR عربي/إنجليزي محلي: تمت قراءة " +
                        localResult.text.length + " محرفاً و" + localResult.words.size + " كلمة."
                } catch (_: Exception) {
                    latestOcrSummary = "تعذر إكمال OCR العربي/الإنجليزي المحلي؛ بقيت قراءة Accessibility متاحة."
                }
                try {
                    recognizer.process(InputImage.fromBitmap(bitmap, 0))
                        .addOnSuccessListener { recognized ->
                            latestOcrSummary += " OCR مساعد إضافي: " + recognized.text.length + " محرفاً."
                        }
                        .addOnFailureListener {
                            latestOcrSummary += " تعذر OCR المساعد الإضافي."
                        }
                        .addOnCompleteListener {
                            bitmap.recycle()
                            captureInProgress.set(false)
                        }
                } catch (_: Exception) {
                    bitmap.recycle()
                    captureInProgress.set(false)
                }
            }
        } catch (_: Exception) {
            bitmap.recycle()
            captureInProgress.set(false)
        }
    }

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
        if (recognizerDelegate.isInitialized()) recognizer.close()
        cloudExecutor.shutdownNow()
        localOcrExecutor.shutdownNow()
        LocalArabicOcr.close()
        super.onDestroy()
    }

    companion object {
        private const val TARGET_PACKAGE = "com.immomo.biz.yaahlan"
        private const val EVENT_THROTTLE_MS = 400L
        private const val SCREENSHOT_COOLDOWN_MS = 10_000L
        private const val CLOUD_REASONING_COOLDOWN_MS = 15_000L
        private const val CLOUD_RESULT_MAX_AGE_MS = 15_000L
        const val OCR_TEXT_MAX_AGE_MS = 12_000L
        private const val MAX_OCR_TEXT_CHARS = 12_000
        private const val MAX_OCR_WORDS = 700
        private const val MAX_TREE_DEPTH = 24
        private const val MAX_TREE_NODES = 500
        private val WHITESPACE = Regex("\\s+")

        // Observed navigation labels; persistent tabs may appear on multiple screens.
        private val NAVIGATION_MARKERS = listOf("أنا", "المحفظة", "المساعد")
        private val SAFE_UI_MARKERS = setOf(
            "أنا", "المحفظة", "المساعد", "معرّف التحويل", "عدد الماسات", "تحويل",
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
        @Volatile var latestOcrPackageName: String? = null
        @Volatile var latestOcrSummary = "لم يبدأ فحص OCR المحلي."
    }
}

