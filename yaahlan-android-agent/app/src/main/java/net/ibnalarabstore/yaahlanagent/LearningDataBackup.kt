package net.ibnalarabstore.yaahlanagent

import android.content.Context
import android.content.SharedPreferences
import android.net.Uri
import android.os.StatFs
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.File
import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.CipherInputStream
import javax.crypto.CipherOutputStream
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.PBEKeySpec
import javax.crypto.spec.SecretKeySpec
import java.util.UUID
import java.util.zip.ZipEntry
import java.util.zip.ZipInputStream
import java.util.zip.ZipOutputStream

/** Portable, integrity-checked backup for local Yaahlan learning data. */
object LearningDataBackup {
    private const val FORMAT = "ibnalarab-yaahlan-learning-backup"
    private const val VERSION = 1
    private const val MAX_MANIFEST_BYTES = 20L * 1024L * 1024L
    private const val PBKDF2_ITERATIONS = 310_000
    private val MAGIC = "YAAHLANBK1".toByteArray(Charsets.US_ASCII)
    private val preferenceStores = listOf(
        "yaahlan_local_ui_learning",
        "yaahlan_video_learning_archive",
        "training_recording"
    )

    fun exportToUri(context: Context, uri: Uri, passphrase: String): String {
        require(passphrase.length >= 12) { "كلمة حماية النسخة يجب أن تتكون من 12 حرفاً على الأقل" }
        ensureNotBusy(context)
        val filesDir = File(context.filesDir, "learning-videos")
        val videoFiles = if (filesDir.isDirectory) filesDir.walkTopDown().filter { it.isFile }.toList() else emptyList()
        val totalBytes = videoFiles.fold(0L) { total, file -> Math.addExact(total, file.length()) }
        val prefsJson = JSONObject()
        for (name in preferenceStores) prefsJson.put(name, encodePreferences(context.getSharedPreferences(name, Context.MODE_PRIVATE)))

        val filesJson = JSONArray()
        val entries = videoFiles.mapIndexed { index, file ->
            require(file.canonicalPath.startsWith(filesDir.canonicalPath + File.separator)) { "تم رفض ملف خارج مجلد التدريب" }
            require(file.length() > 0L) { "يوجد ملف تدريب فارغ؛ أوقف النسخ حتى لا نفقد بيانات" }
            val entryName = "videos/${index.toString().padStart(4, '0')}_${file.name.replace(Regex("[^A-Za-z0-9._-]"), "_").take(100)}"
            filesJson.put(JSONObject().put("sourcePath", file.absolutePath).put("entry", entryName)
                .put("size", file.length()).put("sha256", sha256(file)))
            entryName to file
        }
        // Every video referenced by the archive must be present and verifiable in the backup.
        val archivePrefs = context.getSharedPreferences("yaahlan_video_learning_archive", Context.MODE_PRIVATE)
        val records = JSONArray(archivePrefs.getString("records", "[]") ?: "[]")
        val includedPaths = videoFiles.map { it.absolutePath }.toSet()
        for (i in 0 until records.length()) {
            val path = records.getJSONObject(i).optString("file")
            require(path.isNotBlank() && path in includedPaths) { "يوجد سجل تدريب يشير إلى فيديو مفقود؛ لم يتم إنشاء نسخة ناقصة" }
        }
        val manifest = JSONObject().put("format", FORMAT).put("version", VERSION)
            .put("packageName", context.packageName).put("createdAt", System.currentTimeMillis())
            .put("preferences", prefsJson).put("videos", filesJson)

        val output = context.contentResolver.openOutputStream(uri, "w")
            ?: throw IllegalStateException("تعذر فتح ملف النسخة الاحتياطية للكتابة")
        output.use { raw ->
            val salt = ByteArray(16).also { SecureRandom().nextBytes(it) }
            val nonce = ByteArray(12).also { SecureRandom().nextBytes(it) }
            val cipher = cipher(Cipher.ENCRYPT_MODE, passphrase, salt, nonce)
            val header = BufferedOutputStream(raw)
            header.write(MAGIC); header.write(salt); header.write(nonce); header.flush()
            val encrypted = CipherOutputStream(header, cipher)
            ZipOutputStream(BufferedOutputStream(encrypted)).use { zip ->
                zip.putNextEntry(ZipEntry("manifest.json"))
                zip.write(manifest.toString().toByteArray(Charsets.UTF_8))
                zip.closeEntry()
                for ((entryName, file) in entries) {
                    zip.putNextEntry(ZipEntry(entryName))
                    file.inputStream().buffered().use { it.copyTo(zip, 128 * 1024) }
                    zip.closeEntry()
                }
            }
        }
        return "اكتمل إنشاء النسخة الاحتياطية والتحقق من ${videoFiles.size} فيديو. الحجم الإجمالي للفيديوهات: $totalBytes بايت. احتفظ بالملف خارج الهاتف قبل التثبيت النظيف."
    }

