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

class YaahlanAccessibilityService : AccessibilityService() {
    // Arabic UI labels are verified through Accessibility text. ML Kit's bundled Latin
    // recognizer is supplementary for Latin IDs and digits, not Arabic-language OCR.
    private val recognizerDelegate = lazy {
        TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)
    }
    private val recognizer by recognizerDelegate
    private val captureInProgress = AtomicBoolean(false)

    private var lastEventAt = 0L
    private var lastCaptureAt = 0L

    override fun onServiceConnected() {
        super.onServiceConnected()
        isRunning = true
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

        latestUiSummary = when {
            isKnownTransferScreen ->
                "تم التعرف على شاشة تحويل ياهلا شات من شجرة الوصول. وضع الفحص فقط؛ لا يتم الضغط أو إرسال أي شيء."
            learnedCategory != null ->
                "واجهة تعلّمها المستخدم: «$learnedCategory». التعرف محلي فقط ولا ينفذ أي إجراء."
            else -> describeNavigationEvidence(labels)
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
     * Captures a proof image only when the visible Yaahlan result screen contains an explicit
     * success message plus the exact requested user ID and diamond quantity. The crop is limited
     * to those three visible pieces of evidence and is returned in memory only.
     */
    fun captureSuccessfulTransferProof(
        targetUserId: String,
        diamonds: Long,
        callback: (ByteArray?, String?) -> Unit
    ) {
        if (Build.VERSION.SDK_INT < 30) {
            callback(null, "يلزم Android 11 أو أحدث لالتقاط إثبات الشاشة.")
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
            callback(null, "لم تظهر رسالة نجاح ومعرّف العميل والكمية معاً؛ لم تُرسل صورة.")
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
                    try {
                        val crop = Rect(evidence)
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
        val evidence = mutableListOf<Pair<String, Rect>>()
        try {
            collectProofNodes(root, evidence, 0)
        } finally {
            root.recycle()
        }
        val normalizedId = normalizeProofText(targetUserId)
        val normalizedQuantity = normalizeProofText(diamonds.toString())
        // Require an explicit user-ID label as well as the exact requested value.
        // The label and value may be exposed as one Accessibility node or as separate nodes.
        val combinedIdBounds = evidence.firstOrNull {
            val text = normalizeProofText(it.first)
            text.contains(normalizedId) &&
                (text.contains("userid") || text.contains("معرف") || text.contains("ايدي"))
        }?.second
        val separateIdLabel = evidence.firstOrNull {
            val text = normalizeProofText(it.first)
            text == "userid" || text.contains("معرف") || text.contains("ايدي")
        }?.second
        val separateIdValue = evidence.firstOrNull {
            normalizeProofText(it.first) == normalizedId
        }?.second
        val idBounds = combinedIdBounds ?: run {
            if (separateIdLabel == null || separateIdValue == null) return null
            val verticalTolerance = maxOf(
                (48 * resources.displayMetrics.density).toInt(),
                maxOf(separateIdLabel.height(), separateIdValue.height()) * 2
            )
            if (kotlin.math.abs(separateIdLabel.centerY() - separateIdValue.centerY()) >
                verticalTolerance
            ) return null
            Rect(separateIdLabel).apply { union(separateIdValue) }
        }
        val quantityBounds = evidence.firstOrNull {
            val text = normalizeProofText(it.first)
            val exactNumber = Regex("(?<![0-9])" + Regex.escape(normalizedQuantity) + "(?![0-9])")
                .containsMatchIn(text)
            exactNumber && (text.contains("diamond") || text.contains("ماسة") ||
                text.contains("ماسات") || text.contains("الماس"))
        }?.second ?: return null
        val successBounds = evidence.firstOrNull {
            val text = it.first.lowercase()
            listOf("تم الشحن بنجاح", "تم التحويل", "تم الإرسال", "اكتمل التحويل", "success", "successful")
                .any { phrase -> text.contains(phrase) }
        }?.second ?: return null
        val combined = Rect(idBounds)
        combined.union(quantityBounds)
        combined.union(successBounds)
        return combined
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

    override fun onInterrupt() {
        latestUiSummary = "تم إيقاف خدمة مراقبة الشاشة."
    }

    override fun onDestroy() {
        isRunning = false
        if (recognizerDelegate.isInitialized()) recognizer.close()
        super.onDestroy()
    }

    companion object {
        private const val TARGET_PACKAGE = "com.immomo.biz.yaahlan"
        private const val EVENT_THROTTLE_MS = 400L
        private const val SCREENSHOT_COOLDOWN_MS = 10_000L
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

        @Volatile var latestSafeUiMarkers: List<String> = emptyList()
        @Volatile var latestSnapshotAt: Long = 0L
        @Volatile var isRunning = false
            private set
        @Volatile var latestUiSummary = "لم يتم فحص واجهة ياهلا شات بعد."
        @Volatile var latestOcrSummary = "لم يبدأ فحص OCR المحلي."
    }
}
