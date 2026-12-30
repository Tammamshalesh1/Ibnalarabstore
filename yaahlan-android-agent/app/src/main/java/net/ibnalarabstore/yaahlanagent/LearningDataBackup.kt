package net.ibnalarabstore.yaahlanagent

import android.content.Context
import android.content.SharedPreferences
import android.net.Uri
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.BufferedOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.UUID
import java.util.zip.ZipEntry
import java.util.zip.ZipFile
import java.util.zip.ZipInputStream
import java.util.zip.ZipOutputStream
import javax.crypto.Cipher
import javax.crypto.CipherInputStream
import javax.crypto.CipherOutputStream
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.PBEKeySpec
import javax.crypto.spec.SecretKeySpec

/**
 * Password-encrypted, user-directed backup of local UI learning and the append-only video archive.
 * Credentials, queue state, and unrelated application preferences are deliberately excluded.
 */
object LearningDataBackup {
    private const val FORMAT_VERSION = 1
    private const val ITERATIONS = 210_000
    private const val MAGIC = "YAAHLAN1"
    private const val PREF_UI = "yaahlan_local_ui_learning"
    private const val PREF_VIDEO = "yaahlan_video_learning_archive"
    private const val PREF_RECORDING = "training_recording"
    private const val PREF_SKILLS = "yaahlan_verified_skill_memory"
    private const val MAX_ENTRIES = 5_000
    private const val MAX_TOTAL_BYTES = 2L * 1024L * 1024L * 1024L
    private const val MAX_ENCRYPTED_BYTES = MAX_TOTAL_BYTES + 64L * 1024L * 1024L
    private const val MAX_MANIFEST_BYTES = 8L * 1024L * 1024L
    private val random = SecureRandom()

