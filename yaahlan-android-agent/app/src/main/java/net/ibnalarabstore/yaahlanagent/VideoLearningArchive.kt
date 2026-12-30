package net.ibnalarabstore.yaahlanagent

import android.content.Context
import android.provider.OpenableColumns
import android.net.Uri
import android.media.MediaMetadataRetriever
import android.graphics.Bitmap
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.graphics.Rect
import android.os.SystemClock
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.MessageDigest
import java.util.UUID
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean

/** Append-only private archive. Original videos and previous learning records are never overwritten. */
object VideoLearningArchive {
    private const val PREFS = "yaahlan_video_learning_archive"
    private const val KEY_RECORDS = "records"
    private val lock = Any()
    private val processing = AtomicBoolean(false)
    private const val MAX_CLICK_RESULT_WINDOW_MS = 10_000L

    fun beginRecordingSession(context: Context): String {
        val id = UUID.randomUUID().toString()
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putString("active_session", id).putLong("session_started", SystemClock.elapsedRealtime())
            .putString("actions_$id", "[]").apply()
        return id
    }

    fun isRecordingSessionActive(context: Context): Boolean =
        TrainingScreenRecordingService.isRecordingActive &&
            !context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .getString("active_session", null).isNullOrBlank()

    private fun launcherScreenKey(launcherPackage: String, layoutKey: String): String =
        LearnedNavigationPolicy.signature(listOf("ANDROID_LAUNCHER", launcherPackage, layoutKey))

    /** Record a real scroll event from the resolved Android launcher, never a guessed video gesture. */
    fun recordLauncherScroll(
        context: Context,
        event: AccessibilityEvent,
        launcherPackage: String,
        sourceLayoutKey: String
    ) {
        if (event.eventType != AccessibilityEvent.TYPE_VIEW_SCROLLED ||
            event.packageName?.toString() != launcherPackage ||
            sourceLayoutKey.isBlank() || !isRecordingSessionActive(context)
        ) return
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val session = prefs.getString("active_session", null) ?: return
        val source = try { event.source } catch (_: Exception) { null } ?: return
        try {
            if (!source.isVisibleToUser || !source.isEnabled) return
            val availableActions = source.actionList.map { it.id }.toSet()
            val actionType = if (android.os.Build.VERSION.SDK_INT >= 28) {
                val dx = event.scrollDeltaX
                val dy = event.scrollDeltaY
                when {
                    dx != 0 && kotlin.math.abs(dx) > kotlin.math.abs(dy) -> {
                        val right = dx > 0
                        val pageAction = if (android.os.Build.VERSION.SDK_INT >= 29) {
                            if (right) AccessibilityNodeInfo.AccessibilityAction.ACTION_PAGE_RIGHT.id
                            else AccessibilityNodeInfo.AccessibilityAction.ACTION_PAGE_LEFT.id
                        } else -1
                        val scrollAction = if (right)
                            AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_RIGHT.id
                        else AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_LEFT.id
                        when {
                            pageAction >= 0 && pageAction in availableActions ->
                                if (right) "launcher_page_right" else "launcher_page_left"
                            scrollAction in availableActions ->
                                if (right) "launcher_scroll_right" else "launcher_scroll_left"
                            else -> return
                        }
                    }
                    dy != 0 && kotlin.math.abs(dy) > kotlin.math.abs(dx) -> {
                        val forward = dy > 0
                        val action = if (forward) AccessibilityNodeInfo.ACTION_SCROLL_FORWARD
                            else AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD
                        if (!source.isScrollable || action !in availableActions) return
                        if (forward) "launcher_scroll_forward" else "launcher_scroll_backward"
                    }
                    else -> return
                }
            } else {
                // API < 28 does not expose reliable per-axis scroll deltas.
                // Do not infer a horizontal Home gesture from item indices.
                return
            }
            val className = source.className?.toString().orEmpty()
            if (className.isBlank()) return
            val bounds = Rect()
            try { source.getBoundsInScreen(bounds) } catch (_: Exception) { }
            val metrics = context.resources.displayMetrics
            if (bounds.isEmpty || metrics.widthPixels <= 0 || metrics.heightPixels <= 0) return
            val atMs = (SystemClock.elapsedRealtime() -
                prefs.getLong("session_started", SystemClock.elapsedRealtime())).coerceAtLeast(0L)
            val action = JSONObject().apply {
                put("label", actionType)
                put("elementText", actionType)
                put("elementDescription", "")
                put("actionType", actionType)
                put("elementClassName", className)
                put("elementClickable", false)
                put("elementEnabled", true)
                put("elementScrollable", source.isScrollable)
                put("packageName", launcherPackage)
                put("left", bounds.left.toDouble() / metrics.widthPixels)
                put("top", bounds.top.toDouble() / metrics.heightPixels)
                put("right", bounds.right.toDouble() / metrics.widthPixels)
                put("bottom", bounds.bottom.toDouble() / metrics.heightPixels)
                put("atMs", atMs)
                put("screenKey", launcherScreenKey(launcherPackage, sourceLayoutKey))
                put("layoutKey", sourceLayoutKey)
                put("screenMarkers", JSONArray(listOf("ANDROID_LAUNCHER", launcherPackage)))
                put("resultVerified", false)
                put("resultScreenKey", "")
                put("resultLayoutKey", "")
                put("resultScreenMarkers", JSONArray())
            }
            synchronized(lock) {
                val key = "actions_$session"
                val actions = JSONArray(prefs.getString(key, "[]") ?: "[]")
                val previous = actions.optJSONObject(actions.length() - 1)
                if (previous == null || previous.optString("actionType") != actionType ||
                    previous.optString("screenKey") != action.optString("screenKey")
                ) actions.put(action)
                prefs.edit().putString(key, actions.toString()).apply()
            }
        } finally {
            try { source.recycle() } catch (_: Exception) { }
        }
    }

