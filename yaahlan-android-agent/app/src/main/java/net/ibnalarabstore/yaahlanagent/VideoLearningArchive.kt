package net.ibnalarabstore.yaahlanagent

import android.content.Context
import android.provider.OpenableColumns
import android.net.Uri
import android.media.MediaMetadataRetriever
import android.graphics.Bitmap
import android.view.accessibility.AccessibilityEvent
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
import com.googlecode.tesseract.android.TessBaseAPI

/** Append-only private archive. Original videos and previous learning records are never overwritten. */
object VideoLearningArchive {
    private const val PREFS = "yaahlan_video_learning_archive"
    private const val KEY_RECORDS = "records"
    private const val TARGET_PACKAGE = "com.immomo.biz.yaahlan"
    private const val MAX_RECORDED_ACTIONS = 500
    private val lock = Any()
    private val processing = AtomicBoolean(false)
    private val safeActionLabels = setOf("أنا", "المحفظة", "المساعد", "معرّف التحويل", "عدد الماسات", "تحويل", "الحصول على الاسم المستعار", "تأكيد", "رجوع", "إلغاء", "موافق", "التالي")

    fun beginRecordingSession(context: Context): String {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        check(prefs.getString("active_session", null).isNullOrBlank()) {
            "توجد جلسة تعلم أو تسجيل أخرى نشطة؛ أوقفها أولاً."
        }
        val id = UUID.randomUUID().toString()
        prefs.edit()
            .putString("active_session", id)
            .putString("session_kind", "screen_video")
            .putLong("session_started", SystemClock.elapsedRealtime())
            .putString("actions_$id", "[]").apply()
        return id
    }

    /** Starts an explicit local Accessibility training session without capturing video. */
    fun beginActionLearningSession(context: Context): String {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        check(prefs.getString("active_session", null).isNullOrBlank()) {
            "توجد جلسة تعلم أو تسجيل أخرى نشطة؛ أوقفها أولاً."
        }
        val id = UUID.randomUUID().toString()
        prefs.edit()
            .putString("active_session", id)
            .putString("session_kind", "accessibility_actions")
            .putLong("session_started", SystemClock.elapsedRealtime())
            .putString("actions_$id", "[]").commit()
        return id
    }

    /** Ends an action-only session and keeps its append-only local record. */
    fun stopActionLearningSession(context: Context): Int {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val session = prefs.getString("active_session", null) ?: return 0
        if (prefs.getString("session_kind", "") != "accessibility_actions") return -1
        val count = JSONArray(prefs.getString("actions_$session", "[]") ?: "[]").length()
        prefs.edit().putString("last_action_session", session)
            .remove("active_session").remove("session_kind").commit()
        return count
    }

    /** Records structure and safe labels only; never stores typed text, IDs, quantities, or passwords. */
    fun recordAccessibilityEvent(context: Context, event: AccessibilityEvent) {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val session = prefs.getString("active_session", null) ?: return
        if (event.packageName?.toString() != TARGET_PACKAGE) return
        val eventType = when (event.eventType) {
            AccessibilityEvent.TYPE_VIEW_CLICKED -> "CLICK"
            AccessibilityEvent.TYPE_VIEW_FOCUSED -> "FOCUS"
            AccessibilityEvent.TYPE_VIEW_TEXT_CHANGED -> "TEXT_CHANGED"
            else -> return
        }
        val source = try { event.source } catch (_: Exception) { null } ?: return
        val action: JSONObject
        try {
            val rawLabel = if (eventType == "CLICK") {
                (source.text?.toString() ?: source.contentDescription?.toString().orEmpty())
                    .trim().replace(Regex("\\s+"), " ")
            } else ""
            val label = if (rawLabel == "محفظتي") "المحفظة" else rawLabel
            val safeLabel = label.takeIf { it in safeActionLabels }.orEmpty()
            val rect = Rect()
            source.getBoundsInScreen(rect)
            val metrics = context.resources.displayMetrics
            val viewId = source.viewIdResourceName.orEmpty().take(180)
            val className = source.className?.toString().orEmpty().take(120)
            val editable = source.isEditable
            val password = source.isPassword
            val inputType = if (editable && !password) source.inputType else 0
            val atMs = (SystemClock.elapsedRealtime() - prefs.getLong("session_started", SystemClock.elapsedRealtime())).coerceAtLeast(0L)
            action = JSONObject().apply {
                put("event", eventType)
                put("label", safeLabel)
                put("viewId", viewId)
                put("className", className)
                put("editable", editable)
                put("password", password)
                put("inputType", inputType)
                put("atMs", atMs)
                put("x", if (metrics.widthPixels > 0) rect.centerX().toDouble() / metrics.widthPixels else -1.0)
                put("y", if (metrics.heightPixels > 0) rect.centerY().toDouble() / metrics.heightPixels else -1.0)
                // Deliberately omit source.text, event.text, and every entered value.
            }
        } finally {
            try { source.recycle() } catch (_: Exception) { }
        }
        synchronized(lock) {
            if (prefs.getString("active_session", null) != session) return
            val key = "actions_$session"
            val actions = JSONArray(prefs.getString(key, "[]") ?: "[]")
            if (actions.length() >= MAX_RECORDED_ACTIONS) return
            val signature = action.optString("event") + "|" + action.optString("viewId") + "|" + action.optString("label")
            val previous = actions.optJSONObject(actions.length() - 1)
            val previousSignature = previous?.optString("event") + "|" + previous?.optString("viewId") + "|" + previous?.optString("label")
            val previousAt = previous?.optLong("atMs", -1L) ?: -1L
            if (signature != previousSignature || action.optLong("atMs") - previousAt > 450L) {
                actions.put(action)
                prefs.edit().putString(key, actions.toString()).apply()
            }
        }
    }