    fun restoreFromUri(context: Context, uri: Uri, passphrase: String): String {
        require(passphrase.length >= 12) { "كلمة حماية النسخة غير صالحة" }
        ensureEmptyDestination(context)
        val staging = File(context.cacheDir, "learning-restore-${UUID.randomUUID()}").apply {
            check(mkdirs()) { "تعذر إنشاء مساحة الاستعادة المؤقتة" }
        }
        val extracted = linkedMapOf<String, File>()
        try {
            val input = context.contentResolver.openInputStream(uri)
                ?: throw IllegalStateException("تعذر فتح ملف النسخة الاحتياطية")
            var manifest: JSONObject? = null
            var total = 0L
            var expectedVideoCount: Int? = null
            var expectedVideoBytes = 0L
            input.use { raw ->
                val header = BufferedInputStream(raw)
                val magic = ByteArray(MAGIC.size)
                require(header.read(magic) == MAGIC.size && magic.contentEquals(MAGIC)) { "ملف النسخة ليس نسخة احتياطية مشفرة معتمدة" }
                val salt = ByteArray(16); val nonce = ByteArray(12)
                header.readFully(salt); header.readFully(nonce)
                val cipherInput = CipherInputStream(header, cipher(Cipher.DECRYPT_MODE, passphrase, salt, nonce))
                val zip = ZipInputStream(BufferedInputStream(cipherInput))
                try {
                var firstEntry = true
                while (true) {
                    val entry = zip.nextEntry ?: break
                    require(!entry.isDirectory) { "النسخة الاحتياطية تحتوي على مجلد غير متوقع" }
                    if (firstEntry) require(entry.name == "manifest.json") { "ملف تعريف النسخة يجب أن يكون أول عنصر" }
                    firstEntry = false
                    if (entry.name == "manifest.json") {
                        require(manifest == null) { "النسخة تحتوي على أكثر من ملف تعريف" }
                        val bytes = zip.readBounded(MAX_MANIFEST_BYTES)
                        manifest = JSONObject(String(bytes, Charsets.UTF_8))
                        val declared = manifest!!.optJSONArray("videos") ?: throw IllegalArgumentException("قائمة فيديوهات النسخة غير موجودة")
                        expectedVideoCount = declared.length()
                        for (i in 0 until declared.length()) {
                            val size = declared.getJSONObject(i).getLong("size")
                            require(size > 0L) { "حجم فيديو غير صالح في تعريف النسخة" }
                            expectedVideoBytes = Math.addExact(expectedVideoBytes, size)
                        }
                        val available = StatFs(staging.absolutePath).availableBytes
                        require(expectedVideoBytes <= (available - 64L * 1024L * 1024L).coerceAtLeast(0L)) {
                            "المساحة الحرة غير كافية لاستعادة فيديوهات التعلّم بأمان"
                        }
                    } else {
                        require(manifest != null) { "ظهر ملف فيديو قبل تعريف النسخة" }
                        require(entry.name.matches(Regex("videos/[A-Za-z0-9._-]{1,140}"))) { "مسار داخل النسخة الاحتياطية غير صالح" }
                        require(extracted.size < (expectedVideoCount ?: 0)) { "عدد ملفات الفيديو أكبر من المعلن في تعريف النسخة" }
                        require(!extracted.containsKey(entry.name)) { "اسم ملف مكرر داخل النسخة الاحتياطية" }
                        val target = File(staging, "video_${extracted.size.toString().padStart(4, '0')}.bin")
                        var count = 0L
                        target.outputStream().buffered().use { out ->
                            val buffer = ByteArray(128 * 1024)
                            while (true) {
                                val read = zip.read(buffer)
                                if (read < 0) break
                                count += read
                                total = Math.addExact(total, read.toLong())
                                require(total <= expectedVideoBytes) { "حجم الفيديوهات الفعلي يتجاوز المعلن في تعريف النسخة" }
                                out.write(buffer, 0, read)
                            }
                        }
                        extracted[entry.name] = target
                        require(count > 0L) { "يوجد ملف فيديو فارغ داخل النسخة الاحتياطية" }
                    }
                    zip.closeEntry()
                }
                // Drain the authenticated cipher stream so AES-GCM verifies its final tag.
                val drain = ByteArray(128 * 1024)
                while (cipherInput.read(drain) >= 0) { }
                } finally {
                    zip.close()
                }
            }
            val root = manifest ?: throw IllegalArgumentException("ملف النسخة الاحتياطية لا يحتوي على تعريف صالح")
            require(root.optString("format") == FORMAT && root.optInt("version") == VERSION) { "صيغة النسخة الاحتياطية غير مدعومة" }
            require(root.optString("packageName") == context.packageName) { "هذه النسخة الاحتياطية ليست لهذا التطبيق" }
            val preferences = root.optJSONObject("preferences") ?: throw IllegalArgumentException("بيانات التعلّم غير موجودة في النسخة")
            val videos = root.optJSONArray("videos") ?: JSONArray()
            require(videos.length() == extracted.size && total == expectedVideoBytes) { "قائمة الفيديوهات لا تطابق محتويات النسخة" }
            val videoDir = File(context.filesDir, "learning-videos")
            check(videoDir.isDirectory || videoDir.mkdirs()) { "تعذر إنشاء مجلد الفيديوهات" }
            val pathMap = mutableMapOf<String, String>()
            val stagedToFinal = mutableListOf<Pair<File, File>>()
            for (i in 0 until videos.length()) {
                val item = videos.getJSONObject(i)
                val entryName = item.getString("entry")
                val staged = extracted[entryName] ?: throw IllegalArgumentException("فيديو مفقود من محتويات النسخة")
                require(staged.length() == item.getLong("size") && sha256(staged) == item.getString("sha256")) {
                    "فشل التحقق من سلامة أحد فيديوهات التدريب؛ أوقفت الاستعادة"
                }
                val originalPath = item.getString("sourcePath")
                val safeName = entryName.substringAfter('/').replace(Regex("[^A-Za-z0-9._-]"), "_").take(120)
                val destination = File(videoDir, "restored_${UUID.randomUUID().toString().take(8)}_$safeName")
                pathMap[originalPath] = destination.absolutePath
                stagedToFinal.add(staged to destination)
            }
            val decodedStores = linkedMapOf<String, Map<String, Any>>()
            for (name in preferenceStores) {
                val array = preferences.optJSONArray(name) ?: throw IllegalArgumentException("مخزن التعلّم $name غير موجود")
                decodedStores[name] = decodePreferences(array)
            }
            // Update saved file references to the newly restored private paths.
            val archiveMap = decodedStores["yaahlan_video_learning_archive"]!!.toMutableMap()
            val rawRecords = archiveMap["records"] as? String ?: "[]"
            val restoredRecords = JSONArray(rawRecords)
            for (i in 0 until restoredRecords.length()) {
                val record = restoredRecords.getJSONObject(i)
                val oldPath = record.optString("file")
                val newPath = pathMap[oldPath] ?: throw IllegalArgumentException("سجل تدريب يشير إلى فيديو غير موجود في النسخة")
                record.put("file", newPath)
            }
            archiveMap["records"] = restoredRecords.toString()
            decodedStores["yaahlan_video_learning_archive"] = archiveMap
            val trainingMap = decodedStores["training_recording"]!!.toMutableMap()
            val lastFile = trainingMap["last_file"] as? String
            if (lastFile != null && pathMap.containsKey(lastFile)) trainingMap["last_file"] = pathMap.getValue(lastFile)
            decodedStores["training_recording"] = trainingMap

            // Recheck immediately before writing; never merge over a store that became non-empty.
            ensureEmptyDestination(context)
            val committedStores = mutableListOf<String>()
            try {
                for ((source, destination) in stagedToFinal) check(source.renameTo(destination)) { "تعذر نقل فيديو من مساحة الاستعادة المؤقتة" }
                for (name in preferenceStores) {
                    val targetPrefs = context.getSharedPreferences(name, Context.MODE_PRIVATE)
                    check(targetPrefs.all.isEmpty()) { "ظهرت بيانات تعلّم أثناء الاستعادة؛ أوقفت الكتابة حفاظاً عليها" }
                    val values = decodedStores.getValue(name)
                    val editor = targetPrefs.edit()
                    for ((key, value) in values) putValue(editor, key, value)
                    check(editor.commit()) { "تعذر حفظ بيانات التعلّم المستعادة في $name" }
                    committedStores.add(name)
                }
            } catch (error: Exception) {
                // Roll back only values written by this restore and only if unchanged since commit.
                for (name in committedStores.asReversed()) {
                    val prefs = context.getSharedPreferences(name, Context.MODE_PRIVATE)
                    val editor = prefs.edit()
                    for ((key, restoredValue) in decodedStores.getValue(name)) {
                        if (sameValue(prefs.all[key], restoredValue)) editor.remove(key)
                    }
                    editor.commit()
                }
                for ((_, destination) in stagedToFinal) destination.delete()
                throw error
            }
            LocalUiLearningStore.reloadAfterRestore()
            return "اكتملت استعادة بيانات التعلّم بنجاح، وتم التحقق من سلامة ${videos.length()} فيديو وإعادة ربط سجلاتها بمساراتها الجديدة."
        } finally {
            staging.deleteRecursively()
        }
    }

