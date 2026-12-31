package net.ibnalarabstore.yaahlanagent

import android.content.Intent
import android.os.Bundle
import android.graphics.Rect
import android.graphics.Path
import android.graphics.RectF
import android.accessibilityservice.GestureDescription
import android.view.accessibility.AccessibilityNodeInfo

data class AgentUiSnapshot(
    val packageName: String?,
    val texts: List<String>,
    val fields: List<String>,
    val merchantBalance: Long?,
    val isTransferScreen: Boolean,
    val elements: List<AgentUiElement> = emptyList(),
    val historyGroups: List<List<String>> = emptyList()
)

data class AgentUiElement(
    val text: String, val description: String, val className: String,
    val clickable: Boolean, val enabled: Boolean,
    val left: Int, val top: Int, val right: Int, val bottom: Int
)

object YaahlanUiBridge {
    private const val PACKAGE = "com.immomo.biz.yaahlan"
    private const val MAX_DEPTH = 24
    private const val MAX_NODES = 500

    fun launch(service: YaahlanAccessibilityService): Boolean {
        val intent = service.packageManager.getLaunchIntentForPackage(PACKAGE) ?: return false
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        return try { service.startActivity(intent); true } catch (_: Exception) { false }
    }

    fun inspect(service: YaahlanAccessibilityService): AgentUiSnapshot {
        val root = service.rootInActiveWindow
            ?: return AgentUiSnapshot(null, emptyList(), emptyList(), null, false)
        val texts = mutableListOf<String>()
        val fields = mutableListOf<String>()
        val elements = mutableListOf<AgentUiElement>()
        val historyGroups = mutableListOf<List<String>>()
        val packageName = root.packageName?.toString()
        val screenWidth = service.resources.displayMetrics.widthPixels
        val screenHeight = service.resources.displayMetrics.heightPixels
        try {
            collect(root, texts, fields, elements, historyGroups, 0,
                screenWidth, screenHeight, intArrayOf(0))
        } finally { root.recycle() }
        val freshOcrText = YaahlanAccessibilityService.latestOcrText.takeIf {
            YaahlanAccessibilityService.latestOcrPackageName == packageName &&
                YaahlanAccessibilityService.latestOcrCapturedAt > 0L &&
                android.os.SystemClock.elapsedRealtime() - YaahlanAccessibilityService.latestOcrCapturedAt in
                0..YaahlanAccessibilityService.OCR_TEXT_MAX_AGE_MS
        }.orEmpty()
        val allTexts = (texts + freshOcrText).filter { it.isNotBlank() }.distinct()
        val balance = parseBalance(allTexts)
        val normalizedTexts = allTexts.map(::normalizeArabicLabel)
        // Detect the transfer form from its essential structure only.
        // Optional controls (alias lookup / merchant balance labels) may be omitted
        // from Accessibility on some Yaahlan builds even while the form is visible.
        // Balance remains a separate mandatory preflight in PhoneOrderExecutionCoordinator.
        val ready = packageName == PACKAGE &&
            normalizedTexts.any { it.contains("معرفالتحويل") } &&
            normalizedTexts.any { it.contains("عددالماسات") } &&
            normalizedTexts.any { it == "تحويل" || it.startsWith("تحويل") } &&
            fields.size == 2
        return AgentUiSnapshot(packageName, allTexts, fields, balance, ready, elements, historyGroups)
    }

    fun matchesLabel(candidate: String, label: String): Boolean =
        normalizeArabicLabel(candidate) == normalizeArabicLabel(label)

    fun clickLabel(service: YaahlanAccessibilityService, label: String): Boolean {
        val root = service.rootInActiveWindow ?: return false
        val clicked = try {
            if (root.packageName?.toString() != PACKAGE) false else clickNode(root, label, 0)
        } finally { root.recycle() }
        if (clicked) return true
        val currentMarkers = YaahlanAccessibilityService.latestSafeUiMarkers
        if (currentMarkers.none { matchesLabel(it, label) }) return false
        val learnedBounds = VideoLearningArchive.findStableTapBounds(service, currentMarkers, label) ?: return false
        return clickNormalizedBounds(service, learnedBounds)
    }