    fun exportToUri(context: Context, destination: Uri, passphrase: CharArray) {
        require(passphrase.size >= 12) { "استخدم كلمة مرور من 12 محرفاً على الأقل." }
        val videoPrefs = context.getSharedPreferences(PREF_VIDEO, Context.MODE_PRIVATE)
        require(videoPrefs.getString("active_session", null).isNullOrBlank()) {
            "أوقف تسجيل الشاشة أولاً قبل إنشاء النسخة الاحتياطية."
        }
        val tempZip = File(context.cacheDir, "learning-export-${UUID.randomUUID()}.zip")
        val tempEncrypted = File(context.cacheDir, "learning-export-${UUID.randomUUID()}.enc")
        try {
            val root = File(context.filesDir, "learning-videos")
            val videos = if (root.isDirectory) root.walkTopDown().filter { it.isFile && !it.name.endsWith(".part") }.toList() else emptyList()
            require(videos.size <= MAX_ENTRIES) { "عدد ملفات التدريب يتجاوز الحد الآمن للنسخ." }
            // Keep export and restore limits symmetric: never create a backup that this app
            // would later reject because its uncompressed video payload exceeds 2 GiB.
            var totalVideoBytes = 0L
            for (file in videos) {
                val length = file.length()
                require(length in 1..MAX_TOTAL_BYTES) { "يوجد ملف تدريب فارغ أو يتجاوز الحد الآمن للنسخ." }
                require(totalVideoBytes <= MAX_TOTAL_BYTES - length) { "إجمالي فيديوهات التدريب يتجاوز الحد الآمن (2 غيغابايت)." }
                totalVideoBytes += length
            }
            val exportedPaths = videos.map { it.absolutePath }.toSet()
            val archiveRecords = JSONArray(videoPrefs.getString("records", "[]") ?: "[]")
            for (i in 0 until archiveRecords.length()) {
                val recordedPath = archiveRecords.getJSONObject(i).optString("file")
                require(recordedPath in exportedPaths) {
                    "يوجد سجل فيديو يشير إلى ملف مفقود؛ أوقفنا النسخ حتى لا نفقد جزءاً من سجل التدريب."
                }
            }
            val files = JSONArray()
            ZipOutputStream(BufferedOutputStream(FileOutputStream(tempZip))).use { zip ->
                for ((index, file) in videos.withIndex()) {
                    val entryName = "videos/${index.toString().padStart(5, '0')}_${safeName(file.name)}"
                    val digest = sha256(file)
                    files.put(JSONObject()
                        .put("entry", entryName)
                        .put("originalPath", file.absolutePath)
                        .put("sha256", digest)
                        .put("length", file.length()))
                    zip.putNextEntry(ZipEntry(entryName))
                    file.inputStream().buffered().use { it.copyTo(zip) }
                    zip.closeEntry()
                }
                val manifest = JSONObject()
                    .put("format", "ibnalarab-yaahlan-learning-backup")
                    .put("version", FORMAT_VERSION)
                    .put("createdAt", System.currentTimeMillis())
                    .put("preferences", JSONObject()
                        .put(PREF_UI, encodePreferences(context.getSharedPreferences(PREF_UI, Context.MODE_PRIVATE)))
                        .put(PREF_VIDEO, encodePreferences(videoPrefs))
                        .put(PREF_RECORDING, encodePreferences(context.getSharedPreferences(PREF_RECORDING, Context.MODE_PRIVATE)))
                        .put(PREF_SKILLS, encodePreferences(context.getSharedPreferences(PREF_SKILLS, Context.MODE_PRIVATE))))
                    .put("videos", files)
                val manifestBytes = manifest.toString().toByteArray(Charsets.UTF_8)
                require(manifestBytes.size.toLong() <= MAX_MANIFEST_BYTES) {
                    "سجل التعلّم أكبر من الحد الآمن للنسخة الاحتياطية؛ لم يتم إنشاء ملف غير قابل للاستعادة."
                }
                zip.putNextEntry(ZipEntry("manifest.json"))
                zip.write(manifestBytes)
                zip.closeEntry()
            }
            encryptFile(tempZip, tempEncrypted, passphrase)
            require(tempEncrypted.length() <= MAX_TOTAL_BYTES + 64L * 1024L * 1024L) {
                "حجم النسخة المشفّرة يتجاوز الحد الذي يمكن استعادته بأمان."
            }
            context.contentResolver.openOutputStream(destination, "wt")?.use { output ->
                tempEncrypted.inputStream().buffered().use { it.copyTo(output) }
            } ?: throw IllegalStateException("تعذر فتح موقع حفظ النسخة الاحتياطية.")
        } finally {
            tempZip.delete()
            tempEncrypted.delete()
            passphrase.fill('\u0000')
        }
    }