    /** Backward-compatible entry point used by the video learning path. */
    fun recordClick(context: Context, event: AccessibilityEvent) = recordAccessibilityEvent(context, event)


    /** Shows the last completed manual action trace without exposing entered values. */
    fun lastActionLearningSummary(context: Context): String {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val session = prefs.getString("last_action_session", null) ?: return "لم تُحفظ جلسة تعلّم مباشر بعد."
        val actions = JSONArray(prefs.getString("actions_$session", "[]") ?: "[]")
        if (actions.length() == 0) return "آخر جلسة تعلّم محفوظة لا تحتوي أحداثاً قابلة للتعلّم."
        val lines = mutableListOf<String>()
        for (i in 0 until actions.length()) {
            val item = actions.optJSONObject(i) ?: continue
            val event = item.optString("event")
            val label = item.optString("label").takeIf { it.isNotBlank() } ?: when (event) {
                "FOCUS" -> "تركيز حقل"
                "TEXT_CHANGED" -> "تغيير محتوى حقل (القيمة غير محفوظة)"
                else -> "تفاعل واجهة"
            }
            val viewId = item.optString("viewId").substringAfter(":id/", "")
            lines += "${i + 1}. $label — $event" + if (viewId.isNotBlank()) " — عنصر: $viewId" else ""
            if (lines.size >= 24) break
        }
        return "آخر جلسة تعلّم محلية: ${actions.length()} حدثاً محفوظاً.\n" + lines.joinToString("\n")
    }

    /** Learned selectors are hints only and are always revalidated against the live UI tree. */
    fun learnedClickViewId(context: Context, label: String): String? {
        if (label !in safeActionLabels) return null
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val session = prefs.getString("last_action_session", null) ?: return null
        val actions = JSONArray(prefs.getString("actions_$session", "[]") ?: "[]")
        for (i in actions.length() - 1 downTo 0) {
            val item = actions.optJSONObject(i) ?: continue
            if (item.optString("event") != "CLICK" || item.optString("label") != label) continue
            val id = item.optString("viewId")
            if (id.startsWith("$TARGET_PACKAGE:id/") && id.length <= 220) return id
        }
        return null
    }

    /** Returns field selectors in the observed focus order, only for the two-field transfer form. */
    fun learnedEditableViewId(context: Context, index: Int): String? {
        if (index !in 0..1) return null
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val session = prefs.getString("last_action_session", null) ?: return null
        val actions = JSONArray(prefs.getString("actions_$session", "[]") ?: "[]")
        val ids = linkedSetOf<String>()
        for (i in 0 until actions.length()) {
            val item = actions.optJSONObject(i) ?: continue
            if (!item.optBoolean("editable", false) || item.optBoolean("password", true)) continue
            if (item.optString("event") !in setOf("FOCUS", "TEXT_CHANGED")) continue
            val id = item.optString("viewId")
            if (id.startsWith("$TARGET_PACKAGE:id/") && id.length <= 220) ids.add(id)
            if (ids.size >= 2) break
        }
        return ids.toList().getOrNull(index)
    }

    fun registerRecordedFile(context: Context, file: File): String = register(context, file)

    fun cancelRecordingSession(context: Context) {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val session = prefs.getString("active_session", null) ?: return
        prefs.edit().remove("active_session").remove("session_kind")
            .remove("session_started").remove("actions_$session").apply()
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
        if (session.isNotEmpty()) editor.remove("active_session").remove("session_kind").remove("session_started")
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
