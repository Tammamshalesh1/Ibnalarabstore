package net.ibnalarabstore.yaahlanagent

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.nio.charset.StandardCharsets
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

data class GameMonitorSession(
    val id: String,
    val gameKey: String,
    val gameName: String,
    val startedAt: Long,
    val deadlineAt: Long,
    val logFile: String
)

object GameObservationStore {
    private const val PREFS = "yaahlan_game_monitor"
    private const val KEY_ACTIVE_SESSION = "active_session"
    private const val KEY_LAST_STATUS = "last_status"
    private const val MAX_RAW_TEXT_CHARS = 1_500
    private val lock = Any()

    // Synchronous persistence is intentional: the session must survive process death before sampling begins.
    @android.annotation.SuppressLint("ApplySharedPref")
    fun startSession(
        context: Context,
        gameKey: String,
        gameName: String,
        now: Long = System.currentTimeMillis()
    ): GameMonitorSession = synchronized(lock) {
        require(gameKey.matches(Regex("^[a-f0-9]{64}$"))) { "معرّف اللعبة غير صالح." }
        require(gameName.isNotBlank() && gameName.length <= 100) { "اسم اللعبة غير صالح." }
        check(activeSession(context) == null) { "توجد جلسة مراقبة أخرى نشطة." }

        val id = java.util.UUID.randomUUID().toString()
        val directory = File(context.filesDir, "game-monitor/$gameKey").apply { mkdirs() }
        val log = File(directory, "$id.jsonl")
        val session = GameMonitorSession(
            id = id,
            gameKey = gameKey,
            gameName = gameName,
            startedAt = now,
            deadlineAt = now + SESSION_DURATION_MS,
            logFile = log.absolutePath
        )
        val metadata = JSONObject()
            .put("id", session.id)
            .put("gameKey", session.gameKey)
            .put("gameName", session.gameName)
            .put("startedAt", session.startedAt)
            .put("deadlineAt", session.deadlineAt)
            .put("logFile", session.logFile)
            .put("sampleCount", 0)
            .put("lastSignature", "")
            .put("lastObservedAt", 0L)
            .put("gapStartedAt", 0L)
            .put("gapReason", "")
            .put("deliveryStatus", "not_ready")
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putString(KEY_ACTIVE_SESSION, metadata.toString())
            .putString(KEY_LAST_STATUS, "بدأت جلسة مراقبة جديدة.")
            .commit()
        appendJsonLine(log, JSONObject()
            .put("type", "session_start")
            .put("at", now)
            .put("gameName", gameName)
            .put("sessionId", id))
        session
    }

    fun activeSession(context: Context): GameMonitorSession? = synchronized(lock) {
        val raw = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .getString(KEY_ACTIVE_SESSION, null) ?: return null
        try {
            val json = JSONObject(raw)
            GameMonitorSession(
                id = json.getString("id"),
                gameKey = json.getString("gameKey"),
                gameName = json.getString("gameName"),
                startedAt = json.getLong("startedAt"),
                deadlineAt = json.getLong("deadlineAt"),
                logFile = json.getString("logFile")
            )
        } catch (_: Exception) {
            null
        }
    }

    fun lastSignature(context: Context): String = synchronized(lock) {
        activeMetadata(context)?.optString("lastSignature").orEmpty()
    }

    fun lastObservedAt(context: Context): Long = synchronized(lock) {
        activeMetadata(context)?.optLong("lastObservedAt", 0L) ?: 0L
    }

    fun appendObservation(
        context: Context,
        session: GameMonitorSession,
        screenKind: String,
        rawText: String,
        parsed: ParsedGameObservation,
        signature: String,
        observedAt: Long = System.currentTimeMillis()
    ) = synchronized(lock) {
        val metadata = activeMetadata(context) ?: return
        if (metadata.optString("id") != session.id) return
        val log = File(session.logFile)
        val record = JSONObject()
            .put("type", "observation")
            .put("at", observedAt)
            .put("gameName", session.gameName)
            .put("screenKind", screenKind.take(80))
            .put("signature", signature)
            .put("winnerItem", parsed.winnerItem ?: JSONObject.NULL)
            .put("winnerName", parsed.winnerName ?: JSONObject.NULL)
            .put("betCount", parsed.betCount ?: JSONObject.NULL)
            .put("betValues", JSONArray(parsed.betValues))
            .put("profit", parsed.profit ?: JSONObject.NULL)
            .put("loss", parsed.loss ?: JSONObject.NULL)
            .put("round", parsed.round ?: JSONObject.NULL)
            .put("duration", parsed.duration ?: JSONObject.NULL)
            .put("rawText", rawText.take(MAX_RAW_TEXT_CHARS))
        appendJsonLine(log, record)
        metadata.put("sampleCount", metadata.optInt("sampleCount") + 1)
            .put("lastSignature", signature)
            .put("lastObservedAt", observedAt)
        saveMetadata(context, metadata)
    }