    fun restoreFromUri(context: Context, source: Uri, passphrase: CharArray) {
        require(passphrase.size >= 12) { "كلمة المرور غير صالحة." }
        val encrypted = File(context.cacheDir, "learning-restore-${UUID.randomUUID()}.enc")
        val zipFile = File(context.cacheDir, "learning-restore-${UUID.randomUUID()}.zip")
        val staging = File(context.cacheDir, "learning-restore-${UUID.randomUUID()}").apply { mkdirs() }
        val installed = mutableListOf<File>()
        var restoreStarted = false
        try {
            context.contentResolver.openInputStream(source)?.use { input ->
                encrypted.outputStream().buffered().use { output ->
                    val buffer = ByteArray(128 * 1024)
                    var copied = 0L
                    while (true) {
                        val count = input.read(buffer)
                        if (count < 0) break
                        require(copied <= MAX_ENCRYPTED_BYTES - count) { "حجم ملف النسخة يتجاوز الحد الآمن." }
                        copied += count
                        output.write(buffer, 0, count)
                    }
                }
            } ?: throw IllegalStateException("تعذر قراءة ملف النسخة الاحتياطية.")
            require(encrypted.length() <= MAX_ENCRYPTED_BYTES) { "حجم ملف النسخة يتجاوز الحد الآمن." }
            decryptFile(encrypted, zipFile, passphrase)
            val manifest: JSONObject
            val stagedFiles = mutableListOf<Pair<File, String>>()
            ZipFile(zipFile).use { zip ->
                val manifestEntry = zip.getEntry("manifest.json")
                    ?: throw IllegalArgumentException("النسخة لا تحتوي ملف تعريف صالحاً.")
                require(manifestEntry.size in 1..MAX_MANIFEST_BYTES) {
                    "حجم ملف تعريف النسخة يتجاوز الحد الآمن."
                }
                // Do not trust the ZIP central-directory size as the only memory bound:
                // enforce the manifest limit while streaming its actual decompressed bytes.
                val manifestBytes = zip.getInputStream(manifestEntry).use { input ->
                    val output = ByteArrayOutputStream()
                    val buffer = ByteArray(8 * 1024)
                    var copied = 0L
                    while (true) {
                        val count = input.read(buffer)
                        if (count < 0) break
                        require(copied <= MAX_MANIFEST_BYTES - count) {
                            "حجم ملف تعريف النسخة يتجاوز الحد الآمن."
                        }
                        copied += count
                        output.write(buffer, 0, count)
                    }
                    require(copied > 0L) { "ملف تعريف النسخة فارغ." }
                    output.toByteArray()
                }
                manifest = JSONObject(String(manifestBytes, Charsets.UTF_8))
                require(manifest.optString("format") == "ibnalarab-yaahlan-learning-backup" &&
                    manifest.optInt("version") == FORMAT_VERSION) { "إصدار النسخة الاحتياطية غير مدعوم." }
                val videos = manifest.optJSONArray("videos") ?: JSONArray()
                require(videos.length() <= MAX_ENTRIES) { "النسخة تحتوي عدداً غير آمن من الملفات." }
                var total = 0L
                for (i in 0 until videos.length()) {
                    val item = videos.getJSONObject(i)
                    val entryName = item.getString("entry")
                    require(entryName.startsWith("videos/") && !entryName.contains("..") && !entryName.startsWith("/")) {
                        "مسار ملف غير صالح داخل النسخة."
                    }
                    val entry = zip.getEntry(entryName) ?: throw IllegalArgumentException("ملف فيديو مفقود من النسخة.")
                    val expectedLength = item.getLong("length")
                    require(item.getString("sha256").matches(Regex("^[a-f0-9]{64}$")) && item.optString("originalPath").isNotBlank()) {
                        "بيانات التحقق من الفيديو غير صالحة."
                    }
                    require(expectedLength in 1..MAX_TOTAL_BYTES) { "حجم ملف غير صالح." }
                    total += expectedLength
                    require(total <= MAX_TOTAL_BYTES) { "حجم النسخة يتجاوز الحد الآمن (2 غيغابايت)." }
                    val staged = File(staging, "video_${i}.mp4")
                    zip.getInputStream(entry).use { input ->
                        staged.outputStream().buffered().use { output ->
                            val buffer = ByteArray(128 * 1024)
                            var copied = 0L
                            while (true) {
                                val count = input.read(buffer)
                                if (count < 0) break
                                copied += count
                                require(copied <= expectedLength && copied <= MAX_TOTAL_BYTES) { "حجم الملف لا يطابق البيان." }
                                output.write(buffer, 0, count)
                            }
                            require(copied == expectedLength) { "ملف فيديو غير مكتمل داخل النسخة." }
                        }
                    }
                    require(sha256(staged) == item.getString("sha256")) { "فشل التحقق من سلامة أحد ملفات الفيديو." }
                    stagedFiles.add(staged to item.getString("originalPath"))
                }
            }

            // Restore only into a clean learning store. Never overwrite or merge an existing user's data.
            val uiPrefs = context.getSharedPreferences(PREF_UI, Context.MODE_PRIVATE)
            val recordingPrefs = context.getSharedPreferences(PREF_RECORDING, Context.MODE_PRIVATE)
            val videoPrefs = context.getSharedPreferences(PREF_VIDEO, Context.MODE_PRIVATE)
            val skillPrefs = context.getSharedPreferences(PREF_SKILLS, Context.MODE_PRIVATE)
            val videoDir = File(context.filesDir, "learning-videos")
            require(uiPrefs.all.isEmpty() && recordingPrefs.all.isEmpty() && videoPrefs.all.isEmpty() &&
                skillPrefs.all.isEmpty() &&
                (!videoDir.exists() || videoDir.listFiles().isNullOrEmpty())) {
                "توجد بيانات تعلّم حالية على الهاتف. لن أستبدلها؛ صدّرها أولاً أو استخدم تثبيتاً نظيفاً بعد حفظ النسخة."
            }

            restoreStarted = true
            val pathMap = mutableMapOf<String, String>()
            if (stagedFiles.isNotEmpty()) check(videoDir.isDirectory || videoDir.mkdirs()) { "تعذر إنشاء مجلد فيديوهات التعلّم." }
            for ((index, pair) in stagedFiles.withIndex()) {
                val (staged, oldPath) = pair
                val target = File(videoDir, "restored_${index.toString().padStart(5, '0')}_${safeName(File(oldPath).name)}")
                // Register the destination before copying so rollback also removes a
                // partially written file if storage runs out mid-copy.
                installed.add(target)
                check(staged.copyTo(target, overwrite = false).exists()) { "تعذر استعادة أحد ملفات الفيديو." }
                pathMap[oldPath] = target.absolutePath
            }

            val prefsObject = manifest.getJSONObject("preferences")
            restorePreferences(uiPrefs, PREF_UI, prefsObject.getJSONObject(PREF_UI), emptyMap())
            restorePreferences(videoPrefs, PREF_VIDEO, prefsObject.getJSONObject(PREF_VIDEO), pathMap)
            restorePreferences(recordingPrefs, PREF_RECORDING, prefsObject.getJSONObject(PREF_RECORDING), pathMap)
            // Version-1 backups created before skill memory existed remain restorable.
            restorePreferences(skillPrefs, PREF_SKILLS, prefsObject.optJSONObject(PREF_SKILLS) ?: JSONObject(), emptyMap())
        } catch (error: Exception) {
            installed.forEach { it.delete() }
            if (restoreStarted) {
                context.getSharedPreferences(PREF_UI, Context.MODE_PRIVATE).edit().clear().commit()
                context.getSharedPreferences(PREF_VIDEO, Context.MODE_PRIVATE).edit().clear().commit()
                context.getSharedPreferences(PREF_RECORDING, Context.MODE_PRIVATE).edit().clear().commit()
                context.getSharedPreferences(PREF_SKILLS, Context.MODE_PRIVATE).edit().clear().commit()
            }
            throw if (error is IllegalArgumentException || error is IllegalStateException) error
                else IllegalStateException("تعذرت استعادة النسخة. لم تُستبدل أي بيانات تعلّم موجودة.", error)
        } finally {
            encrypted.delete()
            zipFile.delete()
            staging.deleteRecursively()
            passphrase.fill('\u0000')
        }
    }

