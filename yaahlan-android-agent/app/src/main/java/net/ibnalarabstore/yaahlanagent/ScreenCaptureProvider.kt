package net.ibnalarabstore.yaahlanagent

import android.graphics.Bitmap
import android.graphics.Rect
import android.media.ImageReader
import android.os.Handler
import android.os.Looper
import java.io.ByteArrayOutputStream

object ScreenCaptureProvider {
    private val handler = Handler(Looper.getMainLooper())
    @Volatile private var reader: ImageReader? = null
    @Volatile private var density: Float = 1f

    val isReady: Boolean get() = reader != null

    fun attach(imageReader: ImageReader?, screenDensity: Float) {
        reader = imageReader
        density = screenDensity.coerceAtLeast(1f)
    }

    fun detach() { reader = null }

    fun captureCrop(bounds: Rect, callback: (ByteArray?, String?) -> Unit) {
        acquireCrop(Rect(bounds), 0, callback)
    }

    fun captureFullFrame(callback: (ByteArray?) -> Unit) {
        val source = reader ?: run { callback(null); return }
        val image = try { source.acquireLatestImage() } catch (_: Exception) { null }
        if (image == null) { callback(null); return }
        var padded: Bitmap? = null
        var screen: Bitmap? = null
        var scaled: Bitmap? = null
        try {
            val plane = image.planes.firstOrNull() ?: throw IllegalStateException()
            padded = Bitmap.createBitmap(plane.rowStride / plane.pixelStride, image.height, Bitmap.Config.ARGB_8888)
            plane.buffer.rewind()
            padded.copyPixelsFromBuffer(plane.buffer)
            screen = Bitmap.createBitmap(padded, 0¶»§q«^