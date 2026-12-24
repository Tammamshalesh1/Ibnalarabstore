package net.ibnalarabstore.yaahlanagent

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.AccessibilityService.ScreenshotResult
import android.graphics.Bitmap
import android.os.Build
import android.os.SystemClock
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import java.util.concurrent.atomic.AtomicBoolean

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