    private fun encodePreferences(prefs: SharedPreferences): JSONObject {
        val result = JSONObject()
        for ((key, value) in prefs.all) {
            val encoded = when (value) {
                is String -> JSONObject().put("type", "string").put("value", value)
                is Boolean -> JSONObject().put("type", "boolean").put("value", value)
                is Int -> JSONObject().put("type", "int").put("value", value)
                is Long -> JSONObject().put("type", "long").put("value", value)
                is Float -> JSONObject().put("type", "float").put("value", value.toDouble())
                is Set<*> -> JSONObject().put("type", "stringSet").put("value", JSONArray(value.filterIsInstance<String>().sorted()))
                else -> throw IllegalStateException("نوع بيانات غير مدعوم في تفضيلات التعلّم.")
            }
            result.put(key, encoded)
        }
        return result
    }

    private fun restorePreferences(prefs: SharedPreferences, prefsName: String, encoded: JSONObject, paths: Map<String, String>) {
        val editor = prefs.edit().clear()
        val keys = encoded.keys()
        while (keys.hasNext()) {
            val key = keys.next()
            val item = encoded.getJSONObject(key)
            when (item.getString("type")) {
                "string" -> {
                    var value = item.getString("value")
                    if (key == "last_file") value = if (value.isBlank()) "" else paths[value] ?: ""
                    if (key == "records" && prefsName == PREF_VIDEO) value = remapVideoRecords(value, paths)
                    editor.putString(key, value)
                }
                "boolean" -> editor.putBoolean(key, item.getBoolean("value"))
                "int" -> editor.putInt(key, item.getInt("value"))
                "long" -> editor.putLong(key, item.getLong("value"))
                "float" -> editor.putFloat(key, item.getDouble("value").toFloat())
                "stringSet" -> {
                    val array = item.getJSONArray("value")
                    editor.putStringSet(key, (0 until array.length()).map { array.getString(it) }.toSet())
                }
                else -> throw IllegalArgumentException("نوع تفضيل غير معروف في النسخة.")
            }
        }
        check(editor.commit()) { "تعذر حفظ بيانات التعلّم المستعادة." }
    }