    /** Verify a pending launcher action only after a fresh, different launcher layout appears. */
    fun recordLauncherScreenObservation(
        context: Context,
        eventType: Int,
        launcherPackage: String,
        resultLayoutKey: String,
        isAppDrawer: Boolean
    ) {
        if (resultLayoutKey.isBlank() || !isRecordingSessionActive(context)) return
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val session = prefs.getString("active_session", null) ?: return
        val resultKey = launcherScreenKey(launcherPackage, resultLayoutKey)
        synchronized(lock) {
            val key = "actions_$session"
            val actions = JSONArray(prefs.getString(key, "[]") ?: "[]")
            val latest = actions.optJSONObject(actions.length() - 1) ?: return
            val actionType = latest.optString("actionType")
            val eventCanVerify = when (actionType) {
                "launcher_scroll_forward", "launcher_scroll_backward",
                "launcher_scroll_left", "launcher_scroll_right",
                "launcher_page_left", "launcher_page_right" ->
                    eventType == AccessibilityEvent.TYPE_VIEW_SCROLLED
                "launcher_open_drawer" ->
                    isAppDrawer && eventType in setOf(
                        AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED,
                        AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED,
                        AccessibilityEvent.TYPE_VIEW_SCROLLED,
                        AccessibilityEvent.TYPE_VIEW_CLICKED
                    )
                else -> false
            }
            if (latest.optBoolean("resultVerified", false) ||
                latest.optString("packageName") != launcherPackage ||
                !eventCanVerify
            ) return
            val sourceKey = latest.optString("screenKey")
            val sourceLayoutKey = latest.optString("layoutKey")
            val sessionAgeMs = SystemClock.elapsedRealtime() -
                prefs.getLong("session_started", SystemClock.elapsedRealtime())
            val actionAtMs = latest.optLong("atMs", -1L)
            val resultWindowMs = if (actionType == "launcher_open_drawer") 2_500L else MAX_CLICK_RESULT_WINDOW_MS
            if (actionAtMs < 0L || sessionAgeMs < actionAtMs ||
                sessionAgeMs - actionAtMs > resultWindowMs ||
                sourceKey.isBlank() || sourceLayoutKey == resultLayoutKey ||
                sourceKey == resultKey
            ) return
            latest.put("resultScreenKey", resultKey)
            latest.put("resultLayoutKey", resultLayoutKey)
            latest.put("resultScreenMarkers", JSONArray(listOf("ANDROID_LAUNCHER", launcherPackage)))
            latest.put("resultVerified", true)
            latest.put("resultAtMs", sessionAgeMs)
            latest.put("resultEventType", eventType)
            prefs.edit().putString(key, actions.toString()).commit()
        }
    }

    internal fun findLearnedLauncherNavigationTarget(
        context: Context,
        launcherPackage: String,
        currentLayoutKey: String,
        snapshotAt: Long
    ): LearnedNavigationDecision? {
        if (launcherPackage.isBlank() || currentLayoutKey.isBlank()) return null
        val currentMarkers = listOf("ANDROID_LAUNCHER", launcherPackage, currentLayoutKey)
        // Prefer a directly observed App Drawer control over a generic scroll transition.
        val drawerButton = LocalSkillMemory.findNextNavigationSkill(
            context, currentMarkers, currentLayoutKey,
            setOf("launcher_open_drawer"), launcherPackage, snapshotAt
        )
        if (drawerButton != null) return drawerButton
        return LocalSkillMemory.findNextNavigationSkill(
            context, currentMarkers, currentLayoutKey,
            setOf(
                "launcher_scroll_forward", "launcher_scroll_backward",
                "launcher_scroll_left", "launcher_scroll_right",
                "launcher_page_left", "launcher_page_right"
            ),
            launcherPackage, snapshotAt
        )
    }

