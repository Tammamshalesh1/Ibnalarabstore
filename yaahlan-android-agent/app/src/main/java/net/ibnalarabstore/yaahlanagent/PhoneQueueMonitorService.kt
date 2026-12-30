package net.ibnalarabstore.yaahlanagent

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.Executors
import org.json.JSONArray

/** User-started foreground monitor that receives and executes queued Yaahlan orders on this phone. */
class PhoneQueueMonitorService : Service() {
    private val mainHandler = Handler(Looper.getMainLooper())
    private val ioExecutor = Executors.newSingleThreadExecutor()
    private var pollInFlight = false
    private var cpuWakeLock: PowerManager.WakeLock? = null
    private val diagnosticsLock = Any()
    @Volatile private var diagnosticsUploadInFlight = false

    private val pollRunnable = object : Runnable {
        override fun run() = pollQueue()
    }

    override fun onCreate() {
        super.onCreate()
        createNotificationChannels()
        acquireCpuWakeLock()
        isMonitoring = true
        lastStatus = "بدأت المراقبة؛ جارٍ الاتصال بالطابور."
        startAsForeground(buildForegroundNotification(lastStatus))
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopMonitoring()
            return START_NOT_STICKY
        }
        mainHandler.removeCallbacks(pollRunnable)
        mainHandler.post(pollRunnable)
        return START_STICKY
    }

    private fun startAsForeground(notification: Notification) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ServiceCompat.startForeground(this, FOREGROUND_NOTIFICATION_ID, notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        } else {
            startForeground(FOREGROUND_NOTIFICATION_ID, notification)
        }
    }

    private fun acquireCpuWakeLock() {
        val powerManager = getSystemService(PowerManager::class.java)
        cpuWakeLock = powerManager.newWakeLock(
            PowerManager.PARTIAL_WAKE_LOCK,
            "IbnAlArabStore:YaahlanQueueMonitor"
        ).apply {
            setReferenceCounted(false)
            acquire(WAKE_LOCK_TIMEOUT_MS)
        }
    }

    private fun refreshCpuWakeLock() {
        val lock = cpuWakeLock
        if (lock == null) {
            acquireCpuWakeLock()
            return
        }
        if (lock.isHeld) lock.release()
        lock.acquire(WAKE_LOCK_TIMEOUT_MS)
    }

    private fun releaseCpuWakeLock() {
        cpuWakeLock?.let { if (it.isHeld) it.release() }
        cpuWakeLock = null
    }

    private fun pollQueue() {
        if (isMonitoring) refreshCpuWakeLock()
        if (!notificationsAllowed()) {
            stopMonitoring("توقفت المراقبة لأن إشعاراتها لم تعد مفعّلة.")
            return
        }
        if (pollInFlight) {
            scheduleNextPoll()
            return
        }
        pollInFlight = true
        ioExecutor.execute {
            try {
                val token = PhoneAgentApi.ensureFreshAccessToken(this)
                mainHandler.post { flushDiagnostics() }
                var cursor: PhoneQueueCursor? = null
                var processedCount = 0
                var newlyReceivedCount = 0
                var waitingCount = 0
                var failedCount = 0
                var pageNumber = 0

                // Drain every server page in chronological order. A low-balance or
                // otherwise waiting order is isolated; it never blocks later orders.
                do {
                    val page = PhoneAgentApi.readPendingOrders(token, cursor)
                    pageNumber += 1
                    for (order in page.items) {
                        try {
                            val receipt = PhoneAgentApi.acknowledgeOrder(token, order.orderId)
                            if (!receipt.optBoolean("alreadyReceived", false)) newlyReceivedCount += 1
                            val execution = PhoneOrderExecutionCoordinator.execute(token, order) { progress ->
                                // Keep useful progress without flooding the main thread
                                // or the diagnostics queue during large backlogs.
                                if (progress.contains("خطأ", true) ||
                                    progress.contains("تعذر", true) ||
                                    progress.contains("رصيد", true)) {
                                    mainHandler.post { recordStage("طلب ${order.orderId}: $progress") }
                                }
                            }
                            processedCount += 1
                            if (execution.state == "waiting" || execution.state == "blocked" ||
                                execution.state == "uncertain") {
                                waitingCount += 1
                                mainHandler.post {
                                    recordStage("توقف الطلب ${order.orderId} دون تعطيل بقية الطابور: ${execution.message}")
                                }
                            } else {
                                mainHandler.post {
                                    recordStage("اكتملت دورة الطلب ${order.orderId}: ${execution.message}")
                                }
                            }
                        } catch (orderError: Exception) {
                            failedCount += 1
                            mainHandler.post {
                                recordStage("تعذر إكمال دورة الطلب ${order.orderId}: ${orderError.message ?: orderError.javaClass.simpleName}")
                            }
                            // Continue with the next chronological order. The failed
                            // order remains server-visible for a safe retry next poll.
                        }
                    }
                    cursor = page.nextCursor
                } while (cursor != null)

                if (newlyReceivedCount > 0) {
                    showQueueAlert(newlyReceivedCount, false)
                }
                mainHandler.post {
                    pollInFlight = false
                    val time = SimpleDateFormat("HH:mm:ss", Locale.getDefault()).format(Date())
                    lastStatus = "المراقبة نشطة — آخر تفريغ $time — عولج $processedCount طلباً، معلّق $waitingCount، تعذر $failedCount — صفحات $pageNumber."
                    updateForegroundNotification(lastStatus)
                    scheduleNextPoll()
                }
            } catch (error: Exception) {
                mainHandler.post {
                    pollInFlight = false
                    lastStatus = "المراقبة مستمرة؛ تعذر الاتصال وسيُعاد الفحص بعد دقيقة."
                    updateForegroundNotification(lastStatus)
                    scheduleNextPoll()
                }
            }
        }
    }

    private fun recordStage(stage: String) {
        val time = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSSXXX", Locale.US).format(Date())
        val line = "$time — ${stage.replace('\n', ' ').take(260)}"
        val prefs = getSharedPreferences("yaahlan_stage_diagnostics", MODE_PRIVATE)
        synchronized(diagnosticsLock) {
            val existing = try { JSONArray(prefs.getString("pending_upload", "[]") ?: "[]") } catch (_: Exception) { JSONArray() }
            val updated = JSONArray()
            val first = (existing.length() - 199).coerceAtLeast(0)
            for (index in first until existing.length()) updated.put(existing.optString(index))
            updated.put(line)
            prefs.edit().putString("pending_upload", updated.toString()).apply()
        }
        lastStatus = "المراقبة نشطة — جارٍ إرسال سجل التشخيص إلى الخادم."
        updateForegroundNotification(lastStatus)
        flushDiagnostics()
    }

    /** Upload only technical stage/error strings; failed batches stay queued for retry. */
    private fun flushDiagnostics() {
        synchronized(diagnosticsLock) {
            if (diagnosticsUploadInFlight) return
            diagnosticsUploadInFlight = true
        }
        ioExecutor.execute {
            try {
                val token = PhoneAgentApi.ensureFreshAccessToken(this)
                val prefs = getSharedPreferences("yaahlan_stage_diagnostics", MODE_PRIVATE)
                val batch = synchronized(diagnosticsLock) {
                    val stored = try { JSONArray(prefs.getString("pending_upload", "[]") ?: "[]") } catch (_: Exception) { JSONArray() }
                    (0 until minOf(stored.length(), 40)).map { stored.optString(it) }.filter { it.isNotBlank() }
                }
                if (batch.isEmpty()) return@execute
                PhoneAgentApi.submitDiagnostics(token, batch)
                synchronized(diagnosticsLock) {
                    val stored = try { JSONArray(prefs.getString("pending_upload", "[]") ?: "[]") } catch (_: Exception) { JSONArray() }
                    val remaining = JSONArray()
                    for (index in batch.size until stored.length()) remaining.put(stored.optString(index))
                    prefs.edit().putString("pending_upload", remaining.toString()).apply()
                }
            } catch (_: Exception) {
                // Retain all unsent records; the next poll retries them.
            } finally {
                synchronized(diagnosticsLock) { diagnosticsUploadInFlight = false }
            }
        }
    }

    private fun notificationsAllowed(): Boolean {
        if (!NotificationManagerCompat.from(this).areNotificationsEnabled()) return false
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = getSystemService(NotificationManager::class.java)
                .getNotificationChannel(MONITOR_CHANNEL_ID)
            if (channel?.importance == NotificationManager.IMPORTANCE_NONE) return false
        }
        return true
    }

    private fun scheduleNextPoll() {
        mainHandler.removeCallbacks(pollRunnable)
        if (isMonitoring) mainHandler.postDelayed(pollRunnable, POLL_INTERVAL_MS)
    }

    private fun createNotificationChannels() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel(
            MONITOR_CHANNEL_ID, "مراقبة طابور ياهلا", NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = "إشعار دائم يوضح حالة مراقبة طلبات ياهلا شات."
            setShowBadge(false)
        })
        manager.createNotificationChannel(NotificationChannel(
            ALERT_CHANNEL_ID, "تنبيهات طلبات ياهلا", NotificationManager.IMPORTANCE_DEFAULT
        ).apply {
            description = "تنبيه عند اكتشاف طلبات تنتظر المراجعة."
        })
    }

    private fun buildForegroundNotification(message: String): Notification {
        val stopPendingIntent = PendingIntent.getService(this, STOP_REQUEST_CODE,
            Intent(this, PhoneQueueMonitorService::class.java).apply { action = ACTION_STOP },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val openPendingIntent = PendingIntent.getActivity(this, OPEN_REQUEST_CODE,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        return NotificationCompat.Builder(this, MONITOR_CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_popup_sync)
            .setContentTitle("وكيل ابن العرب ستور")
            .setContentText(message)
            .setStyle(NotificationCompat.BigTextStyle().bigText(message))
            .setContentIntent(openPendingIntent)
            .setOngoing(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .addAction(android.R.drawable.ic_media_pause, "إيقاف المراقبة", stopPendingIntent)
            .build()
    }

    private fun updateForegroundNotification(message: String) {
        if (isMonitoring) getSystemService(NotificationManager::class.java)
            .notify(FOREGROUND_NOTIFICATION_ID, buildForegroundNotification(message))
    }

    private fun showQueueAlert(newCount: Int, initialSnapshot: Boolean) {
        val message = if (initialSnapshot) {
            "تم العثور على $newCount طلب في الطابور؛ جارٍ تأكيد الاستلام لدى الخادم."
        } else {
            "تم استلام $newCount طلب جديد وتأكيده لدى الخادم؛ جارٍ التحقق قبل المتابعة."
        }
        val openPendingIntent = PendingIntent.getActivity(this, OPEN_REQUEST_CODE,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val notification = NotificationCompat.Builder(this, ALERT_CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle("ابن العرب ستور — طلبات ياهلا")
            .setContentText(message)
            .setStyle(NotificationCompat.BigTextStyle().bigText(message))
            .setAutoCancel(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(openPendingIntent)
            .build()
        getSystemService(NotificationManager::class.java).notify(ALERT_NOTIFICATION_ID, notification)
    }

    private fun stopMonitoring(reason: String = "المراقبة متوقفة بناءً على طلبك.") {
        isMonitoring = false
        lastStatus = reason
        mainHandler.removeCallbacks(pollRunnable)
        releaseCpuWakeLock()
        stopService(Intent(this, YaahlanScreenCaptureService::class.java).apply {
            action = YaahlanScreenCaptureService.ACTION_STOP
        })
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onTimeout(startId: Int, fgsType: Int) {
        isMonitoring = false
        lastStatus = "أوقف Android المراقبة بسبب حدّ مدة خدمة المزامنة؛ أعد تشغيلها من التطبيق."
        releaseCpuWakeLock()
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf(startId)
    }

    override fun onDestroy() {
        if (isMonitoring) lastStatus = "المراقبة متوقفة."
        isMonitoring = false
        mainHandler.removeCallbacks(pollRunnable)
        ioExecutor.shutdownNow()
        releaseCpuWakeLock()
        stopService(Intent(this, YaahlanScreenCaptureService::class.java).apply {
            action = YaahlanScreenCaptureService.ACTION_STOP
        })
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        const val ACTION_STOP = "net.ibnalarabstore.yaahlanagent.STOP_QUEUE_MONITOR"
        private const val MONITOR_CHANNEL_ID = "yaahlan_queue_monitor"
        private const val ALERT_CHANNEL_ID = "yaahlan_queue_alerts"
        private const val FOREGROUND_NOTIFICATION_ID = 7401
        private const val ALERT_NOTIFICATION_ID = 7402
        private const val STOP_REQUEST_CODE = 7403
        private const val OPEN_REQUEST_CODE = 7404
        private const val POLL_INTERVAL_MS = 60_000L
        private const val WAKE_LOCK_TIMEOUT_MS = 180_000L

        @Volatile var isMonitoring: Boolean = false
            private set
        @Volatile var lastStatus: String = "المراقبة غير مفعّلة."
            private set
    }
}

