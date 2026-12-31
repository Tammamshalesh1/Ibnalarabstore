package net.ibnalarabstore.yaahlanagent

import android.content.Context
import android.provider.OpenableColumns
import android.net.Uri
import android.media.MediaMetadataRetriever
import android.graphics.Bitmap
import android.view.accessibility.AccessibilityEvent
import android.graphics.Rect
import android.graphics.RectF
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
    private val safeActionLabels = setOf(
        "أنا", "المحفظة", "محفظتي", "المساعد", "معرّف التحويل", "عدد الماسات", "تحويل",
        "الحصول على الاسم المستعار", "تأكيد", "رجوع", "إلغاء", "موافق", "التالي",
        "الألعاب", "ألعاب", "القائمة", "المجموعات", "الدردشات", "المحادثات"
    )

    internal fun extractNativeHistoryRowRegion(
        words: List<LocalOcrWord>,
        frameWidth: Int,
        frameHeight: Int
    ): JSONObject? {
        if (frameWidth <= 0 || frameHeight <= 0 || words.size < 3) return null
        val ordered = words.filter {
            it.confidence >= 20 && it.left >= 0 && it.top >= 0 &&
                it.right > it.left && it.bottom > it.top &&
                it.right <= frameWidth && it.bottom <= frameHeight
        }.sortedBy { (it.top + it.bottom) / 2 }
        val rows = mutableListOf<MutableList<LocalOcrWord>>()
        for (word in ordered) {
            val centerY = (word.top + word.bottom) / 2.0
            val row = rows.minByOrNull { existing ->
                kotlin.math.abs(existing.map { (it.top + it.bottom) / 2.0 }.average() - centerY)
            }
            if (row == null || kotlin.math.abs(
                    row.map { (it.top + it.bottom) / 2.0 }.average() - centerY
                ) > frameHeight * 0.035
            ) rows.add(mutableListOf(word)) else row.add(word)
        }
        // OCR may split a sign, the "ID" prefix, punctuation, or timestamp
        // components into adjacent word boxes. Keep whitespace-tolerant patterns,
        // but never concatenate arbitrary text from different visual rows.
        val amount = Regex("[-−]\\s*[0-9٠-٩۰-۹]{1,12}")
        val recipient = Regex("""(?i)ID\s*[:：]?\s*[0-9٠-٩۰-۹]{4,20}""")
        val date = Regex("[0-9٠-٩۰-۹]{4}\\s*[-/.]\\s*[0-9٠-٩۰-۹]{1,2}\\s*[-/.]\\s*[0-9٠-٩۰-۹]{1,2}")
        val time = Regex("[0-9٠-٩۰-۹]{1,2}\\s*:\\s*[0-9٠-٩۰-۹]{2}\\s*:\\s*[0-9٠-٩۰-۹]{2}")
        data class HistoryPair(val first: List<LocalOcrWord>, val second: List<LocalOcrWord>)
        val match = rows.asSequence().filter { row ->
            val line = row.sortedBy { it.left }.joinToString(" ") { it.text }
            amount.containsMatchIn(line) && recipient.containsMatchIn(line)
        }.flatMap { first ->
            val firstCenter = first.map { (it.top + it.bottom) / 2.0 }.average()
            rows.asSequence().filter { second ->
                if (second === first) false else {
                    val line = second.sortedBy { it.left }.joinToString(" ") { it.text }
                    val secondCenter = second.map { (it.top + it.bottom) / 2.0 }.average()
                    // Native Yaahlan history is two lines: debit + recipient first,
                    // then date + time below it. Reject reversed or distant row pairs.
                    date.containsMatchIn(line) && time.containsMatchIn(line) &&
                        secondCenter > firstCenter &&
                        secondCenter - firstCenter <= frameHeight * 0.18
                }
            }.map { second -> HistoryPair(first, second) }
        }.firstOrNull() ?: return null
        val matchedWords = match.first + match.second
        val left = (matchedWords.minOf { it.left } - frameWidth * 0.012).coerceAtLeast(0.0)
        val top = (matchedWords.minOf { it.top } - frameHeight * 0.018).coerceAtLeast(0.0)
        val right = (matchedWords.maxOf { it.right } + frameWidth * 0.012).coerceAtMost(frameWidth.toDouble())
        val bottom = (matchedWords.maxOf { it.bottom } + frameHeight * 0.018).coerceAtMost(frameHeight.toDouble())
        return JSONObject()
            .put("left", left / frameWidth).put("top", top / frameHeight)
            .put("right", right / frameWidth).put("bottom", bottom / frameHeight)
            .put("confidence", 1.0)
    }

    internal fun aggregateHistoryRegion(regions: List<JSONObject>): JSONObject? {
        if (regions.isEmpty()) return null
        fun average(key: String) = regions.map { it.optDouble(key, Double.NaN) }
            .filter { it.isFinite() }.average()
        val valid = regions.filter { region ->
            val l = region.optDouble("left", Double.NaN)
            val t = region.optDouble("top", Double.NaN)
            val r = region.optDouble("right", Double.NaN)
            val b = region.optDouble("bottom", Double.NaN)
            l.isFinite() && t.isFinite() && r.isFinite() && b.isFinite() &&
                l in 0.0..1.0 && t in 0.0..1.0 && r in 0.0..1.0 && b in 0.0..1.0 &&
                r > l && b > t
        }
        if (valid.size != regions.size) return null
        val centersX = valid.map { (it.getDouble("left") + it.getDouble("right")) / 2.0 }
        val centersY = valid.map { (it.getDouble("top") + it.getDouble("bottom")) / 2.0 }
        // Do not average unrelated screen locations into a plausible-looking but false target.
        if ((centersX.maxOrNull()!! - centersX.minOrNull()!!) > 0.10 ||
            (centersY.maxOrNull()!! - centersY.minOrNull()!!) > 0.10
        ) return null
        val left = average("left"); val top = average("top")
        val right = average("right"); val bottom = average("bottom")
        if (!left.isFinite() || !top.isFinite() || !right.isFinite() || !bottom.isFinite() ||
            left !in 0.0..1.0 || top !in 0.0..1.0 || right !in 0.0..1.0 ||
            bottom !in 0.0..1.0 || right <= left || bottom <= top
        ) return null
        return JSONObject().put("left", left).put("top", top)
            .put("right", right).put("bottom", bottom)
            .put("observations", regions.size)
    }

    internal fun importedVideoVisualSampleTimes(durationMs: Long): List<Long> {
        if (durationMs <= 0L) return emptyList()
        // Keep roughly 450 ms spacing for ordinary clips. For longer clips, spread
        // the same 120-frame budget across the full duration instead of silently
        // abandoning the tail after the first 54 seconds.
        val intervalsAt450Ms = (durationMs - 1L) / 450L + 1L
        val sampleCount = (intervalsAt450Ms + 1L).coerceAtMost(120L).toInt()
        val intervals = (sampleCount - 1).coerceAtLeast(1)
        return (0..intervals).map { index ->
            durationMs * index.toLong() / intervals.toLong()
        }.distinct()
    }

    /** OCR frames are mandatory for history-region learning; visual-only frames fill the remaining budget. */
    internal fun importedVideoOcrSampleTimes(durationMs: Long, maxSamples: Int = 60): List<Long> {
        if (durationMs <= 0L || maxSamples <= 0) return emptyList()
        val desired = if (maxSamples == 1) 1 else
            ((durationMs / 2_000L) + 1L).coerceIn(2L, maxSamples.toLong()).toInt()
        val intervals = (desired - 1).coerceAtLeast(1)
        return (0 until desired).map { index ->
            durationMs * index.toLong() / intervals.toLong()
        }.distinct()
    }

    internal fun selectVideoFrameTimes(
        priorityOcrFrameTimes: Collection<Long>,
        ocrFrameTimes: Collection<Long>,
        visualFrameTimes: Collection<Long>,
        maxFrames: Int = 120
    ): List<Long> {
        if (maxFrames <= 0) return emptyList()
        fun spread(source: Collection<Long>, limit: Int): List<Long> {
            val sorted = source.distinct().sorted()
            if (limit <= 0 || sorted.isEmpty()) return emptyList()
            if (sorted.size <= limit) return sorted
            if (limit == 1) return listOf(sorted.last())
            return (0 until limit).map { index ->
                val sourceIndex = index.toLong() * (sorted.size - 1).toLong() /
                    (limit - 1).toLong()
                sorted[sourceIndex.toInt()]
            }
        }
        val priority = spread(priorityOcrFrameTimes, maxFrames)
        var remaining = maxFrames - priority.size
        if (remaining <= 0) return priority
        val selected = priority.toMutableList()
        val context = spread(ocrFrameTimes.filterNot { it in selected }, remaining)
        selected.addAll(context)
        remaining = maxFrames - selected.size
        if (remaining > 0) {
            selected.addAll(spread(visualFrameTimes.filterNot { it in selected }, remaining))
        }
        return selected.distinct().take(maxFrames)
    }

    internal fun correlateVisualTapsWithoutActions(snapshots: List<JSONObject>): JSONArray {
        data class TapEvidence(val frame: JSONObject, val point: JSONObject)
        val candidates = mutableListOf<TapEvidence>()
        for (frame in snapshots) {
            val points = frame.optJSONArray("touchPoints") ?: continue
            for (index in 0 until points.length()) {
                val point = points.optJSONObject(index) ?: continue
                val x = point.optDouble("x", Double.NaN)
                val y = point.optDouble("y", Double.NaN)
                val confidence = point.optDouble("confidence", 0.0)
                if (!x.isFinite() || !y.isFinite() || x !in 0.0..1.0 || y !in 0.0..1.0 ||
                    confidence < 0.20
                ) continue
                val atMs = frame.optLong("atMs", -1L)
                if (atMs < 0L) continue
                val duplicateIndex = candidates.indexOfFirst { existing ->
                    val existingAt = existing.frame.optLong("atMs", -10_000L)
                    val dx = existing.point.optDouble("x", 2.0) - x
                    val dy = existing.point.optDouble("y", 2.0) - y
                    kotlin.math.abs(existingAt - atMs) <= 650L && dx * dx + dy * dy <= 0.035 * 0.035
                }
                val evidence = TapEvidence(frame, point)
                if (duplicateIndex < 0) candidates.add(evidence)
                else if (confidence > candidates[duplicateIndex].point.optDouble("confidence", 0.0)) {
                    candidates[duplicateIndex] = evidence
                }
            }
        }

        val learnedSteps = JSONArray()
        for (evidence in candidates.sortedBy { it.frame.optLong("atMs") }) {
            val frame = evidence.frame
            val point = evidence.point
            val atMs = frame.optLong("atMs")
            val contextFrame = snapshots.asSequence()
                .filter {
                    (it.optJSONArray("labels")?.length() ?: 0) > 0 ||
                        (it.optJSONArray("safeWordBoxes")?.length() ?: 0) > 0
                }
                .minByOrNull { kotlin.math.abs(it.optLong("atMs") - atMs) } ?: frame
            val step = JSONObject()
                .put("evidenceType", "visual_only")
                .put("replayEligible", false)
                .put("frameAtMs", atMs)
                .put("contextFrameAtMs", contextFrame.optLong("atMs"))
                .put("action", JSONObject()
                    .put("label", "visual_tap")
                    .put("screenKey", "")
                    .put("atMs", atMs))
                .put("visualTap", JSONObject(point.toString()))
                .put("visibleSafeLabels", JSONArray(contextFrame.optJSONArray("labels")?.let { labels ->
                    (0 until labels.length()).map { labels.optString(it) }
                } ?: emptyList<String>()))
            val safeWordBoxes = contextFrame.optJSONArray("safeWordBoxes") ?: JSONArray()
            val tapX = point.optDouble("x")
            val tapY = point.optDouble("y")
            val nearbyWord = (0 until safeWordBoxes.length())
                .mapNotNull { safeWordBoxes.optJSONObject(it) }
                .minByOrNull { box ->
                    val dx = box.optDouble("x", 2.0) - tapX
                    val dy = box.optDouble("y", 2.0) - tapY
                    dx * dx + dy * dy
                }
            if (nearbyWord != null) {
                val dx = nearbyWord.optDouble("x", 2.0) - tapX
                val dy = nearbyWord.optDouble("y", 2.0) - tapY
                if (dx * dx + dy * dy <= 0.08 * 0.08 &&
                    nearbyWord.optString("label") in safeActionLabels
                ) step.put("nearbySafeWord", JSONObject(nearbyWord.toString()))
            }
            learnedSteps.put(step)
        }
        return learnedSteps
    }

    internal fun correlateActionsWithFrames(
        recordedActions: JSONArray,
        snapshots: List<JSONObject>
    ): JSONArray {
        val learnedSteps = JSONArray()
        for (actionIndex in 0 until recordedActions.length()) {
            val action = recordedActions.optJSONObject(actionIndex) ?: continue
            val actionAt = action.optLong("atMs", -1L)
            if (actionAt < 0L || snapshots.isEmpty()) continue
            val nearest = snapshots.minByOrNull { kotlin.math.abs(it.optLong("atMs") - actionAt) } ?: continue
            val viewLeft = action.optDouble("left", Double.NaN)
            val viewTop = action.optDouble("top", Double.NaN)
            val viewRight = action.optDouble("right", Double.NaN)
            val viewBottom = action.optDouble("bottom", Double.NaN)
            val nearestWithTap = snapshots.asSequence()
                .filter { kotlin.math.abs(it.optLong("atMs") - actionAt) <= 650L }
                .filter { frame ->
                    val points = frame.optJSONArray("touchPoints") ?: JSONArray()
                    (0 until points.length()).any { pointIndex ->
                        val point = points.optJSONObject(pointIndex) ?: return@any false
                        val x = point.optDouble("x", Double.NaN)
                        val y = point.optDouble("y", Double.NaN)
                        x.isFinite() && y.isFinite() && viewLeft.isFinite() && viewTop.isFinite() &&
                            viewRight.isFinite() && viewBottom.isFinite() &&
                            x >= viewLeft - 0.035 && x <= viewRight + 0.035 &&
                            y >= viewTop - 0.035 && y <= viewBottom + 0.035
                    }
                }
                .minByOrNull { kotlin.math.abs(it.optLong("atMs") - actionAt) }
            val linkedFrame = nearestWithTap ?: nearest
            val contextFrame = snapshots.asSequence()
                .filter {
                    (it.optJSONArray("labels")?.length() ?: 0) > 0 ||
                        (it.optJSONArray("safeWordBoxes")?.length() ?: 0) > 0
                }
                .minByOrNull { kotlin.math.abs(it.optLong("atMs") - actionAt) } ?: nearest
            val step = JSONObject()
                .put("action", JSONObject(action.toString()))
                .put("frameAtMs", linkedFrame.optLong("atMs"))
                .put("contextFrameAtMs", contextFrame.optLong("atMs"))
                .put("visibleSafeLabels", JSONArray(contextFrame.optJSONArray("labels")?.let { labels ->
                    (0 until labels.length()).map { labels.optString(it) }
                } ?: emptyList<String>()))
            val touchPoints = linkedFrame.optJSONArray("touchPoints") ?: JSONArray()
            val actionLeft = action.optDouble("left", Double.NaN)
            val actionTop = action.optDouble("top", Double.NaN)
            val actionRight = action.optDouble("right", Double.NaN)
            val actionBottom = action.optDouble("bottom", Double.NaN)
            val pointsInsideClickedView = (0 until touchPoints.length())
                .mapNotNull { touchPoints.optJSONObject(it) }
                .filter { point ->
                    val x = point.optDouble("x", Double.NaN)
                    val y = point.optDouble("y", Double.NaN)
                    x.isFinite() && y.isFinite() &&
                        actionLeft.isFinite() && actionTop.isFinite() &&
                        actionRight.isFinite() && actionBottom.isFinite() &&
                        x >= actionLeft - 0.035 && x <= actionRight + 0.035 &&
                        y >= actionTop - 0.035 && y <= actionBottom + 0.035
                }
            val bestPoint = pointsInsideClickedView.maxByOrNull { it.optDouble("confidence", 0.0) }
            if (bestPoint != null && bestPoint.optDouble("confidence", 0.0) >= 0.20 &&
                kotlin.math.abs(linkedFrame.optLong("atMs") - actionAt) <= 650L
            ) {
                step.put("visualTap", JSONObject(bestPoint.toString()))
                step.put("visualTapFrameAtMs", linkedFrame.optLong("atMs"))
            }
            val safeWordBoxes = contextFrame.optJSONArray("safeWordBoxes") ?: JSONArray()
            val tapX = step.optJSONObject("visualTap")?.optDouble("x")
                ?: action.optDouble("x", Double.NaN)
            val tapY = step.optJSONObject("visualTap")?.optDouble("y")
                ?: action.optDouble("y", Double.NaN)
            val nearbyWord = (0 until safeWordBoxes.length())
                .mapNotNull { safeWordBoxes.optJSONObject(it) }
                .minByOrNull { box ->
                    val dx = box.optDouble("x", 2.0) - tapX
                    val dy = box.optDouble("y", 2.0) - tapY
                    dx * dx + dy * dy
                }
            if (nearbyWord != null) {
                step.put("nearbySafeWord", JSONObject(nearbyWord.toString()))
                val dx = nearbyWord.optDouble("x", 2.0) - tapX
                val dy = nearbyWord.optDouble("y", 2.0) - tapY
                if (action.optString("label") == "tap" && dx * dx + dy * dy <= 0.06 * 0.06 &&
                    nearbyWord.optString("label") in safeActionLabels
                ) step.getJSONObject("action").put("label", nearbyWord.optString("label"))
            }
            learnedSteps.put(step)
        }
        return learnedSteps
    }

    fun beginRecordingSession(context: Context): String {
        val id = UUID.randomUUID().toString()
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putString("active_session", id).putLong("session_started", SystemClock.elapsedRealtime())
            .putString("actions_$id", "[]").apply()
        return id
    }

    fun recordClick(context: Context, event: AccessibilityEvent) {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val session = prefs.getString("active_session", null) ?: return
        val source = try { event.source } catch (_: Exception) { null }
        val rawLabel = ((event.text?.joinToString(" ") ?: "").ifBlank {
            source?.text?.toString() ?: source?.contentDescription?.toString().orEmpty()
        }).trim().replace(Regex("\\s+"), " ")
        val label = rawLabel.takeIf { it in safeActionLabels }
            ?: LocalUiLearningStore.extractSafeLabels(rawLabel).firstOrNull()
            ?: "tap"
        val rect = Rect()
        try { source?.getBoundsInScreen(rect) } catch (_: Exception) { }
        try { source?.recycle() } catch (_: Exception) { }
        val metrics = context.resources.displayMetrics
        if (metrics.widthPixels <= 0 || metrics.heightPixels <= 0 ||
            rect.isEmpty || rect.left < 0 || rect.top < 0 ||
            rect.right > metrics.widthPixels || rect.bottom > metrics.heightPixels
        ) return
        val screenMarkers = YaahlanAccessibilityService.latestSafeUiMarkers.distinct().sorted()
        val screenKey = screenSignature(screenMarkers)
        val action = JSONObject().apply {
            put("label", label)
            put("screenKey", screenKey)
            put("screenMarkers", JSONArray(screenMarkers))
            put("atMs", (SystemClock.elapsedRealtime() - prefs.getLong("session_started", SystemClock.elapsedRealtime())).coerceAtLeast(0L))
            put("x", rect.centerX().toDouble() / metrics.widthPixels)
            put("y", rect.centerY().toDouble() / metrics.heightPixels)
            put("screenWidth", metrics.widthPixels)
            put("screenHeight", metrics.heightPixels)
            put("left", rect.left.toDouble() / metrics.widthPixels)
            put("top", rect.top.toDouble() / metrics.heightPixels)
            put("right", rect.right.toDouble() / metrics.widthPixels)
            put("bottom", rect.bottom.toDouble() / metrics.heightPixels)
        }
        synchronized(lock) {
            val key = "actions_$session"
            val actions = JSONArray(prefs.getString(key, "[]") ?: "[]")
            if (actions.length() == 0 || actions.getJSONObject(actions.length() - 1).optString("label") != label) {
                actions.put(action)
            }
            prefs.edit().putString(key, actions.toString()).apply()
        }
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
            put("duplicateOf", duplicateOf); put("sampledFrames", 0); put("learnedSnapshots", 0)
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
                "analyzed" -> if (item.optInt("learnedSnapshots") > 0 || (item.optJSONArray("recordedActions")?.length() ?: 0) > 0) "تم تحليله والتعلّم منه محلياً" else "تم فحصه دون تسميات قابلة للتعلّم"
                "duplicate" -> "نسخة مكررة — لم تُحذف"
                "processing" -> "قيد التحليل المحلي"
                "error" -> "تعذر التحليل: ${item.optString("error", "خطأ غير محدد")}"
                else -> item.optString("status", "غير معروف")
            }
            val created = item.optLong("createdAt", 0L).takeIf { it > 0L }?.let { SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.getDefault()).format(Date(it)) } ?: "تاريخ غير مسجل"
            return "الفيديو: ${file.name}\nتاريخ الإضافة: $created\nالحالة: $state\nالحجم: $bytes بايت\nإطارات مفحوصة: ${item.optInt("sampledFrames")}\nلقطات تعلّم: ${item.optInt("learnedSnapshots")}\nمعرّف السجل: $id"
        }
        return "لم أعثر على سجل الفيديو بعد."
    }

    fun allRecordDetails(context: Context): String {
        val records = JSONArray(context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_RECORDS, "[]") ?: "[]")
        if (records.length() == 0) return "لا توجد فيديوهات محفوظة في أرشيف التعليم بعد."
        val lines = mutableListOf<String>()
        for (i in 0 until records.length()) {
            val item = records.getJSONObject(i)
            val file = File(item.optString("file"))
            val state = if (!file.isFile || file.length() <= 0L) "الملف غير موجود أو فارغ" else when (item.optString("status")) {
                "pending" -> "محفوظ — بانتظار التحليل"
                "processing" -> "قيد التحليل"
                "analyzed" -> if (item.optInt("learnedSnapshots") > 0 || (item.optJSONArray("recordedActions")?.length() ?: 0) > 0) "تم التحليل والتعلّم" else "تم فحصه دون تسميات قابلة للتعلّم"
                "duplicate" -> "مكرر"
                "error" -> "خطأ: " + item.optString("error", "غير معروف")
                else -> item.optString("status")
            }
            val created = item.optLong("createdAt", 0L).takeIf { it > 0L }?.let { SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.getDefault()).format(Date(it)) } ?: "تاريخ غير مسجل"
            lines.add((i + 1).toString() + ". " + file.name + " — " + created + " — " + state +
                " — " + (if (file.exists()) file.length() else 0L) + " بايت" +
                " — إطارات: " + item.optInt("sampledFrames") +
                " — لقطات تعلّم: " + item.optInt("learnedSnapshots") +
                " — نقرات مسجلة: " + (item.optJSONArray("recordedActions")?.length() ?: 0))
        }
        return lines.joinToString("\n")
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
            var recognizer: TessBaseAPI? = null
            try {
                val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                val snapshot = JSONArray(prefs.getString(KEY_RECORDS, "[]") ?: "[]")
                if ((0 until snapshot.length()).none { snapshot.getJSONObject(it).optString("status") in setOf("pending", "processing") }) {
                    android.os.Handler(android.os.Looper.getMainLooper()).post {
                        callback("لا توجد فيديوهات جديدة بانتظار التحليل المحلي.")
                    }
                    return@Thread
                }
                recognizer = createArabicOcr(context)
                for (i in 0 until snapshot.length()) {
                    val item = snapshot.getJSONObject(i)
                    if (item.optString("status") !in setOf("pending", "processing")) continue
                    val id = item.optString("id")
                    var sampled = 0
                    var learned = 0
                    updateRecord(context, id, "processing", 0, 0, "")
                    try {
                        val file = File(item.optString("file"))
                        require(file.isFile && file.length() > 0L) { "ملف الفيديو غير موجود أو فارغ" }
                        val retriever = MediaMetadataRetriever()
                        try {
                        retriever.setDataSource(file.absolutePath)
                        val durationMs = (retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L).coerceAtLeast(0L)
                        val stepUs = 1_500_000L
                        val maxFrames = 80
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
                                    recognizer!!.setImage(softwareBitmap)
                                    recognizer!!.getUTF8Text().orEmpty()
                                        .lineSequence().map { it.trim() }
                                        .filter { it.isNotBlank() }.toList()
                                } catch (frameError: Exception) {
                                    throw IllegalStateException(
                                        "فشل تحليل الإطار عند ${timeUs / 1000L}ms: ${frameError.message ?: frameError.javaClass.simpleName}",
                                        frameError
                                    )
                                } finally {
                                    try { recognizer!!.clear() } catch (_: Exception) { }
                                    if (softwareBitmap != null && softwareBitmap !== bitmap) softwareBitmap!!.recycle()
                                    bitmap.recycle()
                                }
                                val signature = labels.distinct().sorted().joinToString("|")
                                if (signature.isNotBlank() && signature != lastSignature) {
                                    // LocalUiLearningStore only accepts its allowlisted UI labels; no OCR text is archived here.
                                    if (LocalUiLearningStore.observe(context, labels, allowRapidUpdates = true, fromVideo = true)) {
                                        lastSignature = signature
                                        learned++
                                    }
                                }
                                updateRecord(context, id, "processing", sampled, learned, "")
                            }
                            timeUs += stepUs
                        }
                        } finally {
                            retriever.release()
                        }
                        val actions = item.optJSONArray("recordedActions") ?: JSONArray()
                        val actionLabels = (0 until actions.length())
                            .mapNotNull { actions.optJSONObject(it)?.optString("label")?.takeIf(String::isNotBlank) }
                        if (actionLabels.isNotEmpty() && LocalUiLearningStore.observe(context, actionLabels, allowRapidUpdates = true, fromVideo = true)) {
                            learned++
                        }
                        require(sampled > 0) { "لم يمكن استخراج أي إطار من الفيديو" }
                        updateRecord(context, id, "analyzed", sampled, learned,
                            if (learned == 0 && actionLabels.isEmpty()) "لم تُكتشف تسميات واجهة مسموح بها" else "")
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
                recognizer?.recycle()
                processing.set(false)
            }
            val message = fatalFailure ?: if (completed > 0 && errors == 0) {
                "تم استلام الفيديوهات الجديدة وتحليلها محلياً بنجاح: " + completed +
                    " فيديو محلل، " + duplicates + " مكرر. لم يُرفع أي فيديو إلى خادم."
            } else {
                "انتهى التحليل المحلي: " + completed + " محلل، " +
                    duplicates + " مكرر، " + errors + " أخطاء. لم يُرفع أي فيديو إلى خادم."
            }
            android.os.Handler(android.os.Looper.getMainLooper()).post { callback(message) }
        }.start()
    }

    private fun createArabicOcr(context: Context): TessBaseAPI {
        val root = File(context.filesDir, "tesseract")
        val data = File(root, "tessdata").apply { mkdirs() }
        for (language in listOf("ara", "eng")) {
            val target = File(data, "$language.traineddata")
            if (!target.exists() || target.length() == 0L) {
                context.assets.open("tessdata/$language.traineddata").use { input ->
                    target.outputStream().use { output -> input.copyTo(output) }
                }
            }
        }
        val api = TessBaseAPI()
        if (!api.init(root.absolutePath, "ara+eng")) {
            api.recycle()
            throw IllegalStateException("تعذر تهيئة محرّك التعرّف المحلي للعربية والإنجليزية")
        }
        return api
    }

    private fun updateRecord(context: Context, id: String, status: String, frames: Int, learned: Int, error: String) = synchronized(lock) {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val records = JSONArray(prefs.getString(KEY_RECORDS, "[]") ?: "[]")
        for (i in 0 until records.length()) {
            val item = records.getJSONObject(i)
            if (item.optString("id") == id) {
                item.put("status", status); item.put("sampledFrames", frames); item.put("learnedSnapshots", learned)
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