    fun clickNormalizedBounds(service: YaahlanAccessibilityService, bounds: RectF): Boolean {
        val root = service.rootInActiveWindow ?: return false
        val isTarget = try { root.packageName?.toString() == PACKAGE } finally { root.recycle() }
        if (!isTarget) return false
        val width = service.resources.displayMetrics.widthPixels
        val height = service.resources.displayMetrics.heightPixels
        if (bounds.left < 0f || bounds.top < 0f || bounds.right > 1f || bounds.bottom > 1f ||
            bounds.width() !in 0.005f..0.55f || bounds.height() !in 0.005f..0.55f) return false
        val x = ((bounds.left + bounds.right) / 2f * width).coerceIn(1f, (width - 2).toFloat())
        val y = ((bounds.top + bounds.bottom) / 2f * height).coerceIn(1f, (height - 2).toFloat())
        val path = Path().apply { moveTo(x, y) }
        val gesture = GestureDescription.Builder()
            .addStroke(GestureDescription.StrokeDescription(path, 0, 80)).build()
        return service.dispatchGesture(gesture, null, null)
    }

    fun setField(service: YaahlanAccessibilityService, index: Int, value: String): Boolean {
        if (index !in 0..1) return false
        val root = service.rootInActiveWindow ?: return false
        return try {
            if (root.packageName?.toString() != PACKAGE) false
            else setFieldNode(root, index, value, intArrayOf(0), 0)
        } finally { root.recycle() }
    }

    fun clearFields(service: YaahlanAccessibilityService): Boolean =
        setField(service, 1, "") && setField(service, 0, "")

    fun back(service: YaahlanAccessibilityService): Boolean =
        service.performGlobalAction(android.accessibilityservice.AccessibilityService.GLOBAL_ACTION_BACK)

    private fun collect(
        node: AccessibilityNodeInfo,
        texts: MutableList<String>,
        fields: MutableList<String>,
        elements: MutableList<AgentUiElement>,
        historyGroups: MutableList<List<String>>,
        depth: Int,
        screenWidth: Int,
        screenHeight: Int,
        visitedNodes: IntArray
    ): List<String> {
        if (depth > MAX_DEPTH || visitedNodes[0]++ >= MAX_NODES) return emptyList()
        val text = node.text?.toString()?.trim().orEmpty()
        val hint = if (android.os.Build.VERSION.SDK_INT >= 26)
            node.hintText?.toString()?.trim().orEmpty() else ""
        val description = listOf(node.contentDescription?.toString()?.trim().orEmpty(), hint)
            .filter { it.isNotEmpty() }.joinToString(" ")
        val ownTexts = listOf(text, description).filter { it.isNotEmpty() }.distinct()
        if (node.isVisibleToUser) texts.addAll(ownTexts)
        if (node.isVisibleToUser && node.className?.toString() == "android.widget.EditText") fields.add(text)
        val bounds = Rect()
        node.getBoundsInScreen(bounds)
        if (elements.size < 160 && node.isVisibleToUser &&
            (text.isNotEmpty() || description.isNotEmpty() || node.isClickable)) {
            elements.add(AgentUiElement(text.take(100), description.take(100),
                node.className?.toString()?.take(100).orEmpty(), node.isClickable, node.isEnabled,
                bounds.left, bounds.top, bounds.right, bounds.bottom))
        }
        val subtreeTexts = (if (node.isVisibleToUser) ownTexts else emptyList()).toMutableList()
        val nestedCandidateCount = historyGroups.size
        for (index in 0 until node.childCount) {
            if (visitedNodes[0] >= MAX_NODES) break
            val child = node.getChild(index) ?: continue
            try {
                subtreeTexts.addAll(collect(child, texts, fields, elements, historyGroups,
                    depth + 1, screenWidth, screenHeight, visitedNodes))
            } finally { child.recycle() }
        }
        if (node.isVisibleToUser && node.childCount > 0 && subtreeTexts.size >= 2 &&
            HistoryEvidenceMatcher.shouldCaptureRowContainer(
                HistoryEvidenceMatcher.isCandidateRowContainer(
                    node.className?.toString().orEmpty(),
                    bounds.left, bounds.top, bounds.right, bounds.bottom,
                    screenWidth, screenHeight
                ), historyGroups.size - nestedCandidateCount
            )
        ) {
            historyGroups.add(subtreeTexts.distinct())
        }
        return subtreeTexts
    }

