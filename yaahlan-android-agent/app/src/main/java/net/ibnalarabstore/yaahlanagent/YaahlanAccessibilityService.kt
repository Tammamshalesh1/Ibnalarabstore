package net.ibnalarabstore.yaahlanagent

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.AccessibilityService.ScreenshotResult
import android.graphics.Bitmap
import android.graphics.Rect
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
    // Arabic UI labels are verified through Accessibility text. ML Kit's bundled Latin
    // recognizer is supplementary for Latin IDs and digits, not Arabic-language OCR.
    private val recognizerDelegate = lazy {
        TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)
    }
    private val recognizer by recognizerDelegate
    private val captureInProgress = AtomicBoolean(false)
    private val cloudReasoningInProgress = AtomicBoolean(false)
    private val cloudExecutor = Executors.newSingleThreadExecutor()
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
        if (event?.packageName?.toString() != TARGET_PACKAGE) return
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
        val safeMarkers = labels.map { it.trim().replace(WHITESPACE, " ") }
            .filter { it in SAFE_UI_MARKERS }
            .distinct()
            .sorted()
        latestSafeUiMarkers = safeMarkers
        latestSnapshotAt = now
        LocalUiLearningStore.observe(this, safeMarkers)

        val isKnownTransferScreen = joined.contains("معرّف التحويل") &&
            joined.contains("عدد الماسات") && joined.contains("تحويل")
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
        val clickableProfileTab = snapshot.elements.any { element ->
            element.clickable &&
                (YaahlanUiBridge.matchesLabel(element.text, "أنا") ||
                    YaahlanUiBridge.matchesLabel(element.description, "أنا"))
        }
        val needsCloudReasoning = localUnderstanding.screen == "unknown" ||
            (localUnderstanding.screen == "home" && !clickableProfileTab)
        if (needsCloudReasoning &&
            now - lastCloudReasoningAt >= CLOUD_REASONING_COOLDOWN_MS &&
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
                    } catch (_: Exception) {
                        // Local understanding remains available while offline.
                    } finally { cloudReasoningInProgress.set(false) }
                }
            }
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
        callback: (ByteArray?, String?) -> Unit
    ) {
        if (!verifiedTransferSuccess || targetUserId.isBlank() || diamonds <= 0L ||
            !captureInProgress.compareAndSet(false, true)) {
            callback(null, "لا تتوفر شروط التقاط إثبات الشحن.")
            return
        }
        val evidence = try { collectProofEvidence(targetUserId, diamonds) }
        catch (_: Exception) { null }
        if (evidence == null) {
            captureInProgress.set(false)
            callback(null, "لم يظهر معرّف العميل والكمية المطلوبان معاً.")
            return
        }
        val currentEvidence = try { collectProofEvidence(targetUserId, diamonds) }
        catch (_: Exception) { null }
        if (currentEvidence == null) {
            captureInProgress.set(false)
            callback(null, "اختفت بيانات الإثبات من شاشة ياهلا قبل التقاط الصورة.")
            return
        }
        ScreenCaptureProvider.captureCrop(currentEvidence) { bytes, reason ->
            val stillVisible = try { collectProofEvidence(targetUserId, diamonds) != null }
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
            collectProofEvidence(targetUserId, diamonds)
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
                    val currentEvidence = try { collectProofEvidence(targetUserId, diamonds) }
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

    private fun collectProofEvidence(targetUserId: String, diamonds: Long): Rect? {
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

        // The normal Yaahlan result screen exposes only the target ID and quantity.
        // Match their exact values; do not require labels or an additional success banner.
        val idBounds = evidence.firstOrNull {
            normalizeProofText(it.first) == normalizedId
        }?.second ?: return null

        val quantityBounds = evidence.firstOrNull {
            normalizeProofText(it.first) == normalizedQuantity
        }?.second ?: return null

        return Rect(idBounds).apply { union(quantityBounds) }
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
     * Returns to the existing Yaahlan task through Android Recents.
     * This deliberately never launches a new activity or force-stops the app.
     */
    fun switchToYaahlanFromRecents(): Boolean {
        if (!performGlobalAction(GLOBAL_ACTION_RECENTS)) return false
        SystemClock.sleep(900L)
        val root = rootInActiveWindow ?: return false
        try {
            val appLabel = try {
                packageManager.getApplicationLabel(
                    packageManager.getApplicationInfo(TARGET_PACKAGE, 0)
                ).toString()
            } catch (_: Exception) { "Yaahlan" }
            val queries = listOf(appLabel, "Yaahlan", "ياهلان", "ياهلا", "يا أهلان")
                .map { it.trim() }.filter { it.isNotEmpty() }.distinct()
            for (query in queries) {
                val matches = try { root.findAccessibilityNodeInfosByText(query) } catch (_: Exception) { emptyList() }
                for (match in matches) {
                    var candidate: AccessibilityNodeInfo? = match
                    repeat(10) {
                        val current = candidate ?: return@repeat
                        if (current.isClickable && current.isEnabled &&
                            current.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return true
                        candidate = current.parent
                    }
                }
            }
        } finally {
            root.recycle()
        }
        return false
    }

    override fun onInterrupt() {
        latestUiSummary = "تم إيقاف خدمة مراقبة الشاشة."
    }

    override fun onDestroy() {
        isRunning = false
        if (activeInstance === this) activeInstance = null
        if (recognizerDelegate.isInitialized()) recognizer.close()
        cloudExecutor.shutdownNow()
        super.onDestroy()
    }

    companion object {
        private const val TARGET_PACKAGE = "com.immomo.biz.yaahlan"
        private const val EVENT_THROTTLE_MS = 400L
        private const val SCREENSHOT_COOLDOWN_MS = 10_000L
        private const val CLOUD_REASONING_COOLDOWN_MS = 15_000L
        private const val CLOUD_RESULT_MAX_AGE_MS = 15_000L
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
        @Volatile var latestOcrSummary = "لم يبدأ فحص OCR المحلي."
    }
}