    private fun remapVideoRecords(raw: String, paths: Map<String, String>): String {
        val records = JSONArray(raw)
        for (i in 0 until records.length()) {
            val item = records.getJSONObject(i)
            val old = item.optString("file")
            require(paths.containsKey(old)) { "سجل فيديو في النسخة لا يملك ملفاً مطابقاً." }
            item.put("file", paths.getValue(old))
        }
        return records.toString()
    }

    private fun encryptFile(input: File, output: File, passphrase: CharArray) {
        val salt = ByteArray(16).also(random::nextBytes)
        val iv = ByteArray(12).also(random::nextBytes)
        val cipher = cipher(Cipher.ENCRYPT_MODE, passphrase, salt, iv)
        output.outputStream().buffered().use { raw ->
            raw.write(MAGIC.toByteArray(Charsets.US_ASCII))
            raw.write(salt)
            raw.write(iv)
            CipherOutputStream(raw, cipher).use { encrypted ->
                input.inputStream().buffered().use { it.copyTo(encrypted) }
            }
        }
    }

    private fun decryptFile(input: File, output: File, passphrase: CharArray) {
        input.inputStream().buffered().use { raw ->
            val magic = ByteArray(MAGIC.length)
            readFully(raw, magic)
            require(String(magic, Charsets.US_ASCII) == MAGIC) {
                "الملف ليس نسخة احتياطية صالحة من وسيط ياهلا."
            }
            val salt = ByteArray(16)
            val iv = ByteArray(12)
            readFully(raw, salt)
            readFully(raw, iv)
            val cipher = cipher(Cipher.DECRYPT_MODE, passphrase, salt, iv)
            try {
                CipherInputStream(raw, cipher).use { decrypted ->
                    output.outputStream().buffered().use { decrypted.copyTo(it) }
                }
            } catch (error: Exception) {
                output.delete()
                throw IllegalArgumentException("كلمة المرور غير صحيحة أو ملف النسخة تالف.", error)
            }
        }
    }

    private fun readFully(input: java.io.InputStream, target: ByteArray) {
        var offset = 0
        while (offset < target.size) {
            val count = input.read(target, offset, target.size - offset)
            if (count < 0) throw IllegalArgumentException("ملف النسخة تالف أو غير مكتمل.")
            offset += count
        }
    }

    private fun cipher(mode: Int, passphrase: CharArray, salt: ByteArray, iv: ByteArray): Cipher {
        val spec = PBEKeySpec(passphrase, salt, ITERATIONS, 256)
        val key = try { SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).encoded }
            finally { spec.clearPassword() }
        return Cipher.getInstance("AES/GCM/NoPadding").apply {
            init(mode, SecretKeySpec(key, "AES"), GCMParameterSpec(128, iv))
            key.fill(0)
        }
    }

    private fun sha256(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().buffered().use { input ->
            val buffer = ByteArray(128 * 1024)
            while (true) { val count = input.read(buffer); if (count < 0) break; digest.update(buffer, 0, count) }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    private fun safeName(value: String): String =
        value.substringAfterLast('/').substringAfterLast('\\')
            .replace(Regex("[^A-Za-z0-9._-]"), "_").take(90).ifBlank { "video.mp4" }
}
