package net.ibnalarabstore.yaahlanagent

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import com.googlecode.tesseract.android.TessBaseAPI
import org.json.JSONObject
import java.security.MessageDigest
import java.util.concurrent.Executors

/**
 * Read-only foreground observer. It never opens a game, taps a bet, or changes the game UI.
 * Samples are accepted only from explicitly identified game containers and stored locally.
 */
class GameMonitoringService : Service() {
    private val mainHandler = Handler(Looper.getMainLooper())
    private val ioExecutor = Executors.newSingleThreadExecutor()
    private var session: GameMonitorSession? = null
    private var recognizer: TessBaseAPI? = null
    private var sampleInFlight = false
    private var deliveryInFlight = false

    private val sampleRunnable = object : Runnable {
        override fun run() = sampleOnce()
    }

    private val reportRetryRunnable = object : Runnable {
        override fun run() = sendPendingReport()
    }

    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
        isMonitoring = true
        lastStatus = "جارٍ تهيئة مراقبة اللعبة."
        startAsForeground(buildNotification(lastStatus))
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                stopMonitoring("أُوقفت المراقبة بطلب المستخدم.")
                return START_NOT_STICKY
            }
            ACTION_START -> {
                val gameKey = intent.getStringExtra(EXTRA_GAME_KEY).orEmpty()
                val gameName = intent.getStringExtra(EXTRA_GAME_NAME).orEmpty()
                startSession(gameKey, gameName)
            }
            else -> resumeExistingWork()
        }
        return START_STICKY
    }

    private fun startSession(gameKey: String, gameName: String) {
        if (!notificationsAllowed()) {
            stopMonitoring("لم تبدأ المراقبة لأن إشعارات الخدمة الدائمة غير مفعّلة.")
            return
        }
        GameObservationStore.pendingReport(this)?.let { pending ->
            if (pending.optBoolean("deliveryUnknown")) {
                isMonitoring = false
                lastStatus = "تسليم التقرير السابق غير محسوم؛ افحص محادثة Telegram يدوياً قبل بدء جلسة جديدة."
                GameObservationStore.updateStatus(this, lastStatus)
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
            } else {
                lastStatus = "يوجد تقرير سابق بانتظار تأكيد Telegram؛ لن أبدأ جلسة جديدة قبل تسليمه."
                updateNotification(lastStatus)
                sendPendingReport()
            }
            return
        }
        val existing = GameObservationStore.activeSession(this)
        session = try {
            when {
                existing == null -> GameObservationStore.startSession(this, gameKey, gameName)
                existing.gameKey == gameKey && existing.gameName == gameName -> {
                    val lastKnownObservation = GameObservationStore.lastObservedAt(this)
                        .takeIf { it > 0L } ?: existing.startedAt
                    GameObservationStore.startGap(
                        this, existing,
                        "استئناف جلسة محفوظة بعد توقف أو إعادة تشغيل الخدمة؛ يبدأ الانقطاع من آخر قراءة مؤكدة.",
                        lastKnownObservation
                    )
                    existing
                }
                else -> throw IllegalStateException(
                    "توجد جلسة مراقبة أخرى نشطة باسم " + existing.gameName + "."
                )
            }
        } catch (error: Exception) {
            lastStatus = error.message ?: "تعذر بدء جلسة المراقبة."
            updateNotification(lastStatus)
            stopSelf()
            return
        }
        isMonitoring = true
        lastStatus = "مراقبة " + (session?.gameName ?: gameName) +
            " نشطة لمدة 24 ساعة. افتح اللعبة المختارة واترك واجهتها ظاهرة."
        GameObservationStore.updateStatus(this, lastStatus)
        updateNotification(lastStatus)
        mainHandler.removeCallbacks(sampleRunnable)
        mainHandler.post(sampleRunnable)
    }

    private fun resumeExistingWork() {
        val active = GameObservationStore.activeSession(this)
        if (active != null) {
            session = active
            isMonitoring = true
            lastStatus = "استؤنفت جلسة مراقبة " + active.gameName +
                "؛ تُسجّل فترة إعادة التشغيل كفجوة."
            val lastKnownObservation = GameObservationStore.lastObservedAt(this)
                .takeIf { it > 0L } ?: active.startedAt
            GameObservationStore.startGap(
                this, active,
                "إعادة تشغيل خدمة المراقبة أو استعادة العملية؛ يبدأ الانقطاع من آخر قراءة مؤكدة.",
                lastKnownObservation
            )
            updateNotification(lastStatus)
            mainHandler.removeCallbacks(sampleRunnable)
            mainHandler.post(sampleRunnable)
            return
        }
        GameObservationStore.pendingReport(this)?.let { pending ->
            if (pending.optBoolean("deliveryUnknown")) {
                isMonitoring = false
                lastStatus = "تسليم التقرير غير محسوم؛ افحص Telegram يدوياً قبل إعادة الإرسال."
                GameObservationStore.updateStatus(this, lastStatus)
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
                return
            }
            isMonitoring = true
            sendPendingReport()
            mainHandler.removeCallbacks(reportRetryRunnable)
            mainHandler.post(reportRetryRunnable)
            return
        }
        isMonitoring = false
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun sampleOnce() {
        val active = session ?: GameObservationStore.activeSession(this)?.also { session = it }
        if (active == null || !isMonitoring) return
        val now = System.currentTimeMillis()
        if (now >= active.deadlineAt) {
            finishSession(active)
            return
        }
        if (sampleInFlight) {
            scheduleNextSample()
            return
        }
        val accessibility = YaahlanAccessibilityService.activeInstance
        if (accessibility == null || !YaahlanAccessibilityService.isRunning) {
            recordGap(active, "خدمة Accessibility غير متصلة.")
            scheduleNextSample()
            return
        }

        sampleInFlight = true
        accessibility.captureGameScreen { capture, reason ->
            if (capture == null) {
                recordGap(active, reason.ifBlank { "تعذرت قراءة شاشة اللعبة." })
                sampleInFlight = false
                scheduleNextSample()
                return@captureGameScreen
            }
            if (!isMonitoring) {
                if (!capture.bitmap.isRecycled) capture.bitmap.recycle()
                sampleInFlight = false
                return@captureGameScreen
            }
            try {
                ioExecutor.execute {
                    try {
                        processCapture(active, capture)
                    } catch (error: Exception) {
                        recordGap(active, "فشل التحليل المحلي: " +
                            (error.message ?: error.javaClass.simpleName))
                    } finally {
                        if (!capture.bitmap.isRecycled) capture.bitmap.recycle()
                        sampleInFlight = false
                        mainHandler.post { scheduleNextSample() }
                    }
                }
            } catch (_: java.util.concurrent.RejectedExecutionException) {
                if (!capture.bitmap.isRecycled) capture.bitmap.recycle()
                sampleInFlight = false
            }
        }
    }

    private fun processCapture(active: GameMonitorSession, capture: GameScreenCapture) {
        val bitmap = capture.bitmap
        val ocrText = try {
            val api = recognizer ?: VideoLearningArchive.createArabicOcr(this).also { recognizer = it }
            val softwareBitmap = if (bitmap.config == Bitmap.Config.ARGB_8888 && bitmap.isMutable) {
                bitmap
            } else {
                bitmap.copy(Bitmap.Config.ARGB_8888, false)
                    ?: throw IllegalStateException("تعذر تحويل لقطة اللعبة إلى صورة قابلة للتحليل.")
            }
            try {
                api.setImage(softwareBitmap)
                api.getUTF8Text().orEmpty()
            } finally {
                try { api.clear() } catch (_: Exception) { }
                if (softwareBitmap !== bitmap && !softwareBitmap.isRecycled) softwareBitmap.recycle()
            }
        } catch (_: Exception) {
            // Accessibility text remains usable if the optional local OCR engine is unavailable.
            ""
        }

        val rawText = (capture.accessibilityText + ocrText.lineSequence().toList())
            .map { it.trim() }
            .filter { it.isNotBlank() }
            .distinct()
            .take(500)
            .joinToString("\n")
        if (rawText.isBlank()) {
            recordGap(active, "لم يظهر نص قابل للقراءة داخل منطقة اللعبة.")
            return
        }

        val normalizedGameName = normalizeIdentity(active.gameName)
        val normalizedScreen = normalizeIdentity(rawText)
        if (normalizedGameName.isBlank() || !normalizedScreen.contains(normalizedGameName)) {
            recordGap(active, "اسم اللعبة المختارة غير ظاهر بوضوح؛ لم تُنسب هذه الشاشة إلى سجلها.")
            return
        }

        GameObservationStore.closeGap(this, active)
        val parsed = GameScreenParser.parse(rawText)
        val signatureBasis = listOf(
            capture.screenKind,
            parsed.winnerItem.orEmpty(),
            parsed.winnerName.orEmpty(),
            parsed.betCount?.toString().orEmpty(),
            parsed.betValues.joinToString(","),
            parsed.profit.orEmpty(),
            parsed.loss.orEmpty(),
            parsed.round.orEmpty()
        ).joinToString("|")
        val signature = sha256(normalizeIdentity(signatureBasis))
        val lastSignature = GameObservationStore.lastSignature(this)
        val lastObservedAt = GameObservationStore.lastObservedAt(this)
        val observedAt = System.currentTimeMillis()
        if (signature != lastSignature || observedAt - lastObservedAt >= HEARTBEAT_INTERVAL_MS) {
            GameObservationStore.appendObservation(
                this, active, capture.screenKind, rawText, parsed, signature, observedAt
            )
        }
        lastStatus = "مراقبة " + active.gameName + ": تم توثيق واجهة " +
            capture.screenKind + "؛ السجلات محفوظة محلياً."
        GameObservationStore.updateStatus(this, lastStatus)
        mainHandler.post { updateNotification(lastStatus) }
    }

    private fun recordGap(active: GameMonitorSession, reason: String) {
        GameObservationStore.startGap(this, active, reason)
        lastStatus = "مراقبة " + active.gameName + " مستمرة؛ فجوة قراءة: " + reason
        GameObservationStore.updateStatus(this, lastStatus)
        mainHandler.post { updateNotification(lastStatus) }
    }

    private fun scheduleNextSample() {
        mainHandler.removeCallbacks(sampleRunnable)
        if (isMonitoring && session != null) {
            mainHandler.postDelayed(sampleRunnable, SAMPLE_INTERVAL_MS)
        }
    }

    private fun finishSession(active: GameMonitorSession) {
        GameObservationStore.closeGap(this, active, active.deadlineAt)
        GameObservationStore.finishSession(this, active, active.deadlineAt)
        session = null
        lastStatus = "اكتملت 24 ساعة من مراقبة " + active.gameName +
            "؛ جارٍ إرسال السجل الكامل كملف واحد."
        GameObservationStore.updateStatus(this, lastStatus)
        updateNotification(lastStatus)
        mainHandler.removeCallbacks(sampleRunnable)
        sendPendingReport()
    }

    private fun sendPendingReport() {
        if (deliveryInFlight) return
        val pending = GameObservationStore.pendingReport(this) ?: return
        if (pending.optBoolean("deliveryUnknown")) {
            lastStatus = "تسليم التقرير غير محسوم؛ لن أعيد إرساله تلقائياً منعاً للتكرار."
            GameObservationStore.updateStatus(this, lastStatus)
            updateNotification(lastStatus)
            return
        }
        deliveryInFlight = true
        ioExecutor.execute {
            try {
                val sessionId = pending.optString("id")
                val gameName = pending.optString("gameName")
                val gameKey = pending.optString("gameKey")
                val startedAt = pending.optLong("startedAt")
                val endedAt = pending.optLong("endedAt")
                val logFile = pending.optString("file")
                val reportSession = GameMonitorSession(
                    id = sessionId,
                    gameKey = gameKey,
                    gameName = gameName,
                    startedAt = startedAt,
                    deadlineAt = endedAt,
                    logFile = logFile
                )
                val report = GameObservationStore.buildReport(this, reportSession, endedAt)
                val token = AgentCredentialStore.load(this)
                    ?: throw IllegalStateException("رمز اتصال الوكيل غير متاح لإرسال التقرير.")
                val response = PhoneAgentApi.submitGameMonitorReport(
                    token, sessionId, gameName, startedAt, endedAt, report
                )
                if (response.optBoolean("delivered")) {
                    GameObservationStore.markReportDelivered(this, sessionId)
                    lastStatus = "تم تأكيد إرسال تقرير " + gameName + " إلى Telegram."
                    GameObservationStore.updateStatus(this, lastStatus)
                    mainHandler.post {
                        isMonitoring = false
                        updateNotification(lastStatus)
                        stopForeground(STOP_FOREGROUND_REMOVE)
                        stopSelf()
                    }
                } else if (response.optBoolean("deliveryUnknown")) {
                    GameObservationStore.markReportDeliveryUnknown(this, sessionId)
                    lastStatus = "تعذر حسم وصول التقرير إلى Telegram؛ افحص المحادثة يدوياً قبل أي إعادة إرسال."
                    mainHandler.post {
                        isMonitoring = false
                        updateNotification(lastStatus)
                        stopForeground(STOP_FOREGROUND_REMOVE)
                        stopSelf()
                    }
                } else {
                    lastStatus = "التقرير محفوظ؛ الخادم لم يؤكد التسليم بعد. ستتم إعادة المحاولة."
                    GameObservationStore.updateStatus(this, lastStatus)
                    mainHandler.post {
                        updateNotification(lastStatus)
                        mainHandler.removeCallbacks(reportRetryRunnable)
                        mainHandler.postDelayed(reportRetryRunnable, REPORT_RETRY_INTERVAL_MS)
                    }
                }
            } catch (_error: Exception) {
                lastStatus = "تعذر تأكيد تسليم تقرير Telegram؛ بقي محفوظاً محلياً وستُعاد المحاولة."
                GameObservationStore.updateStatus(this, lastStatus)
                mainHandler.post {
                    updateNotification(lastStatus)
                    mainHandler.removeCallbacks(reportRetryRunnable)
                    mainHandler.postDelayed(reportRetryRunnable, REPORT_RETRY_INTERVAL_MS)
                }
            } finally {
                deliveryInFlight = false
            }
        }
    }

    private fun stopMonitoring(reason: String) {
        val active = session ?: GameObservationStore.activeSession(this)
        if (active != null) GameObservationStore.abortSession(this, active, reason)
        session = null
        isMonitoring = false
        mainHandler.removeCallbacks(sampleRunnable)
        mainHandler.removeCallbacks(reportRetryRunnable)
        lastStatus = reason
        GameObservationStore.updateStatus(this, reason)
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun notificationsAllowed(): Boolean =
        NotificationManagerCompat.from(this).areNotificationsEnabled()

    private fun createNotificationChannel() {
        getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CHANNEL_ID, "مراقبة ألعاب ياهلا", NotificationManager.IMPORTANCE_LOW).apply {
                description = "إشعار دائم يوضح حالة مراقبة واجهة اللعبة."
                setShowBadge(false)
            }
        )
    }

    private fun startAsForeground(notification: Notification) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val serviceType = if (Build.VERSION.SDK_INT >= 34) {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
            } else {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
            }
            ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, serviceType)
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
    }

    private fun buildNotification(message: String): Notification {
        val stopIntent = PendingIntent.getService(
            this, STOP_REQUEST_CODE,
            Intent(this, GameMonitoringService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val openIntent = PendingIntent.getActivity(
            this, OPEN_REQUEST_CODE, Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_menu_view)
            .setContentTitle("مراقبة ألعاب ياهلا")
            .setContentText(message)
            .setStyle(NotificationCompat.BigTextStyle().bigText(message))
            .setContentIntent(openIntent)
            .setOngoing(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .addAction(android.R.drawable.ic_media_pause, "إيقاف المراقبة", stopIntent)
            .build()
    }

    private fun updateNotification(message: String) {
        if (isMonitoring) getSystemService(NotificationManager::class.java)
            .notify(NOTIFICATION_ID, buildNotification(message))
    }

    override fun onTimeout(startId: Int, fgsType: Int) {
        val active = session ?: GameObservationStore.activeSession(this)
        if (active != null) {
            GameObservationStore.startGap(
                this, active,
                "أوقف Android خدمة dataSync بسبب حدّ مدة التشغيل في هذا الإصدار."
            )
        }
        isMonitoring = false
        lastStatus = "أوقف Android خدمة المراقبة بسبب حدّ مدة الخدمة؛ السجل محفوظ مع فجوة."
        GameObservationStore.updateStatus(this, lastStatus)
        mainHandler.removeCallbacks(sampleRunnable)
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf(startId)
    }

    override fun onDestroy() {
        val active = session ?: GameObservationStore.activeSession(this)
        if (active != null && isMonitoring) {
            GameObservationStore.startGap(this, active, "انقطاع أو إعادة تشغيل خدمة المراقبة.")
        }
        isMonitoring = false
        mainHandler.removeCallbacks(sampleRunnable)
        mainHandler.removeCallbacks(reportRetryRunnable)
        val apiToClose = recognizer
        recognizer = null
        if (apiToClose != null) {
            try {
                ioExecutor.execute { apiToClose.recycle() }
            } catch (_: Exception) {
                // The process is already shutting down; native resources will be reclaimed with it.
            }
        }
        ioExecutor.shutdown()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        const val ACTION_START = "net.ibnalarabstore.yaahlanagent.START_GAME_MONITOR"
        const val ACTION_STOP = "net.ibnalarabstore.yaahlanagent.STOP_GAME_MONITOR"
        const val EXTRA_GAME_KEY = "game_key"
        const val EXTRA_GAME_NAME = "game_name"
        private const val CHANNEL_ID = "yaahlan_game_monitor"
        private const val NOTIFICATION_ID = 7411
        private const val STOP_REQUEST_CODE = 7412
        private const val OPEN_REQUEST_CODE = 7413
        private const val SAMPLE_INTERVAL_MS = 2_500L
        private const val HEARTBEAT_INTERVAL_MS = 5 * 60 * 1000L
        private const val REPORT_RETRY_INTERVAL_MS = 5 * 60 * 1000L

        @Volatile var isMonitoring: Boolean = false
            private set
        @Volatile var lastStatus: String = "مراقبة الألعاب غير مفعّلة."
            private set

        fun start(context: android.content.Context, entry: GameCatalogEntry) {
            val intent = Intent(context, GameMonitoringService::class.java).apply {
                action = ACTION_START
                putExtra(EXTRA_GAME_KEY, entry.key)
                putExtra(EXTRA_GAME_NAME, entry.name)
            }
            androidx.core.content.ContextCompat.startForegroundService(context, intent)
        }

        fun stop(context: android.content.Context) {
            val intent = Intent(context, GameMonitoringService::class.java).setAction(ACTION_STOP)
            androidx.core.content.ContextCompat.startForegroundService(context, intent)
        }
    }

    private fun normalizeIdentity(value: String): String = value
        .lowercase()
        .replace(Regex("[\\u064B-\\u065F\\u0670]"), "")
        .replace("ـ", "")
        .replace('أ', 'ا').replace('إ', 'ا').replace('آ', 'ا').replace('ٱ', 'ا')
        .replace('ى', 'ي')
        .replace(Regex("\\s+"), " ")
        .trim()

    private fun sha256(value: String): String =
        MessageDigest.getInstance("SHA-256")
            .digest(value.toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it) }
}