    fun recordClick(context: Context, event: AccessibilityEvent) {
        if (YaahlanAccessibilityService.latestForegroundPackage != "com.immomo.biz.yaahlan") return
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val session = prefs.getString("active_session", null) ?: return
        val source = try { event.source } catch (_: Exception) { null }
        val rawLabel = ((event.text?.joinToString(" ") ?: "").ifBlank { source?.text?.toString() ?: source?.contentDescription?.toString().orEmpty() })
            .trim().replace(Regex("\\s+"), " ")
        val label = TrainingRecordSanitizer.safeActionLabel(rawLabel)
        if (label == null) { try { source?.recycle() } catch (_: Exception) { }; return }
        val rect = Rect()
        val elementClassName = try { source?.className?.toString().orEmpty() } catch (_: Exception) { "" }
        val elementDescription = TrainingRecordSanitizer.safeDescription(
            try { source?.contentDescription?.toString().orEmpty() } catch (_: Exception) { "" }, label
        )
        val elementClickable = try { source?.isClickable ?: false } catch (_: Exception) { false }
        val elementEnabled = try { source?.isEnabled ?: false } catch (_: Exception) { false }
        try { source?.getBoundsInScreen(rect) } catch (_: Exception) { }
        try { source?.recycle() } catch (_: Exception) { }
        val metrics = context.resources.displayMetrics
        val markerAge = SystemClock.elapsedRealtime() - YaahlanAccessibilityService.latestSnapshotAt
        val screenMarkers = if (markerAge in 0..1_500L) YaahlanAccessibilityService.latestSafeUiMarkers.distinct().sorted() else emptyList()
        val action = JSONObject().apply {
            put("label", label)
            put("elementText", label)
            put("elementDescription", elementDescription)
            put("actionType", "click")
            put("elementClassName", elementClassName)
            put("elementClickable", elementClickable)
            put("elementEnabled", elementEnabled)
            put("packageName", event.packageName?.toString().orEmpty())
            put("atMs", (SystemClock.elapsedRealtime() - prefs.getLong("session_started", SystemClock.elapsedRealtime())).coerceAtLeast(0L))
            put("screenKey", screenSignature(screenMarkers))
            put("layoutKey", if (markerAge in 0..1_500L) YaahlanAccessibilityService.latestLayoutFingerprint else "")
            put("screenMarkers", JSONArray(screenMarkers))
            put("resultVerified", false)
            put("resultScreenKey", "")
            put("resultScreenMarkers", JSONArray())
            put("x", if (metrics.widthPixels > 0 && !rect.isEmpty) rect.centerX().toDouble() / metrics.widthPixels else -1.0)
            put("y", if (metrics.heightPixels > 0 && !rect.isEmpty) rect.centerY().toDouble() / metrics.heightPixels else -1.0)
            put("left", if (metrics.widthPixels > 0 && !rect.isEmpty) rect.left.toDouble() / metrics.widthPixels else -1.0)
            put("top", if (metrics.heightPixels > 0 && !rect.isEmpty) rect.top.toDouble() / metrics.heightPixels else -1.0)
            put("right", if (metrics.widthPixels > 0 && !rect.isEmpty) rect.right.toDouble() / metrics.widthPixels else -1.0)
            put("bottom", if (metrics.heightPixels > 0 && !rect.isEmpty) rect.bottom.toDouble() / metrics.heightPixels else -1.0)
        }
        synchronized(lock) {
            val key = "actions_$session"
            val actions = JSONArray(prefs.getString(key, "[]") ?: "[]")
            val previous = actions.optJSONObject(actions.length() - 1)
            if (previous == null ||
                previous.optString("label") != label ||
                previous.optString("screenKey") != action.optString("screenKey")
            ) actions.put(action)
            prefs.edit().putString(key, actions.toString()).apply()
        }
    }

