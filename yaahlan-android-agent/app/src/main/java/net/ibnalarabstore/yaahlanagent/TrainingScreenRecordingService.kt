package net.ibnalarabstore.yaahlanagent

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.MediaRecorder
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.IBinder
import android.os.Handler
import android.os.Looper
import android.util.DisplayMetrics
import android.view.WindowManager
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import java.io.File

class TrainingScreenRecordingService : Service() {
    private var projection: MediaProjection? = null
    private var virtualDisplay: VirtualDisplay? = null
    private var recorder: MediaRecorder? = null
    private var outputFile: File? = null
    @Volatile private var finishing = false

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            if (recorder == null) {
                getSharedPreferences("training_recording", MODE_PRIVATE).edit()
                    .putString("state", "not_recording").putString("last_error", "لا يوجد تسجيل نشط لإيقافه").apply()
            } else {
                finishRecording()
            }
            stopSelf()
            return START_NOT_STICKY
        }
        if (recorder != null) return START_NOT_STICKY
        finishing = false
        getSharedPreferences("training_recording", MODE_PRIVATE).edit()
            .putString("state", "starting").putString("last_error", "").apply()
        startRecordingNotification()
        try {
            val resultCode = intent?.getIntExtra(EXTRA_RESULT_CODE, 0) ?: 0
            val resultData = if (Build.VERSION.SDK_INT >= 33) intent?.getParcelableExtra(EXTRA_RESULT_DATA, Intent::class.java) else {
                @Suppress("DEPRECATION")
                intent?.getParcelableExtra(EXTRA_RESULT_DATA) as? Intent
            } ?: throw IllegalStateException("لم يصل إذن تسجيل الشاشة")
            projection = getSystemService(MediaProjectionManager::class.java).getMediaProjection(resultCode, resultData)
            projection!!.registerCallback(object : MediaProjection.Callback() {
                override fun onStop() {
                    finishRecording()
                    stopSelf()
                }
            }, Handler(Looper.getMainLooper()))
            VideoLearningArchive.beginRecordingSession(this)
            val metrics = DisplayMetrics()
            @Suppress("DEPRECATION")
            (getSystemService(WINDOW_SERVICE) as WindowManager).defaultDisplay.getRealMetrics(metrics)
            val width = (metrics.widthPixels / 2) * 2
            val height = (metrics.heightPixels / 2) * 2
            val dir = File(filesDir, "learning-videos").apply { mkdirs() }
            outputFile = File(dir, "screen_${System.currentTimeMillis()}.mp4")
            val mediaRecorder = if (Build.VERSION.SDK_INT >= 31) MediaRecorder(this) else {
                @Suppress("DEPRECATION")
                MediaRecorder()
            }
            recorder = mediaRecorder
            mediaRecorder.setVideoSource(MediaRecorder.VideoSource.SURFACE)
            mediaRecorder.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
            mediaRecorder.setVideoEncoder(MediaRecorder.VideoEncoder.H264)
            mediaRecorder.setVideoEncodingBitRate(4_000_000)
            mediaRecorder.setVideoFrameRate(24)
            mediaRecorder.setVideoSize(width, height)
            mediaRecorder.setOutputFile(outputFile!!.absolutePath)
            mediaRecorder.prepare()
            virtualDisplay = projection!!.createVirtualDisplay(
                "IbnAlArabTrainingRecording", width, height, metrics.densityDpi,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, mediaRecorder.surface, null, null
            )
            mediaRecorder.start()
            getSharedPreferences("training_recording", MODE_PRIVATE).edit()
                .putString("state", "recording").putLong("started_at", System.currentTimeMillis()).apply()
            return START_NOT_STICKY
        } catch (e: Exception) {
            getSharedPreferences("training_recording", MODE_PRIVATE).edit()
                .putString("state", "error").putString("last_error", e.message ?: e.javaClass.simpleName).apply()
            finishRecording()
            stopSelf()
            return START_NOT_STICKY
        }
    }

    private fun startRecordingNotification() {
        val channelId = "training_screen_recording"
        if (Build.VERSION.SDK_INT >= 26) {
            val channel = NotificationChannel(channelId, "تسجيل شاشة التعلّم", NotificationManager.IMPORTANCE_LOW)
            getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        }
        val notification = NotificationCompat.Builder(this, channelId)
            .setSmallIcon(android.R.drawable.presence_video_online)
            .setContentTitle("وسيط ياأهلان")
            .setContentText("تسجيل الشاشة للتعلّم — اضغط إيقاف التسجيل من التطبيق عند الانتهاء")
            .setOngoing(true).build()
        if (Build.VERSION.SDK_INT >= 29) ServiceCompat.startForeground(this, 8204, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)
        else startForeground(8204, notification)
    }

    private fun finishRecording() {
        if (finishing) return
        if (recorder == null && outputFile == null && projection == null && virtualDisplay == null) {
            finishing = true
            stopForeground(STOP_FOREGROUND_REMOVE)
            return
        }
        finishing = true
        try { recorder?.stop() } catch (_: Exception) { }
        try { recorder?.reset(); recorder?.release() } catch (_: Exception) { }
        recorder = null
        try { virtualDisplay?.release() } catch (_: Exception) { }
        virtualDisplay = null
        try { projection?.stop() } catch (_: Exception) { }
        projection = null
        val file = outputFile
        val prefs = getSharedPreferences("training_recording", MODE_PRIVATE)
        if (file != null && file.exists() && file.length() > 4096L) {
            try {
                val recordId = VideoLearningArchive.registerRecordedFile(this, file)
                prefs.edit().putString("last_file", file.absolutePath)
                    .putString("last_record_id", recordId).putLong("last_file_bytes", file.length())
                    .putString("state", "saved").putString("last_error", "").apply()
            } catch (e: Exception) {
                prefs.edit().putString("state", "error")
                    .putString("last_error", e.message ?: e.javaClass.simpleName).apply()
            }
        } else {
            file?.delete()
            VideoLearningArchive.cancelRecordingSession(this)
            if (prefs.getString("state", "") != "error") {
                prefs.edit().putString("state", "error")
                    .putString("last_error", "التسجيل لم ينتج ملف فيديو صالحاً").apply()
            }
        }
        outputFile = null
        stopForeground(STOP_FOREGROUND_REMOVE)
    }

    override fun onDestroy() { finishRecording(); super.onDestroy() }
    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        const val ACTION_START = "net.ibnalarabstore.yaahlanagent.TRAINING_RECORD_START"
        const val ACTION_STOP = "net.ibnalarabstore.yaahlanagent.TRAINING_RECORD_STOP"
        const val EXTRA_RESULT_CODE = "training_result_code"
        const val EXTRA_RESULT_DATA = "training_result_data"
    }
}
