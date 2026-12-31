package net.ibnalarabstore.yaahlanagent

import android.content.Context
import android.graphics.Bitmap
import com.googlecode.tesseract.android.TessBaseAPI
import java.io.File
import java.security.MessageDigest

/**
 * One process-wide, serialized Tesseract instance. The verified Arabic model is packaged
 * by Gradle and copied to private app storage; screen pixels and OCR text never leave device.
 */
internal object ArabicOcrEngine {
    private const val MODEL_SHA256 =
        "e3206d3dc87fd50c24a0fb9f01838615911d25168f4e64415244b67d2bb3e729"
    private val lock = Any()
    private var api: TessBaseAPI? = null

    fun recognize(context: Context, bitmap: Bitmap): String = synchronized(lock) {
        val engine = api ?: create(context).also { api = it }
        // Accessibility screenshots may wrap a HARDWARE buffer. Tesseract/Leptonica
        // requires a mutable software ARGB_8888 bitmap, so normalize every input here.
        val ocrBitmap = if (bitmap.config == Bitmap.Config.ARGB_8888 && bitmap.isMutable) {
            bitmap
        } else {
            bitmap.copy(Bitmap.Config.ARGB_8888, true)
                ?: throw IllegalStateException("تعذر تحويل لقطة الشاشة إلى صورة ARGB_8888 قابلة للقراءة")
        }
        try {
            engine.setImage(ocrBitmap)
            engine.getUTF8Text().orEmpty()
        } finally {
            try { engine.clear() } catch (_: Exception) { }
            if (ocrBitmap !== bitmap) ocrBitmap.recycle()
        }
    }

    fun close() = synchronized(lock) {
        try { api?.recycle() } catch (_: Exception) { }
        api = null
    }

    private fun create(context: Context): TessBaseAPI {
        val root = File(context.filesDir, "tesseract")
        val data = File(root, "tessdata")
        check(data.isDirectory || data.mkdirs()) { "تعذر إنشاء مجلد بيانات OCR المحلي." }
        val model = File(data, "ara.traineddata")
        if (!model.isFile || sha256(model) != MODEL_SHA256) {
            val temporary = File(data, "ara.traineddata.part")
            try {
                context.assets.open("tessdata/ara.traineddata").use { input ->
                    temporary.outputStream().buffered().use { output -> input.copyTo(output) }
                }
                check(temporary.isFile && temporary.length() > 1_000_000L &&
                    sha256(temporary) == MODEL_SHA256
                ) { "ملف نموذج OCR العربي غير مكتمل أو فشل التحقق من سلامته." }
                if (model.exists()) check(model.delete()) { "تعذر استبدال نموذج OCR العربي التالف." }
                check(temporary.renameTo(model)) { "تعذر تثبيت نموذج OCR العربي." }
            } finally {
                temporary.delete()
            }
        }
        val recognizer = TessBaseAPI()
        if (!recognizer.init(root.absolutePath, "ara")) {
            recognizer.recycle()
            throw IllegalStateException("تعذر تهيئة محرّك التعرّف المحلي للعربية.")
        }
        return recognizer
    }

    private fun sha256(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().buffered().use { input ->
            val buffer = ByteArray(64 * 1024)
            while (true) {
                val count = input.read(buffer)
                if (count < 0) break
                digest.update(buffer, 0, count)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }
}