    /** Record only exact allowlisted app-drawer controls or the Yaahlan icon on the resolved launcher. */
    fun recordLauncherClick(context: Context, event: AccessibilityEvent, launcherPackage: String) {
        if (!isRecordingSessionActive(context)) return
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val session = prefs.getString("active_session", null) ?: return
        val drawerSource = try { event.source } catch (_: Exception) { null }
        if (drawerSource != null) {
            val rawDrawerLabel = (
                drawerSource.text?.toString() ?: drawerSource.contentDescription?.toString().orEmpty()
            ).trim().replace(Regex("\\s+"), " ")
            val drawerLabel = TrainingRecordSanitizer.safeLauncherDrawerLabel(rawDrawerLabel)
            if (drawerLabel != null && drawerSource.isVisibleToUser &&
                drawerSource.isClickable && drawerSource.isEnabled
            ) {
                try {
                    val rect = Rect()
                    drawerSource.getBoundsInScreen(rect)
                    val metrics = context.resources.displayMetrics
                    val sourceLayoutKey = YaahlanAccessibilityService.latestLauncherLayoutFingerprint
                    if (!rect.isEmpty && sourceLayoutKey.isNotBlank() &&
                        metrics.widthPixels > 0 && metrics.heightPixels > 0
                    ) {
                        val action = JSONObject().apply {
                            put("label", "launcher_open_drawer")
                            put("elementText", drawerLabel)
                            put("elementDescription", TrainingRecordSanitizer.safeLauncherDrawerLabel(
                                drawerSource.contentDescription?.toString().orEmpty()
                            ) ?: "")
                            put("actionType", "launcher_open_drawer")
                            put("elementClassName", drawerSource.className?.toString().orEmpty())
                            put("elementClickable", true)
                            put("elementEnabled", true)
                            put("elementScrollable", false)
                            put("packageName", launcherPackage)
                            put("atMs", (SystemClock.elapsedRealtime() -
                                prefs.getLong("session_started", SystemClock.elapsedRealtime())).coerceAtLeast(0L))
                            put("screenKey", launcherScreenKey(launcherPackage, sourceLayoutKey))
                            put("layoutKey", sourceLayoutKey)
                            put("screenMarkers", JSONArray(listOf("ANDROID_LAUNCHER", launcherPackage)))
                            put("resultVerified", false)
                            put("resultScreenKey", "")
                            put("resultLayoutKey", "")
                            put("resultScreenMarkers", JSONArray())
                            put("left", rect.left.toDouble() / metrics.widthPixels)
                            put("top", rect.top.toDouble() / metrics.heightPixels)
                            put("right", rect.right.toDouble() / metrics.widthPixels)
                            put("bottom", rect.bottom.toDouble() / metrics.heightPixels)
                        }
                        synchronized(lock) {
                            val key = "actions_$session"
                            val actions = JSONArray(prefs.getString(key, "[]") ?: "[]")
                            val previous = actions.optJSONObject(actions.length() - 1)
                            if (previous == null ||
                                previous.optString("actionType") != "launcher_open_drawer" ||
                                previous.optString("screenKey") != action.optString("screenKey")
                            ) actions.put(action)
                            prefs.edit().putString(key, actions.toString()).apply()
                        }
                        return
                    }
                } finally {
                    try { drawerSource.recycle() } catch (_: Exception) { }
                }
            } else {
                try { drawerSource.recycle() } catch (_: Exception) { }
            }
        }
        val appLabel = try {
            context.packageManager.getApplicationLabel(
                context.packageManager.getApplicationInfo("com.immomo.biz.yaahlan", 0)
            ).toString()
        } catch (_: Exception) { "Yaahlan" }
        val acceptedLabels = listOf(appLabel, "Yaahlan", "ياهلان", "ياهلا", "يا أهلان")
        var current: android.view.accessibility.AccessibilityNodeInfo? =
            try { event.source } catch (_: Exception) { null } ?: return
        var labelMatched = false
        var clickableNode: android.view.accessibility.AccessibilityNodeInfo? = null
        try {
            for (depth in 0..7) {
                val node = current ?: break
                val nodeLabels = listOf(node.text?.toString().orEmpty(), node.contentDescription?.toString().orEmpty())
                    .filter { it.isNotBlank() }
                if (nodeLabels.any { raw -> acceptedLabels.any { YaahlanUiBridge.matchesLabel(raw, it) } }) {
                    labelMatched = true
                }
                if (labelMatched && node.isClickable && node.isEnabled) {
                    clickableNode = node
                    current = null
                    break
                }
                val parent = try { node.parent } catch (_: Exception) { null }
                try { node.recycle() } catch (_: Exception) { }
                current = parent
            }
            val target = clickableNode ?: return
            val rect = android.graphics.Rect()
            target.getBoundsInScreen(rect)
            val metrics = context.resources.displayMetrics
            if (!target.isEnabled || !target.isClickable || rect.isEmpty ||
                metrics.widthPixels <= 0 || metrics.heightPixels <= 0
            ) return
            val markers = listOf("ANDROID_HOME", launcherPackage, "YAAHLAN_ICON")
            val action = JSONObject().apply {
                put("label", "Yaahlan")
                put("elementText", "Yaahlan")
                put("elementDescription", "")
                put("actionType", "launch_app")
                put("elementClassName", target.className?.toString().orEmpty())
                put("elementClickable", true)
                put("elementEnabled", true)
                put("packageName", launcherPackage)
                put("atMs", (SystemClock.elapsedRealtime() -
                    prefs.getLong("session_started", SystemClock.elapsedRealtime())).coerceAtLeast(0L))
                put("screenKey", screenSignature(markers))
                put("layoutKey", screenSignature(markers + listOf(
                    (rect.left.toDouble() / metrics.widthPixels).toString(),
                    (rect.top.toDouble() / metrics.heightPixels).toString(),
                    (rect.right.toDouble() / metrics.widthPixels).toString(),
                    (rect.bottom.toDouble() / metrics.heightPixels).toString()
                )))
                put("screenMarkers", JSONArray(markers))
                put("resultVerified", false)
                put("resultScreenKey", "")
                put("resultScreenMarkers", JSONArray())
                put("x", rect.centerX().toDouble() / metrics.widthPixels)
                put("y", rect.centerY().toDouble() / metrics.heightPixels)
                put("left", rect.left.toDouble() / metrics.widthPixels)
                put("top", rect.top.toDouble() / metrics.heightPixels)
                put("right", rect.right.toDouble() / metrics.widthPixels)
                put("bottom", rect.bottom.toDouble() / metrics.heightPixels)
            }
            synchronized(lock) {
                val key = "actions_$session"
                val actions = JSONArray(prefs.getString(key, "[]") ?: "[]")
                actions.put(action)
                prefs.edit().putString(key, actions.toString()).apply()
            }
        } finally {
            try { clickableNode?.recycle() } catch (_: Exception) { }
            try { current?.recycle() } catch (_: Exception) { }
        }
    }