    private fun ensureNotBusy(context: Context) {
        val state = context.getSharedPreferences("training_recording", Context.MODE_PRIVATE).getString("state", "")
        require(state != "recording" && state != "starting") { "أوقف تسجيل الشاشة أولاً قبل إنشاء النسخة الاحتياطية" }
        val records = JSONArray(context.getSharedPreferences("yaahlan_video_learning_archive", Context.MODE_PRIVATE).getString("records", "[]") ?: "[]")
        for (i in 0 until records.length()) require(records.getJSONObject(i).optString("status") != "processing") {
            "تحليل فيديو جارٍ؛ انتظر اكتماله قبل إنشاء النسخة الاحتياطية"
        }
    }

    private fun ensureEmptyDestination(context: Context) {
        for (name in preferenceStores) require(context.getSharedPreferences(name, Context.MODE_PRIVATE).all.isEmpty()) {
            "الاستعادة متاحة فقط بعد التثبيت النظيف عندما تكون ذاكرة التعلّم فارغة؛ لن أكتب فوق بيانات موجودة"
        }
        val dir = File(context.filesDir, "learning-videos")
        require(!dir.exists() || dir.walkTopDown().none { it.isFile }) {
            "مجلد فيديوهات التعلّم يحتوي بيانات؛ لن أكتب فوقها"
        }
    }

