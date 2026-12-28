package net.ibnalarabstore.yaahlanagent

import android.content.Context
import android.graphics.Bitmap
import com.googlecode.tesseract.android.TessBaseAPI
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

data class LocalOcrWord(
    val text: String,
    val left: Int,
    val top: Int,
    val right: Int,
    val bottom: Int,
    val confidence: Int
)

data class LocalOcrResult(val text: String, val words: List<LocalOcrWord>)

/**
 * Offline Arabic + English OCR for Android 8+.
 *
 * The two small tessdata_fast models are downloaded once over HTTPS, verified against
 * their pinned Git blob SHA-1 values, and retained in app-private storage. All image
 * recognition thereafter runs on-device; screenshots and OCR text are never uploaded.
 */
object LocalArabicOcr {
    private const val DATA_DIR = "tesseract"
    private const val TESSDATA_DIR = "tessdata"
    private const val REPOSITORY_REVISION = "87416418657359cb625c412a48b6e1d6d41c29bd"
    private data class Model(val name: String, val size: Long, val gitBlobSha: String)

    private val models = listOf(
        Model("ara.traineddata", 1_432_056L, "c8d129c67821c1592cac46836686b057ecc203dc"),
        Model("eng.traineddata", 4_113_088L, "bbef4675053b5b468cdb477053e28b1c698ba08e")
    )

    private val lock = Any()
    private var api: TessBaseAPI? = null
    @Volatile private var ready = false

    fun isReady(context: Context): Boolean =
        ready || models.all { modelFile(context, it).isFile && modelFile(context, it).length() == it.size }

    fun recognize(context: Context, bitmap: Bitmap): String =
        recognizeDetailed(context, bitmap).text

    fun recognizeDetailed(context: Context, bitmap: Bitmap): LocalOcrResult = synchronized(lock) {
        ensureModels(context)
        val engine = api ?: TessBaseAPI().also { instance ->
            val initialized = instance.init(
                File(context.filesDir, DATA_DIR).absolutePath,
                "ara+eng",
                TessBaseAPI.OEM_LSTM_ONLY
            )
            check(initialized) { "تعذر تهيئة محرك OCR العربي المحلي." }
            api = instance
            ready = true
        }
        engine.setPageSegMode(TessBaseAPI.PageSegMode.PSM_AUTO)
        engine.setImage(bitmap)
        try {
            val text = engine.getUTF8Text().orEmpty().trim()
            val hocr = engine.getHOCRText(0).orEmpty()
            LocalOcrResult(text, parseWords(hocr))
        } finally {
            engine.clear()
        }
    }

    internal fun parseWords(hocr: String): List<LocalOcrWord> {
        val pattern = Regex(
            """<span[^>]*class=['"]ocrx_word['"][^>]*title=['"]bbox\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+);\s*x_wconf\s+(\d+)['"][^>]*>(.*?)</span>""",
            setOf(RegexOption.IGNORE_CASE, RegexOption.DOT_MATCHES_ALL)
        )
        return pattern.findAll(hocr).mapNotNull { match ->
            val values = (1..5).map { match.groupValues[it].toIntOrNull() ?: -1 }
            if (values.any { it < 0 }) return@mapNotNull null
            val (left, top, right, bottom, confidence) = values
            val text = match.groupValues[6]
                .replace(Regex("<[^>]+>"), "")
                .replace("&amp;", "&")
                .replace("&quot;", "\"")
                .replace("&#39;", "'")
                .replace("&lt;", "<")
                .replace("&gt;", ">")
                .trim()
            if (text.isBlank() || confidence < 35 || right <= left || bottom <= top) null
            else LocalOcrWord(text, left, top, right, bottom, confidence)
        }.toList()
    }

    fun close() = synchronized(lock) {
        try { api?.recycle() } catch (_: Exception) { }
        api = null
        ready = false
    }

    private fun ensureModels(context: Context) {
        val tessdata = File(File(context.filesDir, DATA_DIR), TESSDATA_DIR)
        check(tessdata.exists() || tessdata.mkdirs()) { "تعذر إنشاء مجلد نماذج OCR المحلي." }
        for (model in models) {
            val target = File(tessdata, model.name)
            if (target.isFile && target.length() == model.size && gitBlobSha(target) == model.gitBlobSha) continue
            target.delete()
            val temp = File(tessdata, model.name + ".download")
            temp.delete()
            val url = URL("https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/$REPOSITORY_REVISION/${model.name}")
            val connection = (url.openConnection() as HttpURLConnection).apply {
                connectTimeout = 15_000
                readTimeout = 60_000
                instanceFollowRedirects = true
                setRequestProperty("User-Agent", "IbnAlArabStore-YaahlanAgent")
            }
            try {
                check(connection.responseCode == HttpURLConnection.HTTP_OK) {
                    "تعذر تنزيل نموذج OCR المحلي (${model.name}): HTTP ${connection.responseCode}"
                }
                connection.inputStream.use { input ->
                    temp.outputStream().use { output ->
                        val buffer = ByteArray(32 * 1024)
                        var total = 0L
                        while (true) {
                            val count = input.read(buffer)
                            if (count < 0) break
                            total += count
                            check(total <= model.size) { "حجم نموذج OCR أكبر من المتوقع." }
                            output.write(buffer, 0, count)
                        }
                    }
                }
            } finally {
                connection.disconnect()
            }
            check(temp.isFile && temp.length() == model.size && gitBlobSha(temp) == model.gitBlobSha) {
                temp.delete()
                "فشل التحقق من سلامة نموذج OCR ${model.name}."
            }
            check(temp.renameTo(target)) {
                temp.delete()
                "تعذر تثبيت نموذج OCR ${model.name} محلياً."
            }
        }
    }

    private fun modelFile(context: Context, model: Model) =
        File(File(File(context.filesDir, DATA_DIR), TESSDATA_DIR), model.name)

    private fun gitBlobSha(file: File): String {
        val digest = MessageDigest.getInstance("SHA-1")
        digest.update("blob ${file.length()}\u0000".toByteArray(Charsets.UTF_8))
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