    /**
     * Attach the first subsequent, materially different UI state to the last click.
     * This turns a raw tap into a documented source -> action -> result transition.
     */
    fun recordScreenObservation(context: Context, eventType: Int, visibleMarkers: List<String>) {
        if (eventType !in setOf(
                AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED,
                AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED,
                AccessibilityEvent.TYPE_VIEW_SCROLLED,
                AccessibilityEvent.TYPE_VIEW_SELECTED
            ) || YaahlanAccessibilityService.latestForegroundPackage != "com.immomo.biz.yaahlan"
        ) return
        val markers = visibleMarkers.distinct().sorted()
        if (markers.size < 2) return
        val resultKey = screenSignature(markers)
        val resultLayoutKey = YaahlanAccessibilityService.latestLayoutFingerprint
        if (resultLayoutKey.isBlank()) return
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val session = prefs.getString("active_session", null) ?: return
        synchronized(lock) {
            val key = "actions_$session"
            val actions = JSONArray(prefs.getString(key, "[]") ?: "[]")
            val latest = actions.optJSONObject(actions.length() - 1) ?: return
            if (latest.optBoolean("resultVerified", false)) return
            val sourceKey = latest.optString("screenKey")
            val sourceLayoutKey = latest.optString("layoutKey")
            val sessionAgeMs = SystemClock.elapsedRealtime() -
                prefs.getLong("session_started", SystemClock.elapsedRealtime())
            val clickAtMs = latest.optLong("atMs", -1L)
            val resultAtMs = sessionAgeMs
            // A transition can verify only the immediately preceding click and only
            // within the bounded observation window. This prevents unrelated later
            // navigation from being attached to an old tap in the same recording.
            if (clickAtMs < 0L || resultAtMs < clickAtMs ||
                resultAtMs - clickAtMs > MAX_CLICK_RESULT_WINDOW_MS ||
                sourceKey.isBlank() || sourceKey == resultKey ||
                sourceLayoutKey.isBlank() || sourceLayoutKey == resultLayoutKey
            ) return
            latest.put("resultScreenKey", resultKey)
            latest.put("resultLayoutKey", resultLayoutKey)
            latest.put("resultScreenMarkers", JSONArray(markers))
            latest.put("resultVerified", true)
            latest.put("resultAtMs", resultAtMs)
            latest.put("resultEventType", eventType)
            prefs.edit().putString(key, actions.toString()).commit()
        }
    }

    /**
     * Returns a learned next navigation action only when two independent, analyzed
     * recordings agree for the exact current screen signature. Coordinates are optional:
     * label-based Accessibility clicks remain preferred whenever the label is visible.
     */
    internal fun findLearnedNavigationTarget(
        context: Context,
        currentMarkers: List<String>,
        allowedTargets: Set<String>
    ): LearnedNavigationDecision? =
        LocalSkillMemory.findNextNavigationSkill(
            context, currentMarkers, YaahlanAccessibilityService.latestLayoutFingerprint, allowedTargets
        )

    private fun screenSignature(markers: List<String>): String {
        if (markers.isEmpty()) return ""
        val bytes = MessageDigest.getInstance("SHA-256")
            .digest(markers.joinToString("|").toByteArray(Charsets.UTF_8))
        return bytes.joinToString("") { "%02x".format(it) }
    }

    fun registerRecordedFile(context: Context, file: File): String = register(context, file)

    fun cancelRecordingSession(context: Context) {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val session = prefs.getString("active_session", null) ?: return
        prefs.edit().remove("active_session").remove("session_started").remove("actions_$session").apply()
    }

