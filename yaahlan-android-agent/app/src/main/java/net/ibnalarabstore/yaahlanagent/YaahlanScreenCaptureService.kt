package net.ibnalarabstore.yaahlanagent

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat

class YaahlanScreenCaptureService : Service() {
    private var projection: MediaProjection? = null
    private var display: VirtualDisplay? = null
    private var reader: ImageReader? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) { stopSelf(); return START_NOT_STICKY }
        startForegroundCaptureNotification()
        try {
            val code = intent?.getIntExtra(EXTRA_RESULT_CODE, 0) ?: 0
            val data = if (Build.VERSION.SDK_INT >= 33) {
                intent?.getParcelableExtra(EXTRA_RESULT_DATA, Intent::class.java)
            } else {
                @Suppress("DEPRECATION")
                intent?.getParcelableExtra(EXTRA_RESULT_DATA) as? Intent
            } ?: throw IllegalStateException("لم يصل إذن التقاط الشاشة.")
            projection = getSystemService(MediaProjectionManager::class.java).getMediaProjection(code, data)
            val metrics = resources.displayMetrics
            val width = metrics.widthPixels
            val height = metrics.heightPixels
            reader = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 3)
            projection?.registerCallback(object : MediaProjection.Callback() {
                override fun onStop() {
                    ScreenCaptureProvider.detach()
                    stopSelf()
                }
            }, Handler(Looper.getMainLooper()))
            display = projection?.createVirtualDisplay(
                "IbnAlArabYaahlanProof", width, height, metrics.densityDpi,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                reader?.surface, null, Handler(Looper.getMainLooper())
            )
            ScreenCaptureProvider.attach(reader, metrics.density, width, height)
        } catch (_: Exception) {
            ScreenCaptureProvider.detach()
            stopSelf()
        }
        return START_NOT_STICKY
    }

    private fun startForegroundCaptureNotification() {
        val channelId = "yaahlan_screen_capture"
        val manager = getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= 26) {
            manager.createNotificationChannel(NotificationChannel(
                channelId, "إثبات شحن ياهلا", NotificationManager.IMPORTANCE_LOW
            ).apply { setShowBadge(false) })
        }
        val notification: Notification = NotificationCompat.Builder(this, channelId)
            .setSmallIcon(android.R.drawable.ic_menu_camera)
            .setContentTitle("وسيط ياهلا")
            .setContentText("التقاط إثبات مقصوص عند نجاح الشحن فقط")
            .setOngoing(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .build()
        if (Build.VERSION.SDK_INT >= 29) {
            ServiceCompat.startForeground(this, NOTIFICATION_ID, notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)
        } else startForeground(NOTIFICATION_ID, notification)
    }

    override fun onDestroy() {
        ScreenCaptureProvider.detach()
        display?.release()
        display = null
        projection?.stop()
        projection = null
        reader?.close()
        reader = null
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        const val ACTION_START = "net.ibnalarabstore.yaahlanagent.START_SCREEN_CAPTURE"
        const val ACTION_STOP = "net.ibnalarabstore.yaahlanagent.STOP_SCREEN_CAPTURE"
        const val EXTRA_RESULT_CODE = "projection_result_code"
        const val EXTRA_RESULT_DATA = "projection_result_data"
        private const val NOTIFICATION_ID = 7405
    }
}

