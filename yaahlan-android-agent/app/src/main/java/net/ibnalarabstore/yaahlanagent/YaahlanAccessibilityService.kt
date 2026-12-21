package net.ibnalarabstore.yaahlanagent

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.AccessibilityService.ScreenshotResult
import android.graphics.Bitmap
import android.os.Build
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import java.util.concurrent.atomic.AtomicBoolean

class YaahlanAccessibilityService : AccessibilityService() {
    // Arabic UI labels are verified through Accessibility text. ML Kit's bundled Latin
    // recognizer is supplementary for Latin IDs and digits, not Arabic-language OCR.
    private val recognizer by lazy { TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS) }
    private val captureInProgress = AtomicBoolean(false)

    override fun onServiceConnected() { super.onServiceConnected(); isRunning = true }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (event?.packageName?.toString() != TARGET_PACKAGE) return
        val root = rootInActiveWindow ?: return
        val labels = mutableListOf<String>()
        collectVisibleText(root, labels, 0)
        val joined = labels.joinToString(" | ")
        latestUiSummary = if (joined.contains("معرّف التحويل") && joined.contains("عدد الماسات") && joined.contains("تحويل"))
            "تم التعرف على شاشة تحويل ياأهلان من شجرة الوصول. لا يتم الضغط أو إرسال أي شيء."
        else "تطبيق ياأهلان ظاهر؛ الشاشة الحالية ليست شاشة التحويل المعروفة."
        if (Build.VERSION.SDK_INT >= 30 && latestUiSummary.startsWith("تم التعرف")) captureForLocalOcr()
    }

    private fun collectVisibleText(node: AccessibilityNodeInfo, out: MutableList<String>, depth: Int) {
        if (depth > 24 || out.size > 500) return
        node.text?.toString()?.takeIf { it.isNotBlank() }?.let(out::add)
        node.contentDescription?.toString()?.takeIf { it.isNotBlank() }?.let(out::add)
        for (i in 0 until node.childCount) node.getChild(i)?.let { child ->
            collectVisibleText(child, out, depth + 1)
            child.recycle()
        }
    }

    private fun captureForLocalOcr() {
        if (!captureInProgress.compareAndSet(false, true)) return
        try {
            takeScreenshot(0, mainExecutor, object : TakeScreenshotCallback {
                override fun onSuccess(result: ScreenshotResult) {
                    val buffer = result.hardwareBuffer
                    val bitmap = Bitmap.wrapHardwareBuffer(buffer, result.colorSpace)
                    buffer.close()
                    if (bitmap == null) { captureInProgress.set(false); return }
                    recognizer.process(InputImage.fromBitmap(bitmap, 0))
                        .addOnSuccessListener { recognized ->
                            latestOcrSummary = "OCR محلي مساعد: تمت قراءة " + recognized.text.length +
                                " محرفاً لاتينياً/رقمياً. تسميات الشاشة العربية تؤخذ من Accessibility."
                        }
                        .addOnFailureListener { latestOcrSummary = "تعذر إكمال OCR المحلي المساعد." }
                        .addOnCompleteListener { bitmap.recycle(); captureInProgress.set(false) }
                }
                override fun onFailure(errorCode: Int) {
                    latestOcrSummary = "تعذر التقاط الشاشة للفحص المحلي (رمز " + errorCode + ")."
                    captureInProgress.set(false)
                }
            })
        } catch (_: Exception) { captureInProgress.set(false) }
    }

    override fun onInterrupt() { latestUiSummary = "تم إيقاف خدمة مراقبة الشاشة." }
    override fun onDestroy() { isRunning = false; recognizer.close(); super.onDestroy() }

    companion object {
        private const val TARGET_PACKAGE = "com.immomo.biz.yaahlan"
        @Volatile var isRunning = false
            private set
        @Volatile var latestUiSummary = "لم يتم فحص واجهة ياأهلان بعد."
        @Volatile var latestOcrSummary = "لم يبدأ فحص OCR المحلي."
    }
}