    fun importUri(context: Context, uri: Uri): String {
        val resolver = context.contentResolver
        val mime = resolver.getType(uri).orEmpty()
        require(mime.isBlank() || mime.startsWith("video/", ignoreCase = true) || mime.startsWith("application/", ignoreCase = true)) {
            "الملف المحدد ليس فيديو (نوع الملف: ${mime.ifBlank { "غير معروف" }})"
        }
        val displayName = runCatching {
            resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
                if (cursor.moveToFirst()) cursor.getString(cursor.getColumnIndexOrThrow(OpenableColumns.DISPLAY_NAME)) else null
            }
        }.getOrNull().orEmpty().ifBlank { "video_${System.currentTimeMillis()}.mp4" }
        val safeName = displayName.substringAfterLast('/').substringAfterLast('\\')
            .replace(Regex("[^A-Za-z0-9._-]"), "_").take(80).ifBlank { "video.mp4" }
        val dir = File(context.filesDir, "learning-videos").apply { check(isDirectory || mkdirs()) { "تعذر إنشاء مجلد أرشيف الفيديو" } }
        val target = File(dir, "import_${System.currentTimeMillis()}_${UUID.randomUUID().toString().take(8)}_$safeName")
        val partial = File(dir, target.name + ".part")
        try {
            val input = resolver.openInputStream(uri) ?: throw IllegalStateException("تعذر فتح ملف الفيديو من منتقي Android")
            input.use { source -> partial.outputStream().buffered().use { output ->
                val buffer = ByteArray(128 * 1024)
                while (true) { val count = source.read(buffer); if (count < 0) break; output.write(buffer, 0, count) }
                output.flush()
            } }
            require(partial.isFile && partial.length() > 4096L) { "الملف المختار فارغ أو أصغر من أن يكون فيديو صالحاً" }
            check(partial.renameTo(target)) { "تعذر تثبيت نسخة الفيديو داخل أرشيف التطبيق" }
            val retriever = MediaMetadataRetriever()
            try {
                retriever.setDataSource(target.absolutePath)
                val duration = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L
                require(duration > 0L) { "تم نسخ الملف لكنه لا يحتوي مدة فيديو قابلة للقراءة" }
            } finally { retriever.release() }
            return register(context, target)
        } catch (error: Exception) {
            partial.delete(); target.delete(); throw error
        }
    }

    private fun register(context: Context, file: File): String = synchronized(lock) {
        require(file.exists() && file.length() > 0L) { "ملف الفيديو فارغ أو غير موجود" }
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().buffered().use { stream ->
            val buffer = ByteArray(64 * 1024)
            while (true) { val count = stream.read(buffer); if (count < 0) break; digest.update(buffer, 0, count) }
        }
        val hash = digest.digest().joinToString("") { "%02x".format(it) }
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val records = JSONArray(prefs.getString(KEY_RECORDS, "[]") ?: "[]")
        var duplicateOf = ""
        for (i in 0 until records.length()) {
            val existing = records.getJSONObject(i)
            if (existing.optString("sha256") == hash) { duplicateOf = existing.optString("id"); break }
        }
        val id = UUID.randomUUID().toString()
        val session = prefs.getString("active_session", "") ?: ""
        val actions = if (session.isNotEmpty()) JSONArray(prefs.getString("actions_$session", "[]") ?: "[]") else JSONArray()
        val item = JSONObject().apply {
            put("id", id); put("sha256", hash); put("file", file.absolutePath)
            put("createdAt", System.currentTimeMillis()); put("status", if (duplicateOf.isEmpty()) "pending" else "duplicate")
            put("duplicateOf", duplicateOf); put("sampledFrames", 0); put("learnedSnapshots", 0); put("sceneTransitions", 0)
            put("recordedActions", actions); put("recordingSession", session)
        }
        records.put(item)
        val editor = prefs.edit().putString(KEY_RECORDS, records.toString())
        if (session.isNotEmpty()) editor.remove("active_session").remove("session_started")
        editor.commit()
        id
    }

    fun describeRecord(context: Context, id: String): String {
        val records = JSONArray(context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_RECORDS, "[]") ?: "[]")
        for (i in 0 until records.length()) {
            val item = records.getJSONObject(i)
            if (item.optString("id") != id) continue
            val file = File(item.optString("file"))
            val bytes = if (file.exists()) file.length() else 0L
            val state = if (!file.isFile || file.length() <= 0L) "الملف غير موجود أو فارغ" else when (item.optString("status")) {
                "pending" -> "موجود ومحفوظ — بانتظار التحليل"
                "analyzed" -> when {
                    item.optInt("learnedSkills") > 0 -> "تم التحليل — مهارات تنقل موثقة: ${item.optInt("learnedSkills")}"
                    item.optInt("sceneTransitions") > 0 -> "تم تحليل تسلسل الشاشات وحفظ ${item.optInt("sceneTransitions")} تغيّراً؛ النقرات غير الموثقة لا تُعاد."
                    item.optInt("learnedSnapshots") > 0 -> "تم تحليل الإطارات واستخراج ملاحظات واجهة فقط؛ لا توجد مهارة نقر موثقة."
                    else -> "تم فحص الفيديو دون مهارات تنقل موثقة."
                }
                "duplicate" -> "نسخة مكررة — لم تُحذف"
                "processing" -> "قيد التحليل المحلي"
                "error" -> "تعذر التحليل: ${item.optString("error", "خطأ غير محدد")}"
                else -> item.optString("status", "غير معروف")
            }
            val created = item.optLong("createdAt", 0L).takeIf { it > 0L }?.let { SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.getDefault()).format(Date(it)) } ?: "تاريخ غير مسجل"
            return "الفيديو: ${file.name}\nتاريخ الإضافة: $created\nالحالة: $state\nالحجم: $bytes بايت\nإطارات مفحوصة: ${item.optInt("sampledFrames")}\nانتقالات شاشات: ${item.optInt("sceneTransitions")}\nلقطات تعلّم: ${item.optInt("learnedSnapshots")}\nمهارات موثقة: ${item.optInt("learnedSkills")}\nمعرّف السجل: $id\n\n" + describeSteps(item.optJSONArray("recordedActions") ?: JSONArray())
        }
        return "لم أعثر على سجل الفيديو بعد."
    }

    fun allRecordDetails(context: Context): String {
        val records = JSONArray(context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_RECORDS, "[]") ?: "[]")
        if (records.length() == 0) return "لا توجد فيديوهات محفوظة في أرشيف التعليم بعد."
        val lines = mutableListOf(LocalSkillMemory.summary(context), SelfLearningMemory.summary(context), "")
        for (i in 0 until records.length()) {
            val item = records.getJSONObject(i)
            val file = File(item.optString("file"))
            val state = if (!file.isFile || file.length() <= 0L) "الملف غير موجود أو فارغ" else when (item.optString("status")) {
                "pending" -> "محفوظ — بانتظار التحليل"
                "processing" -> "قيد التحليل"
                "analyzed" -> when {
                    item.optInt("learnedSkills") > 0 -> "تحليل مكتمل — مهارات موثقة: ${item.optInt("learnedSkills")}"
                    item.optInt("sceneTransitions") > 0 -> "تسلسل شاشات محفوظ — ${item.optInt("sceneTransitions")} تغيّراً؛ لا توجد إعادة نقرات غير موثقة"
                    item.optInt("learnedSnapshots") > 0 -> "ملاحظات واجهة فقط — لا توجد مهارة نقر موثقة"
                    else -> "فُحص دون مهارات تنقل موثقة"
                }
                "duplicate" -> "مكرر"
                "error" -> "خطأ: " + item.optString("error", "غير معروف")
                else -> item.optString("status")
            }
            val created = item.optLong("createdAt", 0L).takeIf { it > 0L }?.let { SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.getDefault()).format(Date(it)) } ?: "تاريخ غير مسجل"
            lines.add((i + 1).toString() + ". " + file.name + " — " + created + " — " + state +
                " — " + (if (file.exists()) file.length() else 0L) + " بايت" +
                " — إطارات: " + item.optInt("sampledFrames") +
                " — انتقالات شاشات: " + item.optInt("sceneTransitions") +
                " — لقطات تعلّم: " + item.optInt("learnedSnapshots") +
                " — مهارات موثقة: " + item.optInt("learnedSkills") +
                " — نقرات مسجلة: " + (item.optJSONArray("recordedActions")?.length() ?: 0))
        }
        return lines.joinToString("\n")
    }

    private fun describeSteps(actions: JSONArray): String {
        if (actions.length() == 0) return "حُفظ ترتيب الشاشات التي ظهرت في الفيديو داخل ذاكرة التعلّم؛ لم تُسجل نقرات موثقة، لذلك لن يخترع الوكيل ضغطات أو يعيد إحداثيات من الفيديو."
        return (0 until actions.length()).mapNotNull { index ->
            val action = actions.optJSONObject(index) ?: return@mapNotNull null
            val source = action.optJSONArray("screenMarkers")?.let { array ->
                (0 until array.length()).map { array.optString(it) }.filter { it.isNotBlank() }
            }.orEmpty()
            val result = action.optJSONArray("resultScreenMarkers")?.let { array ->
                (0 until array.length()).map { array.optString(it) }.filter { it.isNotBlank() }
            }.orEmpty()
            val outcome = if (action.optBoolean("resultVerified", false) && result.isNotEmpty()) {
                "انتقال موثق إلى: " + result.joinToString("، ")
            } else {
                "النتيجة غير موثقة؛ يمنع إعادة استخدام هذه الخطوة."
            }
            "${index + 1}. الشاشة قبل: ${source.joinToString("، ").ifBlank { "غير معروفة" }}\n" +
                "   العنصر: ${action.optString("label", "غير معروف")} (${action.optString("elementClassName", "نوع غير معروف")})\n" +
                "   الإجراء: ${action.optString("actionType", "غير معروف")} — قابل للنقر: ${action.optBoolean("elementClickable", false)}\n" +
                "   النتيجة: $outcome"
        }.joinToString("\n")
    }

    fun processPending(context: Context, callback: (String) -> Unit) {
        if (!processing.compareAndSet(false, true)) {
            callback("التحليل المحلي جارٍ بالفعل؛ انتظر اكتماله.")
            return
        }
        Thread {
            var completed = 0
            var duplicates = 0
            var errors = 0
            var fatalFailure: String? = null
            try {
                val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                val snapshot = JSONArray(prefs.getString(KEY_RECORDS, "[]") ?: "[]")
                if ((0 until snapshot.length()).none { snapshot.getJSONObject(it).optString("status") in setOf("pending", "processing") }) {
                    android.os.Handler(android.os.Looper.getMainLooper()).post {
                        callback("لا توجد فيديوهات جديدة بانتظار التحليل المحلي.")
                    }
                    return@Thread
                }
                for (i in 0 until snapshot.length()) {
                    val item = snapshot.getJSONObject(i)
                    if (item.optString("status") !in setOf("pending", "processing")) continue
                    val id = item.optString("id")
                    var sampled = 0
                    var learned = 0
                    var sceneTransitions = 0
                    updateRecord(context, id, "processing", 0, 0, "")
                    try {
                        val file = File(item.optString("file"))
                        require(file.isFile && file.length() > 0L) { "ملف الفيديو غير موجود أو فارغ" }
                        val retriever = MediaMetadataRetriever()
                        try {
                        retriever.setDataSource(file.absolutePath)
                        val durationMs = (retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L).coerceAtLeast(0L)
                        // Dense local sampling captures short-lived tabs, room overlays,
                        // ad screens and transitions that sparse 1.5s sampling missed.
                        SelfLearningMemory.beginVideoSequence(context)
                        val maxFrames = 240
                        // Cover the complete video, not just its first two minutes.
                        // Short clips retain 500ms granularity; longer clips spread the
                        // same frame budget evenly from start to end.
                        val stepUs = maxOf(500_000L, (durationMs * 1_000L) / (maxFrames - 1))
                        var lastSignature = ""
                        var timeUs = 0L
                        while (timeUs <= durationMs * 1000L && sampled < maxFrames) {
                            val bitmap = retriever.getFrameAtTime(timeUs, MediaMetadataRetriever.OPTION_CLOSEST)
                                ?: retriever.getFrameAtTime(timeUs, MediaMetadataRetriever.OPTION_CLOSEST_SYNC)
                            if (bitmap != null) {
                                var softwareBitmap: Bitmap? = null
                                val labels = try {
                                    // Some Android decoders return HARDWARE/immutable bitmaps that
                                    // Tesseract's native Leptonica reader cannot consume.
                                    softwareBitmap = if (bitmap.config == Bitmap.Config.ARGB_8888 && bitmap.isMutable) {
                                        bitmap
                                    } else {
                                        bitmap.copy(Bitmap.Config.ARGB_8888, false)
                                            ?: throw IllegalStateException("تعذر تحويل إطار الفيديو إلى صورة ARGB_8888 قابلة للقراءة")
                                    }
                                    require(softwareBitmap!!.width > 0 && softwareBitmap!!.height > 0) {
                                        "الإطار المستخرج أبعاده غير صالحة"
                                    }
                                    sampled++
                                    ArabicOcrEngine.recognize(context, softwareBitmap!!)
                                        .lineSequence().map { it.trim() }
                                        .filter { it.isNotBlank() }.toList()
                                } catch (frameError: Exception) {
                                    throw IllegalStateException(
                                        "فشل تحليل الإطار عند ${timeUs / 1000L}ms: ${frameError.message ?: frameError.javaClass.simpleName}",
                                        frameError
                                    )
                                } finally {
                                    if (softwareBitmap != null && softwareBitmap !== bitmap) softwareBitmap!!.recycle()
                                    bitmap.recycle()
                                }
                                val signature = labels.distinct().sorted().joinToString("|")
                                if (signature.isNotBlank() && signature != lastSignature) {
                                    if (lastSignature.isNotBlank()) sceneTransitions++
                                    lastSignature = signature
                                    // Save the safe screen state and its observed order as local memory.
                                    // Unverified taps are never replayed and no financial action is inferred.
                                    SelfLearningMemory.observeVideoScene(context, labels)
                                    if (LocalUiLearningStore.observe(context, labels, allowRapidUpdates = true, fromVideo = true)) learned++
                                }
                                updateRecord(context, id, "processing", sampled, learned, "", sceneTransitions = sceneTransitions)
                            }
                            timeUs += stepUs
                        }
                        } finally {
                            retriever.release()
                        }
                        val actions = item.optJSONArray("recordedActions") ?: JSONArray()
                        val hasRecordedActions = actions.length() > 0
                        require(sampled > 0) { "لم يمكن استخراج أي إطار من الفيديو" }
                        val learnedSkills = LocalSkillMemory.ingestRecording(context, id, actions)
                        updateRecord(context, id, "analyzed", sampled, learned,
                            if (learnedSkills == 0 && hasRecordedActions)
                                "تم فحص الفيديو، لكن لم تُستخرج انتقالات تنقل موثقة؛ لن تُعاد أي نقرة قديمة."
                            else if (learned == 0 && !hasRecordedActions)
                                "تم استخراج تسلسل الشاشات فقط؛ لا توجد نقرات موثقة تسمح بإنشاء مهارة نقر تلقائية."
                            else "", learnedSkills, sceneTransitions)
                        completed++
                    } catch (e: Exception) {
                        updateRecord(context, id, "error", sampled, learned, e.message ?: e.javaClass.simpleName)
                        errors++
                    }
                }
                for (i in 0 until snapshot.length()) if (snapshot.getJSONObject(i).optString("status") == "duplicate") duplicates++
            } catch (e: Exception) {
                fatalFailure = "تعذر تشغيل التحليل المحلي: " + (e.message ?: e.javaClass.simpleName)
            } finally {
                processing.set(false)
            }
            val message = fatalFailure ?: if (completed > 0 && errors == 0) {
                "تم تحليل " + completed + " فيديو محلياً، " + duplicates +
                    " مكرر. المهارات المستخرجة من النقرات الموثقة فقط: " +
                    LocalSkillMemory.summary(context) + " لم يُرفع أي فيديو إلى خادم."
            } else {
                "انتهى التحليل المحلي: " + completed + " محلل، " +
                    duplicates + " مكرر، " + errors + " أخطاء. لم يُرفع أي فيديو إلى خادم."
            }
            android.os.Handler(android.os.Looper.getMainLooper()).post { callback(message) }
        }.start()
    }

    private fun updateRecord(
        context: Context, id: String, status: String, frames: Int,
        learned: Int, error: String, learnedSkills: Int = 0, sceneTransitions: Int = 0
    ) = synchronized(lock) {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val records = JSONArray(prefs.getString(KEY_RECORDS, "[]") ?: "[]")
        for (i in 0 until records.length()) {
            val item = records.getJSONObject(i)
            if (item.optString("id") == id) {
                item.put("status", status); item.put("sampledFrames", frames)
                item.put("learnedSnapshots", learned); item.put("learnedSkills", learnedSkills)
                item.put("sceneTransitions", sceneTransitions)
                if (error.isNotEmpty()) item.put("error", error) else item.remove("error")
                break
            }
        }
        prefs.edit().putString(KEY_RECORDS, records.toString()).commit()
    }

    fun summary(context: Context): String {
        val records = JSONArray(context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_RECORDS, "[]") ?: "[]")
        var pending = 0; var analyzed = 0; var duplicates = 0; var errors = 0
        for (i in 0 until records.length()) when (records.getJSONObject(i).optString("status")) {
            "pending", "processing" -> pending++; "analyzed" -> analyzed++; "duplicate" -> duplicates++; "error" -> errors++
        }
        var actions = 0
        for (i in 0 until records.length()) actions += records.getJSONObject(i).optJSONArray("recordedActions")?.length() ?: 0
        return "أرشيف الفيديوهات: ${records.length()} تسجيل | نقرات موثقة: $actions | جديد بانتظار التحليل: $pending | تم تحليله: $analyzed | مكرر: $duplicates | أخطاء: $errors"
    }
}
