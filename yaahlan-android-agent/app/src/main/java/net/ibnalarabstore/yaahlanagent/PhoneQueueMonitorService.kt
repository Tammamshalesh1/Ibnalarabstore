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

/** User-started foreground monitor for the existing read-only phone queue endpoint. */
class PhoneQueueMonitorService : Service() {
    private val mainHandler = Handler(Looper.getMainLooper())
    private val ioExecutor = Executors.newSingleThreadExecutor()
    private var pollInFlight = false
    private var cpuWakeLock: PowerManager.WakeLock? = null
    private var previousOrderIds: Set<String>? = null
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
        lastStatus = "بدأت المراقبة؛ ض��q�^