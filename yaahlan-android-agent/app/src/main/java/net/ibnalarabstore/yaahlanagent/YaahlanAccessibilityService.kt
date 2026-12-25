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
    @Volatile private var cloudUnavailableUntil = 0L
    private val cloudExecutor = Executors.newSingleThreadExecutor()
    private var lastCloudReasoningAt = 0L

    private var lastEventAt = 0L
    private var lastCaptureAt = 0L

    override fun onServiceConnected() {
        super.¶»§q«^