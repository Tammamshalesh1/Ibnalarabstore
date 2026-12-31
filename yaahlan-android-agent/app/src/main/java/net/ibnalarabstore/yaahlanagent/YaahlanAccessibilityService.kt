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
import java.util.concurrent.Executors
import java.io.ByteArrayOutputStream

class YaahlanAccessibilityService : AccessibilityService() {
    private val captureInProgress = AtomicBoolean(false)
    private val ocrCaptureInProgress = AtomicBoolean(false)
    private val ocrExecutor = Executors.newSingleThreadExecutor()

    private var lastEventAt = 0L
    private var lastCaptureAt = 0L

    override fun onServiceConnected() {
        super.onServiceConnected()
        isRunning = true
        activeInstance = this
        latestUiSummary = "خدمة المراقبة متصلة؛ بانتظار ظهور تطبيق ياهلا شات."
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        val currentEvent = event ?: return
        val foregroundPackage = currentEvent.packageName?.toString().orEmpty()
        latestForegroundPackage = foregroundPackage
        if (currentEvent.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) {
            SelfLearningMemory.recordForegroundChange(this, foregroundPackage)
        }
        // Outside Yaahlan, observe only Android's resolved HOME package during an
        // explicitly user-started recording. Launcher text is hashed for layout matching;
        // no raw app labels or unrelated application content are persisted.
        if (foregroundPackage != TARGET_PACKAGE) {
            val homeIntent = android.content.Intent(android.content.Intent.ACTION_MAIN)
                .addCategory(android.content.Intent.CATEGORY_HOME)
            val homePackage = try {
                packageManager.resolveActivity(homeIntent, android.content.pm.PackageManager.MATCH_DEFAULT_ONLY)
                    ?.activityInfo?.packageName
            } catch (_: Exception) { null }
            if (!homePackage.isNullOrBlank() && foregroundPackage == homePackage &&
                VideoLearningArchive.isRecordingSessionActive(this)
            ) {
                val root = rootInActiveWindow
                try {
                    if (root?.packageName?.toString() == homePackage) {
                        val currentLayout = launcherLayoutFingerprint(root)
                        val previousLayout = latestLauncherLayoutFingerprint
                        val appDrawerVisible = isLauncherAppDrawer(root)
                        // Verify the prior transition before a later icon click can replace the pending action.
                        try {
                            VideoLearningArchive.recordLauncherScreenObservation(
                                this, currentEvent.eventType, homePackage, currentLayout, appDrawerVisible
                            )
                        } catch (_: Exception) { }
                        if (currentEvent.eventType == AccessibilityEvent.TYPE_VIEW_CLICKED) {
                            try { VideoLearningArchive.recordLauncherClick(this, currentEvent, homePackage) } catch (_: Exception) { }
                        }
                        if (currentEvent.eventType == AccessibilityEvent.TYPE_VIEW_SCROLLED &&
                            previousLayout.isNotBlank() && previousLayout != currentLayout
                        ) {
                            try {
                                VideoLearningArchive.recordLauncherScroll(this, currentEvent, homePackage, previousLayout)
                            } catch (_: Exception) { }
                            // The same scroll event is also the result evidence for the just-recorded scroll action.
                            try {
                                VideoLearningArchive.recordLauncherScreenObservation(
                                    this, currentEvent.eventType, homePackage, currentLayout, appDrawerVisible
                                )
                            } catch (_: Exception) { }
                        }
                        latestLauncherPackage = homePackage
                        latestLauncherLayoutFingerprint = currentLayout
                        latestLauncherSnapshotAt = SystemClock.elapsedRealtime()
                    }
                } finally {
                    try { root?.recycle() } catch (_: Exception) { }
                }
            } else if (foregroundPackage != latestLauncherPackage) {
                latestLauncherPackage = ""
                latestLauncherLayoutFingerprint = ""
                latestLauncherSnapshotAt = 0L
            }
            return
        }
        latestLauncherPackage = ""
        latestLauncherLayoutFingerprint = ""
        latestLauncherSnapshotAt = 0L
        if (currentEvent.eventType == AccessibilityEvent.TYPE_VIEW_CLICKED) {
            try { VideoLearningArchive.recordClick(this, currentEvent) } catch (_: Exception) { }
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

        val safeMarkers = labels.mapNotNull { raw ->
            val normalized = raw.trim().replace(WHITESPACE, " ")
            when {
                ArabicUiText.normalize(normalized) == ArabicUiText.normalize("محفظتي") -> "المحفظة"
                else -> SAFE_UI_MARKERS.firstOrNull {
                    ArabicUiText.normalize(it) == ArabicUiText.normalize(normalized)
                }
            }
        }.distinct().sorted()
        latestSafeUiMarkers = safeMarkers
        latestSnapshotAt = now
        LocalUiLearningStore.observe(this, safeMarkers)

        val learnedCategory = LocalUiLearningStore.categoryForCurrentScreen(this, safeMarkers)
        val rawSnapshot = YaahlanUiBridge.inspect(this)
        val rawFingerprint = rawSnapshot.texts.take(100).joinToString("|") + "||" +
            rawSnapshot.elements.take(160).joinToString("|") {
                "${it.text}:${it.description}:${it.clickable}:${it.enabled}:${it.left},${it.top},${it.right},${it.bottom}"
            }
        if (rawFingerprint != latestAccessibilityFingerprint) {
            latestAccessibilityFingerprint = rawFingerprint
            latestOcrMarkers = emptyList()
            latestOcrAt = 0L
        }
        val ocrAge = now - latestOcrAt
        val ocrMarkers = if (ocrAge in 0..OCR_MARKER_MAX_AGE_MS) latestOcrMarkers else emptyList()
        val snapshot = rawSnapshot.copy(texts = (rawSnapshot.texts + ocrMarkers).distinct())
        val snapshotFingerprint = rawFingerprint + "||OCR:" + ocrMarkers.joinToString("|")
        if (snapshotFingerprint != latestUiFingerprint) {
            latestUiFingerprint = snapshotFingerprint
            latestSuggestedAction = "none"
            latestSuggestedTargetLabel = ""
            latestUnderstandingConfidence = 0.0
            latestTargetBounds = null
        }
        latestLayoutFingerprint = snapshotFingerprint
        try { VideoLearningArchive.recordScreenObservation(this, currentEvent.eventType, safeMarkers) } catch (_: Exception) { }
        val localUnderstanding = HybridUiUnderstanding.local(snapshot)
        latestScreenKind = localUnderstanding.screen
        latestSuggestedAction = if (localUnderstanding.confidence >= 0.90) {
            localUnderstanding.suggestedAction
        } else "none"
        latestSuggestedTargetLabel = if (latestSuggestedAction == "none") "" else localUnderstanding.targetLabel
        latestUnderstandingConfidence = localUnderstanding.confidence
        latestTargetBounds = if (latestSuggestedAction != "none" && latestSuggestedTargetLabel.isNotBlank()) {
            val aliases = when (latestSuggestedTargetLabel) {
                "محفظتي" -> listOf("محفظتي", "المحفظة")
                else -> listOf(latestSuggestedTargetLabel)
            }
            val target = snapshot.elements.firstOrNull { element ->
                element.clickable && element.enabled &&
                    listOf(element.text, element.description).any { candidate ->
                        candidate.isNotBlank() && aliases.any { YaahlanUiBridge.matchesLabel(candidate, it) }
                    }
            }
            val width = resources.displayMetrics.widthPixels.toFloat()
            val height = resources.displayMetrics.heightPixels.toFloat()
            if (target != null && width > 0f && height > 0f &&
                target.left >= 0 && target.top >= 0 &&
                target.right <= width && target.bottom <= height &&
                target.right > target.left && target.bottom > target.top
            ) android.graphics.RectF(
                target.left / width, target.top / height,
                target.right / width, target.bottom / height
            ) else null
        } else null
        SelfLearningMemory.observe(this, AdaptiveUiRecovery.screenKind(snapshot), safeMarkers)
        latestUiSummary = when {
            localUnderstanding.confidence >= 0.85 ->
                "فهم محلي على الهاتف: ${localUnderstanding.screen} — ${localUnderstanding.reason}"
            learnedCategory != null ->
                "واجهة مطابقة محلياً لتصنيف سبق أن علّمه المستخدم: «$learnedCategory»."
            else -> describeNavigationEvidence(labels)
        }
        if (LocalUiLearningStore.matchesVideoObservedPattern(this, safeMarkers)) {
            latestUiSummary += " — تطابق مع نمط واجهة محفوظ من فيديو تعليم محلي."
        }

        // Arabic OCR supplements Accessibility when the current UI tree is sparse or
        // inconclusive. The screenshot and recognized text remain in memory only.
        if (Build.VERSION.SDK_INT >= 30 &&
            (safeMarkers.size < 3 || localUnderstanding.confidence < 0.85) &&
            now - lastCaptureAt >= SCREENSHOT_COOLDOWN_MS
        ) {
            lastCaptureAt = now
            captureForLocalOcr()
        }
    }

    /**
     * Fingerprints only the resolved launcher's visible node structure. Text is hashed, never
     * persisted, so installed-app labels and other launcher content are not copied into memory.
     */
    private fun launcherLayoutFingerprint(root: AccessibilityNodeInfo): String {
        val parts = mutableListOf<String>()
        fun visit(node: AccessibilityNodeInfo, depth: Int) {
            if (depth > 20 || parts.size >= 500) return
            val bounds = Rect()
            try { node.getBoundsInScreen(bounds) } catch (_: Exception) { }
            val rawText = if (node.isClickable) {
                listOfNotNull(
                    node.text?.toString()?.takeIf { it.isNotBlank() },
                    node.contentDescription?.toString()?.takeIf { it.isNotBlank() }
                ).joinToString("|")
            } else ""
            val textHash = if (rawText.isBlank()) "" else
                LearnedNavigationPolicy.signature(listOf(rawText))
            parts += listOf(
                node.className?.toString().orEmpty(),
                node.isVisibleToUser.toString(),
                node.isClickable.toString(),
                node.isEnabled.toString(),
                node.isScrollable.toString(),
                node.childCount.toString(),
                bounds.left.toString(), bounds.top.toString(),
                bounds.right.toString(), bounds.bottom.toString(),
                textHash
            ).joinToString(":")
            for (index in 0 until node.childCount) {
                val child = try { node.getChild(index) } catch (_: Exception) { null } ?: continue
                try { visit(child, depth + 1) } finally { try { child.recycle() } catch (_: Exception) { } }
            }
        }
        visit(root, 0)
        return LearnedNavigationPolicy.signature(listOf(root.packageName?.toString().orEmpty()) + parts)
    }

    private fun launcherScreenKey(packageName: String, layoutKey: String): String =
        LearnedNavigationPolicy.signature(listOf("ANDROID_LAUNCHER", packageName, layoutKey))

    private fun executeLearnedLauncherNavigation(
        root: AccessibilityNodeInfo,
        launcherPackage: String,
        currentLayoutKey: String
    ): Boolean? {
        val decision = VideoLearningArchive.findLearnedLauncherNavigationTarget(
            this, launcherPackage, currentLayoutKey, latestLauncherSnapshotAt
        ) ?: return null
        if (root.packageName?.toString() != launcherPackage ||
            decision.packageName != launcherPackage ||
            decision.sourceLayoutKey != currentLayoutKey
        ) return false
        if (decision.actionType == "launcher_open_drawer") {
            val expectedLabel = TrainingRecordSanitizer.safeLauncherDrawerLabel(decision.expectedText)
                ?: run { LocalSkillMemory.recordAttempt(this, decision, false); return false }
            val learnedBounds = decision.bounds
                ?: run { LocalSkillMemory.recordAttempt(this, decision, false); return false }
            fun matchesBounds(node: AccessibilityNodeInfo): Boolean {
                val rect = Rect()
                try { node.getBoundsInScreen(rect) } catch (_: Exception) { return false }
                val width = resources.displayMetrics.widthPixels.toFloat()
                val height = resources.displayMetrics.heightPixels.toFloat()
                if (rect.isEmpty || width <= 0f || height <= 0f) return false
                val centerX = (rect.exactCenterX() / width).toDouble()
                val centerY = (rect.exactCenterY() / height).toDouble()
                val nodeWidth = (rect.width() / width).toDouble()
                val nodeHeight = (rect.height() / height).toDouble()
                val learnedCenterX = (learnedBounds.left + learnedBounds.right) / 2.0
                val learnedCenterY = (learnedBounds.top + learnedBounds.bottom) / 2.0
                val learnedWidth = learnedBounds.right - learnedBounds.left
                val learnedHeight = learnedBounds.bottom - learnedBounds.top
                return kotlin.math.abs(centerX - learnedCenterX) <= 0.035 &&
                    kotlin.math.abs(centerY - learnedCenterY) <= 0.035 &&
                    kotlin.math.abs(nodeWidth - learnedWidth) <= 0.06 &&
                    kotlin.math.abs(nodeHeight - learnedHeight) <= 0.06
            }
            fun clickDrawerButton(node: AccessibilityNodeInfo, depth: Int): Boolean {
                if (depth > 20) return false
                if (node.isVisibleToUser && node.isEnabled && node.isClickable &&
                    node.className?.toString() == decision.elementClassName
                ) {
                    val labels = listOfNotNull(
                        node.text?.toString()?.takeIf { it.isNotBlank() },
                        node.contentDescription?.toString()?.takeIf { it.isNotBlank() }
                    )
                    val exactLabel = labels.any {
                        TrainingRecordSanitizer.safeLauncherDrawerLabel(it) == expectedLabel
                    }
                    if (exactLabel && matchesBounds(node) &&
                        node.performAction(AccessibilityNodeInfo.ACTION_CLICK)
                    ) return true
                }
                for (index in 0 until node.childCount) {
                    val child = try { node.getChild(index) } catch (_: Exception) { null } ?: continue
                    val found = try { clickDrawerButton(child, depth + 1) }
                        finally { try { child.recycle() } catch (_: Exception) { } }
                    if (found) return true
                }
                return false
            }
            if (!clickDrawerButton(root, 0)) {
                LocalSkillMemory.recordAttempt(this, decision, false)
                return false
            }
            SystemClock.sleep(650L)
            val after = rootInActiveWindow ?: run {
                LocalSkillMemory.recordAttempt(this, decision, false)
                return false
            }
            val verified = try {
                if (after.packageName?.toString() != launcherPackage || !isLauncherAppDrawer(after)) false
                else {
                    val nextLayout = launcherLayoutFingerprint(after)
                    launcherScreenKey(launcherPackage, nextLayout) == decision.expectedResultScreenKey &&
                        nextLayout == decision.expectedResultLayoutKey
                }
            } finally { try { after.recycle() } catch (_: Exception) { } }
            LocalSkillMemory.recordAttempt(this, decision, verified)
            return verified
        }
        fun findScrollable(node: AccessibilityNodeInfo, depth: Int): Boolean {
            if (depth > 20) return false
            val action = when (decision.actionType) {
                "launcher_scroll_forward" -> AccessibilityNodeInfo.ACTION_SCROLL_FORWARD
                "launcher_scroll_backward" -> AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD
                "launcher_scroll_left" -> AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_LEFT.id
                "launcher_scroll_right" -> AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_RIGHT.id
                "launcher_page_left" -> if (android.os.Build.VERSION.SDK_INT >= 29)
                    AccessibilityNodeInfo.AccessibilityAction.ACTION_PAGE_LEFT.id else return false
                "launcher_page_right" -> if (android.os.Build.VERSION.SDK_INT >= 29)
                    AccessibilityNodeInfo.AccessibilityAction.ACTION_PAGE_RIGHT.id else return false
                else -> return false
            }
            if (node.isVisibleToUser && node.isEnabled &&
                node.className?.toString() == decision.elementClassName &&
                node.actionList.any { it.id == action } &&
                (decision.actionType !in setOf("launcher_scroll_forward", "launcher_scroll_backward") || node.isScrollable)
            ) {
                val learnedBounds = decision.bounds
                val rect = Rect()
                try { node.getBoundsInScreen(rect) } catch (_: Exception) { }
                val width = resources.displayMetrics.widthPixels.toFloat()
                val height = resources.displayMetrics.heightPixels.toFloat()
                if (learnedBounds != null && width > 0f && height > 0f && !rect.isEmpty) {
                    val centerX = (rect.exactCenterX() / width).toDouble()
                    val centerY = (rect.exactCenterY() / height).toDouble()
                    val nodeWidth = (rect.width() / width).toDouble()
                    val nodeHeight = (rect.height() / height).toDouble()
                    val learnedCenterX = (learnedBounds.left + learnedBounds.right) / 2.0
                    val learnedCenterY = (learnedBounds.top + learnedBounds.bottom) / 2.0
                    val learnedWidth = learnedBounds.right - learnedBounds.left
                    val learnedHeight = learnedBounds.bottom - learnedBounds.top
                    val sameContainer = kotlin.math.abs(centerX - learnedCenterX) <= 0.035 &&
                        kotlin.math.abs(centerY - learnedCenterY) <= 0.035 &&
                        kotlin.math.abs(nodeWidth - learnedWidth) <= 0.06 &&
                        kotlin.math.abs(nodeHeight - learnedHeight) <= 0.06
                    if (sameContainer) {
                        if (node.performAction(action)) return true
                    }
                }
            }
            for (index in 0 until node.childCount) {
                val child = try { node.getChild(index) } catch (_: Exception) { null } ?: continue
                val found = try { findScrollable(child, depth + 1) }
                    finally { try { child.recycle() } catch (_: Exception) { } }
                if (found) return true
            }
            return false
        }
        if (!findScrollable(root, 0)) {
            LocalSkillMemory.recordAttempt(this, decision, false)
            return false
        }
        SystemClock.sleep(650L)
        val after = rootInActiveWindow ?: run {
            LocalSkillMemory.recordAttempt(this, decision, false)
            return false
        }
        val verified = try {
            if (after.packageName?.toString() != launcherPackage) false
            else {
                val nextLayout = launcherLayoutFingerprint(after)
                launcherScreenKey(launcherPackage, nextLayout) == decision.expectedResultScreenKey &&
                    nextLayout == decision.expectedResultLayoutKey
            }
        } finally { try { after.recycle() } catch (_: Exception) { } }
        LocalSkillMemory.recordAttempt(this, decision, verified)
        return verified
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

    private fun collectProofEvidence(
        targetUserId: String,
        diamonds: Long,
        expectedTimestamp: String
    ): Rect? {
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
        val matched = groups.firstOrNull { group ->
            HistoryEvidenceMatcher.findExactTimestampGroup(
                listOf(group.first), targetUserId, diamonds, expectedTimestamp
            ) == 0
        } ?: return null
        return Rect(matched.second)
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
                ),
                output.size - nestedCandidateCount
            )
        ) {
            // Child rows are retained first; parent containers cannot combine sibling transactions.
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

    @android.annotation.TargetApi(30)
    private fun captureForLocalOcr() {
        if (captureInProgress.get() || !ocrCaptureInProgress.compareAndSet(false, true)) return
        val sourceFingerprint = latestUiFingerprint
        try {
            takeScreenshot(0, mainExecutor, object : TakeScreenshotCallback {
                override fun onSuccess(result: ScreenshotResult) {
                    val buffer = result.hardwareBuffer
                    // Copy while the HardwareBuffer is still open. The wrapped bitmap is
                    // hardware-backed and must not outlive its source buffer; OCR runs later
                    // on a worker thread and therefore receives an owned software bitmap.
                    val bitmap = try {
                        val hardwareBitmap = Bitmap.wrapHardwareBuffer(buffer, result.colorSpace)
                        try {
                            hardwareBitmap?.copy(Bitmap.Config.ARGB_8888, true)
                        } finally {
                            hardwareBitmap?.recycle()
                        }
                    } catch (_: Exception) {
                        null
                    } finally {
                        buffer.close()
                    }
                    if (bitmap == null) {
                        latestOcrSummary = "تعذر تجهيز لقطة الشاشة للفحص العربي المحلي."
                        ocrCaptureInProgress.set(false)
                        return
                    }
                    try {
                        ocrExecutor.execute {
                            val markers = try {
                                val recognizedText = ArabicOcrEngine.recognize(this@YaahlanAccessibilityService, bitmap)
                                ArabicUiText.extractKnownMarkers(recognizedText, SAFE_UI_MARKERS)
                            } catch (error: Exception) {
                                emptyList()
                            } finally {
                                bitmap.recycle()
                            }
                            mainExecutor.execute {
                                if (activeInstance === this@YaahlanAccessibilityService &&
                                    latestUiFingerprint == sourceFingerprint &&
                                    SystemClock.elapsedRealtime() - latestSnapshotAt in 0..OCR_MARKER_MAX_AGE_MS
                                ) {
                                    latestOcrMarkers = markers
                                    latestOcrAt = SystemClock.elapsedRealtime()
                                    latestOcrSummary = if (markers.isEmpty()) {
                                        "اكتمل OCR العربي محلياً؛ لم تُطابق القراءة أي تسمية واجهة معتمدة."
                                    } else {
                                        "OCR عربي محلي: تم التعرف على " + markers.size +
                                            " علامة واجهة: " + markers.joinToString("، ")
                                    }
                                } else {
                                    latestOcrSummary = "أُهملت نتيجة OCR لأن الشاشة تغيّرت أثناء التحليل."
                                }
                                ocrCaptureInProgress.set(false)
                            }
                        }
                    } catch (_: Exception) {
                        bitmap.recycle()
                        latestOcrSummary = "تعذر جدولة OCR العربي المحلي."
                        ocrCaptureInProgress.set(false)
                    }
                }

                override fun onFailure(errorCode: Int) {
                    latestOcrSummary = "تعذر التقاط الشاشة للفحص العربي المحلي (رمز " + errorCode + ")."
                    ocrCaptureInProgress.set(false)
                }
            })
        } catch (_: Exception) {
            latestOcrSummary = "تعذر بدء OCR العربي المحلي للشاشة."
            ocrCaptureInProgress.set(false)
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
                        val candidate = matches[index]
                        val exact = candidate.text?.toString()?.let {
                            YaahlanUiBridge.matchesLabel(it, query)
                        } == true || candidate.contentDescription?.toString()?.let {
                            YaahlanUiBridge.matchesLabel(it, query)
                        } == true
                        if (exact && clickRecentsMatchAndRecycle(candidate)) {
                            for (remaining in index + 1 until matches.size) {
                                try { matches[remaining].recycle() } catch (_: Exception) { }
                            }
                            found = true
                            break
                        } else if (!exact) {
                            try { candidate.recycle() } catch (_: Exception) { }
                        } else {
                            // The helper owns and recycles exact candidates it attempts to click.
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


    /** Find and launch Yaahlan from the launcher, swiping pages only on the home screen. */
    fun launchYaahlanFromHome(): Boolean {
        if (!performGlobalAction(GLOBAL_ACTION_HOME)) return false
        SystemClock.sleep(900L)
        val appLabel = try {
            packageManager.getApplicationLabel(packageManager.getApplicationInfo(TARGET_PACKAGE, 0)).toString()
        } catch (_: Exception) { "Yaahlan" }
        val queries = listOf(appLabel, "Yaahlan", "yaahlan", "YAAHLAN", "ياهلان", "ياهلا", "يا أهلان")
            .map { it.trim() }.filter { it.isNotEmpty() }.distinct()
        val homeIntent = android.content.Intent(android.content.Intent.ACTION_MAIN)
            .addCategory(android.content.Intent.CATEGORY_HOME)
        val homePackage = try {
            packageManager.resolveActivity(homeIntent, android.content.pm.PackageManager.MATCH_DEFAULT_ONLY)
                ?.activityInfo?.packageName
        } catch (_: Exception) { null } ?: return false
        repeat(7) { page ->
            val root = rootInActiveWindow ?: return false
            var found = false
            try {
                if (root.packageName?.toString() == TARGET_PACKAGE) return true
                // Swipes and icon clicks are permitted only when the active accessibility
                // root belongs to Android's resolved home launcher.
                if (root.packageName?.toString() != homePackage) return false
                for (query in queries) {
                    val matches = try { root.findAccessibilityNodeInfosByText(query) }
                        catch (_: Exception) { emptyList() }
                    for (index in matches.indices) {
                        val candidate = matches[index]
                        val exact = candidate.text?.toString()?.let { YaahlanUiBridge.matchesLabel(it, query) } == true ||
                            candidate.contentDescription?.toString()?.let { YaahlanUiBridge.matchesLabel(it, query) } == true
                        if (exact && clickRecentsMatchAndRecycle(candidate)) {
                            for (remaining in index + 1 until matches.size) {
                                try { matches[remaining].recycle() } catch (_: Exception) { }
                            }
                            found = true
                            break
                        }
                    }
                    if (found) break
                }
                if (!found && page < 6) {
                    val currentLayout = launcherLayoutFingerprint(root)
                    latestLauncherPackage = homePackage
                    latestLauncherLayoutFingerprint = currentLayout
                    latestLauncherSnapshotAt = SystemClock.elapsedRealtime()
                    val learnedScroll = executeLearnedLauncherNavigation(root, homePackage, currentLayout)
                    when (learnedScroll) {
                        null -> {
                            // Do not guess a swipe direction on an unfamiliar Home page.
                            // The existing coordinator may use its package launch fallback,
                            // while a human-recorded launcher skill is learned for future runs.
                            if (!isLauncherAppDrawer(root) || !scrollLauncherContainerForward(root)) return false
                        }
                        true -> Unit
                        false -> return false
                    }
                }
            } finally {
                try { root.recycle() } catch (_: Exception) { }
            }
            if (found) {
                repeat(12) {
                    SystemClock.sleep(350L)
                    val active = rootInActiveWindow
                    val activePackage = active?.packageName?.toString()
                    try { active?.recycle() } catch (_: Exception) { }
                    if (activePackage == TARGET_PACKAGE) return true
                }
                return false
            }
            if (page < 6) SystemClock.sleep(450L)
        }
        return false
    }

    /** Treat a scrollable collection as an app drawer only when its class and child structure support that interpretation. */
    private fun isLauncherAppDrawer(root: AccessibilityNodeInfo): Boolean {
        fun hasAppCollection(node: AccessibilityNodeInfo, depth: Int): Boolean {
            if (depth > 20) return false
            val className = node.className?.toString().orEmpty()
            if (node.isVisibleToUser && node.isEnabled && node.isScrollable) {
                var clickableCount = 0
                fun countClickable(current: AccessibilityNodeInfo, childDepth: Int) {
                    if (childDepth > 12 || clickableCount >= 8) return
                    if (current.isVisibleToUser && current.isEnabled && current.isClickable) clickableCount++
                    for (index in 0 until current.childCount) {
                        val child = try { current.getChild(index) } catch (_: Exception) { null } ?: continue
                        try { countClickable(child, childDepth + 1) }
                        finally { try { child.recycle() } catch (_: Exception) { } }
                    }
                }
                countClickable(node, 0)
                if (LauncherCollectionPolicy.isAppDrawerCollection(className, node.isScrollable, clickableCount)) return true
            }
            for (index in 0 until node.childCount) {
                val child = try { node.getChild(index) } catch (_: Exception) { null } ?: continue
                val found = try { hasAppCollection(child, depth + 1) }
                    finally { try { child.recycle() } catch (_: Exception) { } }
                if (found) return true
            }
            return false
        }
        val collectionVisible = hasAppCollection(root, 0)
        return HybridUiUnderstanding.launcher(
            root.packageName?.toString().orEmpty(),
            isResolvedHomePackage = true,
            appDrawerVisible = collectionVisible
        ).screen == "app_drawer"
    }

    /** Use the launcher's own scrollable container when present; no coordinate guess is needed. */
    private fun scrollLauncherContainerForward(root: AccessibilityNodeInfo): Boolean {
        var best: AccessibilityNodeInfo? = null
        var bestArea = 0L
        fun clickableDescendants(node: AccessibilityNodeInfo, depth: Int): Int {
            if (depth > 12) return 0
            var count = if (node.isVisibleToUser && node.isEnabled && node.isClickable) 1 else 0
            for (index in 0 until node.childCount) {
                if (count >= 8) break
                val child = try { node.getChild(index) } catch (_: Exception) { null } ?: continue
                count += try { clickableDescendants(child, depth + 1) }
                    finally { try { child.recycle() } catch (_: Exception) { } }
            }
            return count
        }
        fun visit(node: AccessibilityNodeInfo, depth: Int) {
            if (depth > 20) return
            val className = node.className?.toString().orEmpty()
            if (node.isVisibleToUser && node.isEnabled && node.isScrollable &&
                node.actionList.any { it.id == AccessibilityNodeInfo.ACTION_SCROLL_FORWARD } &&
                LauncherCollectionPolicy.isAppDrawerCollection(
                    className, node.isScrollable, clickableDescendants(node, 0)
                )
            ) {
                val bounds = Rect()
                try { node.getBoundsInScreen(bounds) } catch (_: Exception) { }
                val area = bounds.width().toLong() * bounds.height().toLong()
                if (!bounds.isEmpty && area > bestArea) {
                    try { best?.recycle() } catch (_: Exception) { }
                    best = try { AccessibilityNodeInfo.obtain(node) } catch (_: Exception) { null }
                    bestArea = area
                }
            }
            for (index in 0 until node.childCount) {
                val child = try { node.getChild(index) } catch (_: Exception) { null } ?: continue
                try { visit(child, depth + 1) } finally { try { child.recycle() } catch (_: Exception) { } }
            }
        }
        visit(root, 0)
        val target = best ?: return false
        val beforePackage = root.packageName?.toString().orEmpty()
        val beforeLayout = launcherLayoutFingerprint(root)
        val accepted = try {
            target.isVisibleToUser && target.isEnabled &&
                target.actionList.any { it.id == AccessibilityNodeInfo.ACTION_SCROLL_FORWARD } &&
                target.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD)
        } catch (_: Exception) {
            false
        } finally {
            try { target.recycle() } catch (_: Exception) { }
        }
        if (!accepted || beforePackage.isBlank()) return false
        SystemClock.sleep(650L)
        val after = rootInActiveWindow ?: return false
        return try {
            after.packageName?.toString() == beforePackage &&
                launcherLayoutFingerprint(after) != beforeLayout
        } finally {
            try { after.recycle() } catch (_: Exception) { }
        }
    }

    override fun onInterrupt() {
        latestUiSummary = "تم إيقاف خدمة مراقبة الشاشة."
    }

    override fun onDestroy() {
        isRunning = false
        if (activeInstance === this) activeInstance = null
        ocrExecutor.shutdownNow()
        ArabicOcrEngine.close()
        super.onDestroy()
    }

    companion object {
        private const val TARGET_PACKAGE = "com.immomo.biz.yaahlan"
        private const val EVENT_THROTTLE_MS = 400L
        private const val SCREENSHOT_COOLDOWN_MS = 10_000L
        private const val OCR_MARKER_MAX_AGE_MS = 8_000L
        private const val MAX_TREE_DEPTH = 24
        private const val MAX_TREE_NODES = 500
        private val WHITESPACE = Regex("\\s+")

        // Observed navigation labels; persistent tabs may appear on multiple screens.
        private val NAVIGATION_MARKERS = listOf("أنا", "المحفظة", "المساعد")
        private val SAFE_UI_MARKERS = setOf(
            "أنا", "المحفظة", "المساعد", "معرّف التحويل", "عدد الماسات", "تحويل",
            "تخطي", "شراء", "عرض", "إلغاء", "إغلاق", "موافق", "تم", "التالي",
            "رجوع", "رصيد", "الرصيد", "رصيد حساب التاجر", "الرصيد الحالي", "مهمة", "مكافأة", "يومية", "السبت", "الأحد",
            "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "إكمال",
            "استلام", "هدية", "تأكيد", "إعلان", "الملف الشخصي", "تعديل الملف",
            "الإعدادات الشخصية", "إعدادات", "الإعدادات", "سجل المعاملات",
            "المعاملات", "شحن", "تفاصيل الماسات", "المحادثة", "الدعم",
            "المساعدة", "إرسال", "الألعاب", "ألعاب", "المجموعات", "الدردشات",
            "المحادثات", "المستوى", "المتابعون", "الأصدقاء", "بحث", "استعلام",
            "الحصول على الاسم المستعار", "اسم المستخدم", "معرّف المستخدم",
            "المستخدم غير موجود", "تم بنجاح", "الغرف", "الرسائل", "تصغير",
            "مغادرة الغرفة", "الغرفة", "الروم", "غرفة صوتية", "المنشورات", "منشور", "بوستات", "إعلان ممول", "إغلاق الإعلان"
        )

        @Volatile var latestForegroundPackage: String = ""
        @Volatile private var latestUiFingerprint: String = ""
        @Volatile private var latestAccessibilityFingerprint: String = ""
        @Volatile var latestLayoutFingerprint: String = ""
        @Volatile var latestSafeUiMarkers: List<String> = emptyList()
        @Volatile var latestSnapshotAt: Long = 0L
        @Volatile var latestLauncherPackage: String = ""
        @Volatile var latestLauncherLayoutFingerprint: String = ""
        @Volatile var latestLauncherSnapshotAt: Long = 0L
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
        @Volatile var latestOcrSummary = "لم يبدأ فحص OCR العربي المحلي."
        @Volatile var latestOcrMarkers: List<String> = emptyList()
        @Volatile var latestOcrAt: Long = 0L
    }
}