    private fun encodePreferences(prefs: SharedPreferences): JSONArray {
        val array = JSONArray()
        for ((key, value) in prefs.all.toSortedMap()) {
            val item = JSONObject().put("key", key)
            when (value) {
                is String -> item.put("type", "string").put("value", value)
                is Boolean -> item.put("type", "boolean").put("value", value)
                is Int -> item.put("type", "int").put("value", value)
                is Long -> item.put("type", "long").put("value", value)
                is Float -> item.put("type", "float").put("value", value.toDouble())
                is Set<*> -> item.put("type", "stringSet").put("value", JSONArray(value.map { it as String }.sorted()))
                else -> throw IllegalStateException("نوع بيانات غير مدعوم في مخزن التعلّم: $key")
            }
            array.put(item)
        }
        return array
    }

    private fun decodePreferences(array: JSONArray): Map<String, Any> {
        val values = linkedMapOf<String, Any>()
        for (i in 0 until array.length()) {
            val item = array.getJSONObject(i)
            val key = item.getString("key")
            require(key.isNotBlank() && !values.containsKey(key)) { "مفتاح تفضيلات مكرر أو فارغ" }
            val value = item.get("value")
            values[key] = when (item.getString("type")) {
                "string" -> value as String
                "boolean" -> value as Boolean
                "int" -> (value as Number).toInt()
                "long" -> (value as Number).toLong()
                "float" -> (value as Number).toFloat()
                "stringSet" -> (value as JSONArray).let { a -> (0 until a.length()).map { a.getString(it) }.toSet() }
                else -> throw IllegalArgumentException("نوع تفضيلات غير معروف")
            }
        }
        return values
    }