    private fun clickNode(node: AccessibilityNodeInfo, label: String, depth: Int): Boolean {
        if (depth > MAX_DEPTH) return false
        val text = node.text?.toString()?.trim().orEmpty()
        val description = node.contentDescription?.toString()?.trim().orEmpty()
        val wanted = normalizeArabicLabel(label)
        val matches = normalizeArabicLabel(text) == wanted ||
            normalizeArabicLabel(description) == wanted
        if (node.isVisibleToUser && matches) {
            if (node.isClickable && node.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return true
            var parent = node.parent
            var parentDepth = 0
            while (parent != null && parentDepth++ < 5) {
                val next = parent.parent
                val clicked = parent.isVisibleToUser && parent.isClickable &&
                    parent.performAction(AccessibilityNodeInfo.ACTION_CLICK)
                parent.recycle()
                if (clicked) {
                    next?.recycle()
                    return true
                }
                parent = next
            }
        }
        for (i in 0 until node.childCount) {
            val child = node.getChild(i) ?: continue
            try { if (clickNode(child, label, depth + 1)) return true }
            finally { child.recycle() }
        }
        return false
    }

    private fun setFieldNode(node: AccessibilityNodeInfo, wanted: Int, value: String,
                             index: IntArray, depth: Int): Boolean {
        if (depth > MAX_DEPTH) return false
        if (node.className?.toString() == "android.widget.EditText" && index[0]++ == wanted) {
            node.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
            val args = Bundle().apply {
                putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, value)
            }
            return node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
        }
        for (i in 0 until node.childCount) {
            val child = node.getChild(i) ?: continue
            try { if (setFieldNode(child, wanted, value, index, depth + 1)) return true }
            finally { child.recycle() }
        }
        return false
    }

    // Normalize Arabic presentation variants so labels such as أنا / انا / أَنا
    // resolve to the same navigation target without fuzzy matching unrelated words.
    private fun normalizeArabicLabel(value: String): String = value
        .replace(Regex("[\\u064B-\\u065F\\u0670]"), "")
        .replace("ـ", "")
        .replace('أ', 'ا').replace('إ', 'ا').replace('آ', 'ا').replace('ٱ', 'ا')
        .replace('ى', 'ي')
        .replace("\u0645\u062D\u0641\u0638\u062A\u064A", "المحفظة")
        .replace(Regex("\\s+"), "")
        .trim()

    private fun parseBalance(texts: List<String>): Long? {
        val label = texts.indexOfFirst {
            normalizeArabicLabel(it).contains(normalizeArabicLabel("رصيد حساب التاجر"))
        }
        if (label < 0) return null
        val candidates = listOf(texts[label]) + texts.drop(label + 1).take(7)
        for (raw in candidates) {
            val match = Regex("[0-9٠-٩][0-9٠-٩.,٬٫]*").find(raw) ?: continue
            val mapped = match.value.map { c ->
                if (c in '٠'..'٩') ('0'.code + c.code - '٠'.code).toChar() else c
            }.joinToString("")
            val groups = mapped.split(Regex("[.,٬٫]"))
            if (groups.size > 1 && groups.drop(1).any { it.length != 3 }) continue
            val digits = mapped.filter { it in '0'..'9' }
            if (digits.isNotEmpty()) return digits.toLongOrNull()
        }
        return null
    }
}