    fun startGap(
        context: Context,
        session: GameMonitorSession,
        reason: String,
        at: Long = System.currentTimeMillis()
    ) = synchronized(lock) {
        val metadata = activeMetadata(context) ?: return
        if (metadata.optString("id") != session.id || metadata.optLong("gapStartedAt") > 0L) return
        metadata.put("gapStartedAt", at).put("gapReason", reason.take(180))
        saveMetadata(context, metadata)
    }

    fun closeGap(
        context: Context,
        session: GameMonitorSession,
        at: Long = System.currentTimeMillis()
    ) = synchronized(lock) {
        val metadata = activeMetadata(context) ?: return
        if (metadata.optString("id") != session.id) return
        val startedAt = metadata.optLong("gapStartedAt", 0L)
        if (startedAt <= 0L) return
        appendJsonLine(File(session.logFile), JSONObject()
            .put("type", "gap")
            .put("from", startedAt)
            .put("to", at.coerceAtLeast(startedAt))
            .put("reason", metadata.optString("gapReason", "تعذر قراءة واجهة اللعبة.")))
        metadata.put("gapStartedAt", 0L).put("gapReason", "")
        saveMetadata(context, metadata)
    }

    fun updateStatus(context: Context, status: String) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putString(KEY_LAST_STATUS, status.take(240))
            .apply()
    }

    fun status(context: Context): String =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .getString(KEY_LAST_STATUS, "لا توجد جلسة مراقبة نشطة.").orEmpty()

    fun buildReport(context: Context, session: GameMonitorSession, endedAt: Long): String = synchronized(lock) {
        val log = File(session.logFile)
        val sampleCount = if (log.isFile) {
            log.useLines { sequence ->
                sequence.count { line ->
                    try { JSONObject(line).optString("type") == "observation" }
                    catch (_: Exception) { false }
                }
            }
        } else 0
        val lines = mutableListOf<String>()
        lines += "تقرير مراقبة لعبة: ${session.gameName}"
        lines += "معرّف الجلسة: ${session.id}"
        lines += "بدأت: ${formatTime(session.startedAt)}"
        lines += "انتهت: ${formatTime(endedAt)}"
        lines += "مدة الجلسة: 24 ساعة"
        lines += "عدد لقطات البيانات المسجلة: $sampleCount"
        lines += "المصدر: نصوص مرئية من واجهة اللعبة فقط؛ لا توجد بيانات مخمّنة."
        lines += "الحقول غير الظاهرة سُجلت كغير متاحة."
        lines += ""
        if (log.isFile) {
            log.forEachLine(StandardCharsets.UTF_8) { raw ->
                try {
                    val item = JSONObject(raw)
                    when (item.optString("type")) {
                        "observation" -> {
                            lines += "— ${formatTime(item.optLong("at"))} | ${item.optString("screenKind")}"
                            lines += "العنصر الفائز: ${item.optString("winnerItem").takeUnless { it == "null" } ?: "غير متاح"}"
                            lines += "اسم الفائز: ${item.optString("winnerName").takeUnless { it == "null" } ?: "غير متاح"}"
                            lines += "عدد الرهانات: ${item.opt("betCount")?.takeUnless { it == JSONObject.NULL } ?: "غير متاح"}"
                            val bets = item.optJSONArray("betValues") ?: JSONArray()
                            lines += "قيم الرهانات الظاهرة: ${(0 until bets.length()).joinToString("، ") { bets.optString(it) }.ifBlank { "غير متاحة" }}"
                            lines += "الربح: ${item.optString("profit").takeUnless { it == "null" } ?: "غير متاح"} | الخسارة: ${item.optString("loss").takeUnless { it == "null" } ?: "غير متاحة"}"
                            lines += "الجولة: ${item.optString("round").takeUnless { it == "null" } ?: "غير متاحة"} | المدة: ${item.optString("duration").takeUnless { it == "null" } ?: "غير متاحة"}"
                            val rawText = item.optString("rawText").trim()
                            if (rawText.isNotBlank()) lines += "النص المرئي: $rawText"
                        }
                        "gap" -> lines += "انقطاع قراءة: ${formatTime(item.optLong("from"))} إلى ${formatTime(item.optLong("to"))} — ${item.optString("reason")}"
                    }
                } catch (_: Exception) {
                    lines += "سطر سجل غير قابل للقراءة؛ لم يُفسّر."
                }
            }
        } else {
            lines += "ملف السجل غير موجود؛ التقرير غير مكتمل."
        }
        lines.joinToString("\n")
    }

    fun finishSession(context: Context, session: GameMonitorSession, endedAt: Long) = synchronized(lock) {
        closeGap(context, session, endedAt)
        val metadata = activeMetadata(context) ?: return
        if (metadata.optString("id") != session.id) return
        appendJsonLine(File(session.logFile), JSONObject()
            .put("type", "session_end")
            .put("at", endedAt)
            .put("complete", true)
            .put("sessionId", session.id))
        metadata.put("deliveryStatus", "pending")
        saveMetadata(context, metadata)
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .remove(KEY_ACTIVE_SESSION)
            .putString(KEY_LAST_STATUS, "اكتملت مدة المراقبة؛ التقرير محفوظ محلياً بانتظار الإرسال.")
            .putString("pending_report_id", session.id)
            .putString("pending_report_file", session.logFile)
            .putString("pending_report_game", session.gameName)
            .putString("pending_report_game_key", session.gameKey)
            .putLong("pending_report_started", session.startedAt)
            .putLong("pending_report_ended", endedAt)
            .apply()
    }

    fun abortSession(
        context: Context,
        session: GameMonitorSession,
        reason: String,
        at: Long = System.currentTimeMillis()
    ) = synchronized(lock) {
        closeGap(context, session, at)
        val metadata = activeMetadata(context) ?: return
        if (metadata.optString("id") != session.id) return
        appendJsonLine(File(session.logFile), JSONObject()
            .put("type", "session_end")
            .put("at", at)
            .put("complete", false)
            .put("reason", reason.take(180))
            .put("sessionId", session.id))
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .remove(KEY_ACTIVE_SESSION)
            .putString(KEY_LAST_STATUS, "أُوقفت المراقبة قبل اكتمال 24 ساعة؛ حُفظ السجل الجزئي محلياً ولم يُرسل كتقرير مكتمل.")
            .apply()
    }

    fun buildWeeklyAnalysis(
        context: Context,
        gameKey: String,
        gameName: String,
        now: Long = System.currentTimeMillis()
    ): String {
        if (!gameKey.matches(Regex("^[a-f0-9]{64}$"))) return "معرّف اللعبة غير صالح."
        val targetCalendar = java.util.Calendar.getInstance().apply {
            timeInMillis = now
            add(java.util.Calendar.DAY_OF_YEAR, -7)
        }
        val dateFormat = SimpleDateFormat("yyyy-MM-dd", Locale.ROOT)
        val targetDate = dateFormat.format(targetCalendar.time)
        val directory = File(context.filesDir, "game-monitor/$gameKey")
        val files = directory.listFiles { file -> file.isFile && file.extension == "jsonl" }
            ?: return "لا يوجد سجل محفوظ للعبة " + gameName + " حتى الآن."
        var bestFile: File? = null
        var bestStart = 0L
        var bestEnd = 0L
        for (file in files) {
            var startAt = 0L
            var endAt = 0L
            var complete = false
            try {
                file.forEachLine(StandardCharsets.UTF_8) { raw ->
                    val item = JSONObject(raw)
                    when (item.optString("type")) {
                        "session_start" -> startAt = item.optLong("at")
                        "session_end" -> {
                            endAt = item.optLong("at")
                            complete = item.optBoolean("complete", false)
                        }
                    }
                }
            } catch (_: Exception) {
                continue
            }
            if (complete && startAt > 0L && endAt - startAt >= 23L * 60L * 60L * 1000L &&
                dateFormat.format(Date(startAt)) == targetDate && endAt > bestEnd
            ) {
                bestFile = file
                bestStart = startAt
                bestEnd = endAt
            }
        }
        val selectedFile = bestFile
            ?: return "لا يوجد تقرير مكتمل لمدة 24 ساعة للعبة " + gameName +
                " بتاريخ " + targetDate + " (اليوم نفسه من الأسبوع الماضي). لن أستبدله بسجل يوم آخر."

        var observations = 0
        var gapCount = 0
        var gapMillis = 0L
        var latestBetCount: Int? = null
        var latestProfit: String? = null
        var latestLoss: String? = null
        val winnerCounts = linkedMapOf<String, Int>()
        val betValues = linkedSetOf<String>()
        selectedFile.forEachLine(StandardCharsets.UTF_8) { raw ->
            try {
                val item = JSONObject(raw)
                when (item.optString("type")) {
                    "observation" -> {
                        observations++
                        val winner = item.optString("winnerItem").takeUnless { it.isBlank() || it == "null" }
                        if (winner != null) winnerCounts[winner] = (winnerCounts[winner] ?: 0) + 1
                        val count = item.opt("betCount")
                        if (count is Number) latestBetCount = count.toInt()
                        val values = item.optJSONArray("betValues") ?: JSONArray()
                        for (index in 0 until values.length()) {
                            val value = values.optString(index).trim()
                            if (value.isNotBlank()) betValues.add(value)
                        }
                        item.optString("profit").takeIf { it.isNotBlank() && it != "null" }?.let { latestProfit = it }
                        item.optString("loss").takeIf { it.isNotBlank() && it != "null" }?.let { latestLoss = it }
                    }
                    "gap" -> {
                        gapCount++
                        gapMillis += (item.optLong("to") - item.optLong("from")).coerceAtLeast(0L)
                    }
                }
            } catch (_: Exception) {
                // One malformed line is ignored; the source file remains unchanged.
            }
        }
        val duration = (bestEnd - bestStart).coerceAtLeast(1L)
        val coverage = (((duration - gapMillis).coerceAtLeast(0L) * 100.0) / duration).coerceIn(0.0, 100.0)
        val winners = if (winnerCounts.isEmpty()) "لا توجد أسماء عناصر فائزة مؤكدة في السجل."
            else winnerCounts.entries.sortedByDescending { it.value }.take(10)
                .joinToString("\n") { it.key + ": " + it.value + " مرة" }

        var currentObservations = 0
        val currentWinnerCounts = linkedMapOf<String, Int>()
        val currentSession = activeSession(context)?.takeIf {
            it.gameKey == gameKey && dateFormat.format(Date(it.startedAt)) == dateFormat.format(Date(now))
        }
        if (currentSession != null) {
            val currentFile = File(currentSession.logFile)
            if (currentFile.isFile) {
                currentFile.forEachLine(StandardCharsets.UTF_8) { raw ->
                    try {
                        val item = JSONObject(raw)
                        if (item.optString("type") == "observation") {
                            currentObservations++
                            val winner = item.optString("winnerItem").takeUnless { it.isBlank() || it == "null" }
                            if (winner != null) currentWinnerCounts[winner] = (currentWinnerCounts[winner] ?: 0) + 1
                        }
                    } catch (_: Exception) {
                        // Ignore malformed current-session lines without changing the source log.
                    }
                }
            }
        }
        val comparison = when {
            currentObservations == 0 ->
                "لا توجد ملاحظات حالية كافية للمقارنة بعد. ابدأ المراقبة واجمع نتائج ظاهرة أولاً."
            currentWinnerCounts.isEmpty() ->
                "توجد ملاحظات حالية، لكن لم تظهر فيها أسماء عناصر فائزة قابلة للتصنيف."
            winnerCounts.isEmpty() ->
                "لا يحتوي سجل الأسبوع الماضي على أسماء فائزة مصنفة؛ لا يمكن حساب فرق موثوق."
            else -> {
                val historicalWinnerSamples = winnerCounts.values.sum().coerceAtLeast(1)
                val currentWinnerSamples = currentWinnerCounts.values.sum().coerceAtLeast(1)
                val comparedWinners = (winnerCounts.keys + currentWinnerCounts.keys).distinct()
                    .sortedByDescending { (currentWinnerCounts[it] ?: 0) + (winnerCounts[it] ?: 0) }
                    .take(10)
                    .joinToString("\n") { winner ->
                        val historicalRate = (winnerCounts[winner] ?: 0) * 100.0 / historicalWinnerSamples
                        val currentRate = currentWinnerCounts.getOrDefault(winner, 0) * 100.0 / currentWinnerSamples
                        val delta = currentRate - historicalRate
                        winner + ": الأسبوع الماضي " + String.format(Locale.US, "%.1f%%", historicalRate) +
                            " | الجلسة الحالية " + String.format(Locale.US, "%.1f%%", currentRate) +
                            " | الفرق " + String.format(Locale.US, "%+.1f", delta) + " نقطة مئوية"
                    }
                "عدد ملاحظات الجلسة الحالية: " + currentObservations +
                    " | نتائج فائزة مصنفة: " + currentWinnerSamples + "\n" + comparedWinners
            }
        }
        return buildString {
            appendLine("تحليل سجل " + gameName + " ليوم " + targetDate)
            appendLine("عدد الملاحظات: " + observations)
            appendLine("التغطية المحسوبة من السجل: " + String.format(Locale.US, "%.1f%%", coverage))
            appendLine("فترات الانقطاع: " + gapCount + " | مجموعها: " + (gapMillis / 60_000L) + " دقيقة")
            appendLine("العناصر الفائزة الظاهرة:")
            appendLine(winners)
            appendLine("آخر عدد رهانات ظاهر: " + (latestBetCount?.toString() ?: "غير متاح"))
            appendLine("قيم الرهانات الظاهرة: " +
                if (betValues.isNotEmpty()) betValues.joinToString("، ") else "غير متاحة")
            appendLine("آخر قيمة ربح ظاهرة: " + (latestProfit ?: "غير متاح"))
            appendLine("آخر قيمة خسارة ظاهرة: " + (latestLoss ?: "غير متاحة"))
            appendLine("مقارنة النتائج الحالية بالتاريخية:")
            appendLine(comparison)
            append("الفروقات وصفية فقط، ولا تثبت نمطاً مضموناً أو توقعاً للفوز.")
        }
    }

    fun pendingReport(context: Context): JSONObject? {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val id = prefs.getString("pending_report_id", null) ?: return null
        return JSONObject()
            .put("id", id)
            .put("file", prefs.getString("pending_report_file", ""))
            .put("gameName", prefs.getString("pending_report_game", ""))
            .put("gameKey", prefs.getString("pending_report_game_key", ""))
            .put("startedAt", prefs.getLong("pending_report_started", 0L))
            .put("endedAt", prefs.getLong("pending_report_ended", 0L))
            .put("deliveryUnknown", prefs.getBoolean("pending_report_delivery_unknown", false))
    }

    fun markReportDeliveryUnknown(context: Context, reportId: String) {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        if (prefs.getString("pending_report_id", null) != reportId) return
        prefs.edit()
            .putBoolean("pending_report_delivery_unknown", true)
            .putString(KEY_LAST_STATUS, "حالة تسليم التقرير إلى Telegram غير محسومة؛ يلزم فحص المحادثة يدوياً قبل أي إعادة إرسال.")
            .apply()
    }

    fun markReportDelivered(context: Context, reportId: String) {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        if (prefs.getString("pending_report_id", null) != reportId) return
        prefs.edit()
            .remove("pending_report_id")
            .remove("pending_report_file")
            .remove("pending_report_game")
            .remove("pending_report_game_key")
            .remove("pending_report_started")
            .remove("pending_report_ended")
            .remove("pending_report_delivery_unknown")
            .putString(KEY_LAST_STATUS, "تم تأكيد إرسال التقرير إلى Telegram.")
            .apply()
    }

    private fun activeMetadata(context: Context): JSONObject? {
        val raw = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .getString(KEY_ACTIVE_SESSION, null) ?: return null
        return try { JSONObject(raw) } catch (_: Exception) { null }
    }

    // Observation metadata is committed before the next sample can be accepted.
    @android.annotation.SuppressLint("ApplySharedPref")
    private fun saveMetadata(context: Context, metadata: JSONObject) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putString(KEY_ACTIVE_SESSION, metadata.toString())
            .commit()
    }

    private fun appendJsonLine(file: File, value: JSONObject) {
        file.parentFile?.mkdirs()
        FileOutputStream(file, true).use { output ->
            output.write((value.toString() + "\n").toByteArray(StandardCharsets.UTF_8))
            output.fd.sync()
        }
    }

    private fun formatTime(timestamp: Long): String =
        SimpleDateFormat("yyyy-MM-dd HH:mm:ss XXX", Locale.US).format(Date(timestamp))

    const val SESSION_DURATION_MS = 24L * 60L * 60L * 1000L
}