    private fun sameValue(current: Any?, restored: Any): Boolean = when {
        current is Set<*> && restored is Set<*> -> current == restored
        current is Float && restored is Float -> current == restored
        else -> current == restored
    }

    private fun putValue(editor: SharedPreferences.Editor, key: String, value: Any) {
        when (value) {
            is String -> editor.putString(key, value)
            is Boolean -> editor.putBoolean(key, value)
            is Int -> editor.putInt(key, value)
            is Long -> editor.putLong(key, value)
            is Float -> editor.putFloat(key, value)
            is Set<*> -> editor.putStringSet(key, value.filterIsInstance<String>().toSet())
            else -> throw IllegalArgumentException("نوع تفضيلات غير مدعوم")
        }
    }

    private fun cipher(mode: Int, passphrase: String, salt: ByteArray, nonce: ByteArray): Cipher {
        val spec = PBEKeySpec(passphrase.toCharArray(), salt, PBKDF2_ITERATIONS, 256)
        val keyBytes = try { SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).encoded }
        finally { spec.clearPassword() }
        return Cipher.getInstance("AES/GCM/NoPadding").apply {
            init(mode, SecretKeySpec(keyBytes, "AES"), GCMParameterSpec(128, nonce))
            keyBytes.fill(0)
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

    private fun BufferedInputStream.readFully(target: ByteArray) {
        var offset = 0
        while (offset < target.size) {
            val count = read(target, offset, target.size - offset)
            if (count < 0) throw IllegalArgumentException("ملف النسخة الاحتياطية مبتور")
            offset += count
        }
    }

    private fun java.util.zip.ZipInputStream.readBounded(maxBytes: Long): ByteArray {
        val output = java.io.ByteArrayOutputStream()
        val buffer = ByteArray(16 * 1024)
        var total = 0L
        while (true) {
            val count = read(buffer)
            if (count < 0) break
            total += count
            require(total <= maxBytes) { "ملف تعريف النسخة الاحتياطية أكبر من الحد الآمن" }
            output.write(buffer, 0, count)
        }
        return output.toByteArray()
    }
}
