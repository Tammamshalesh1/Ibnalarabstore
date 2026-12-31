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
    @Volatile private var expectedWidth: Int = 0
    @Volatile private var expectedHeight: Int = 0

    val isReady: Boolean get() = reader != null

    fun attach(imageReader: ImageReader?, screenDensity: Float, screenWidth: Int, screenHeight: Int) {
        reader = imageReader
        density = screenDensity.coerceAtLeast(1f)
        expectedWidth = screenWidth
        expectedHeight = screenHeight
    }

    fun detach() {
        reader = null
        expectedWidth = 0
        expectedHeight = 0
    }

    fun captureCrop(bounds: Rect, callback: (ByteArray?, String?) -> Unit) {
        acquireCrop(Rect(bounds), 0, callback)
    }

    /** Returns a fresh full-resolution frame for on-device OCR on API 26–29. */
    fun captureFullBitmap(callback: (Bitmap?) -> Unit) {
        acquireFullBitmap(0, callback)
    }

    private fun acquireFullBitmap(attempt: Int, callback: (Bitmap?) -> Unit) {
        val source = reader ?: run { callback(null); return }
        val image = try { source.acquireLatestImage() } catch (_: Exception) { null }
        if (image == null) {
            if (attempt < 12) handler.postDelayed({ acquireFullBitmap(attempt + 1, callback) }, 80L)
            else callback(null)
            return
        }
        var padded: Bitmap? = null
        try {
            val plane = image.planes.firstOrNull()
                ?: throw IllegalStateException("بيانات لقطة الشاشة غير متاحة.")
            val paddedWidth = plane.rowStride / plane.pixelStride
            padded = Bitmap.createBitmap(paddedWidth, image.height, Bitmap.Config.ARGB_8888)
            plane.buffer.rewind()
            padded.copyPixelsFromBuffer(plane.buffer)
            val frame = Bitmap.createBitmap(padded, 0, 0, image.width, image.height)
            callback(frame)
        } catch (_: Exception) {
            callback(null)
        } finally {
            image.close()
            padded?.recycle()
        }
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
            screen = Bitmap.createBitmap(padded, 0, 0, image.width, image.height)
            val width = minOf(480, screen.width)
            val height = (screen.height * width.toFloat() / screen.width).toInt().coerceAtLeast(1)
            scaled = Bitmap.createScaledBitmap(screen, width, height, true)
            var quality = 48
            var bytes: ByteArray
            do {
                val output = ByteArrayOutputStream()
                scaled.compress(Bitmap.CompressFormat.JPEG, quality, output)
                bytes = output.toByteArray()
                quality -= 8
            } while (bytes.size > 64 * 1024 && quality >= 16)
            callback(bytes.takeIf { it.size in 100..(64 * 1024) })
        } catch (_: Exception) { callback(null) }
        finally {
            image.close()
            scaled?.recycle()
            screen?.recycle()
            padded?.recycle()
        }
    }

    private fun acquireCrop(bounds: Rect, attempt: Int, callback: (ByteArray?, String?) -> Unit) {
        val source = reader
        if (source == null) {
            callback(null, "إذن تصوير الشاشة غير نشط.")
            return
        }
        val image = try { source.acquireLatestImage() } catch (_: Exception) { null }
        if (image == null) {
            if (attempt < 20) handler.postDelayed({ acquireCrop(bounds, attempt + 1, callback) }, 100)
            else callback(null, "لم تصل لقطة شاشة حديثة من Android.")
            return
        }
        var padded: Bitmap? = null
        var screen: Bitmap? = null
        var cropped: Bitmap? = null
        try {
            val plane = image.planes.firstOrNull()
                ?: throw IllegalStateException("بيانات لقطة الشاشة غير متاحة.")
            val pixelStride = plane.pixelStride
            val rowStride = plane.rowStride
            val paddedWidth = rowStride / pixelStride
            padded = Bitmap.createBitmap(paddedWidth, image.height, Bitmap.Config.ARGB_8888)
            plane.buffer.rewind()
            padded.copyPixelsFromBuffer(plane.buffer)
            screen = Bitmap.createBitmap(padded, 0, 0, image.width, image.height)
            if (!HistoryEvidenceMatcher.isScreenCoordinateSpaceCompatible(
                    expectedWidth, expectedHeight, screen.width, screen.height
                ) || bounds.left < 0 || bounds.top < 0 ||
                bounds.right > screen.width || bounds.bottom > screen.height
            ) {
                throw IllegalStateException("تغيرت أبعاد الشاشة؛ أُلغي قص الإثبات لمنع التقاط منطقة خاطئة.")
            }
            val crop = Rect(bounds)
            val padding = (16 * density).toInt()
            crop.inset(-padding, -padding)
            crop.left = crop.left.coerceIn(0, screen.width)
            crop.top = crop.top.coerceIn(0, screen.height)
            crop.right = crop.right.coerceIn(0, screen.width)
            crop.bottom = crop.bottom.coerceIn(0, screen.height)
            if (!HistoryEvidenceMatcher.isSafeProofCrop(
                    crop.width(), crop.height(), screen.width, screen.height
                )) {
                throw IllegalStateException("منطقة الإثبات واسعة أو غير صالحة.")
            }
            cropped = Bitmap.createBitmap(screen, crop.left, crop.top, crop.width(), crop.height())
            val output = ByteArrayOutputStream()
            cropped.compress(Bitmap.CompressFormat.PNG, 100, output)
            val bytes = output.toByteArray()
            if (bytes.size !in 100..(600 * 1024)) {
                throw IllegalStateException("حجم صورة الإثبات خارج الحد الآمن.")
            }
            callback(bytes, null)
        } catch (error: Exception) {
            callback(null, error.message ?: "تعذر تجهيز إثبات الشاشة.")
        } finally {
            image.close()
            cropped?.recycle()
            screen?.recycle()
            padded?.recycle()
        }
    }
}

