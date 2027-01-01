package net.ibnalarabstore.yaahlanagent

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

object AgentCredentialStore {
    private const val PREFS = "yaahlan_agent_secure"
    private const val VALUE = "encrypted_bearer"
    private const val DEVICE_ID_VALUE = "paired_device_id"
    private const val KEY_ALIAS = "ibnalarab_yaahlan_agent_v1"
    private const val TRANSFORMATION = "AES/GCM/NoPadding"
    private const val BASE_URL = "https://ibnalarabstore-telegram.onrender.com"
    private const val PAIR_PATH = "/api/phone-agent/auth/exchange"
    private const val REFRESH_PATH = "/api/phone-agent/auth/refresh"
    private const val REFRESH_EARLY_SECONDS = 120L
    private var applicationContext: Context? = null

    private data class TokenPair(
        val deviceId: String,
        val accessToken: String,
        val refreshToken: String,
        val accessTokenExpiresAt: Long,
        val refreshTokenExpiresAt: Long
    )

    @Synchronized
    fun save(context: Context, token: String) {
        require(token.length >= 32) { "رمز اتصال الوسيط غير صالح." }
        applicationContext = context.applicationContext
        writeEncrypted(context, token)
    }

    @Synchronized
    fun load(context: Context): String? {
        applicationContext = context.applicationContext
        val stored = readEncrypted(context) ?: return null
        return parseStoredPair(stored)?.accessToken ?: stored.takeIf { it.length >= 32 }
    }

    @Synchronized
    fun loadBootstrapToken(context: Context): String? {
        applicationContext = context.applicationContext
        val stored = readEncrypted(context) ?: return null
        return stored.takeIf { it.length >= 32 && parseStoredPair(it) == null }
    }
    @Synchronized
    fun pair(context: Context, bootstrapToken: String): String {
        require(bootstrapToken.length >= 32) { "رمز الربط الأساسي غير صالح." }
        applicationContext = context.applicationContext
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val savedDeviceId = prefs.getString(DEVICE_ID_VALUE, null)
            ?.takeIf { it.matches(Regex("^[0-9a-fA-F-]{36}$")) }
        val androidId = android.provider.Settings.Secure.getString(
            context.contentResolver,
            android.provider.Settings.Secure.ANDROID_ID
        ).orEmpty()
        val androidIdHash = if (androidId.isNotBlank()) {
            java.security.MessageDigest.getInstance("SHA-256")
                .digest(androidId.toByteArray(Charsets.UTF_8))
                .joinToString("") { byte -> "%02x".format(byte.toInt() and 0xff) }
        } else ""
        val isEnrolledRedmiNote8 =
            android.os.Build.MANUFACTURER.equals("Xiaomi", ignoreCase = true) &&
            android.os.Build.MODEL.equals("Redmi Note 8", ignoreCase = true) &&
            androidIdHash == "0a11237e5c6c100d1bcfd58a821412bcc46e2ded08fe52f858e87b9fd748dff7"
        // Pin only this previously enrolled physical handset to its existing server identity.
        // The Android-ID hash above prevents other Redmi Note 8 devices from inheriting this ID.
        // Reapply on every pairing attempt so a stale one-time migration flag cannot preserve a wrong ID.
        val deviceId = if (isEnrolledRedmiNote8) {
            "3175cdfe-133a-49ba-b15e-e3275e1dd567"
        } else {
            savedDeviceId ?: java.util.UUID.randomUUID().toString()
        }
        check(prefs.edit().putString(DEVICE_ID_VALUE, deviceId).commit()) {
            "تعذر حفظ معرّف الجهاز المحلي."
        }
        val payload = JSONObject()
            .put("deviceId", deviceId)
            .put("deviceName", (android.os.Build.MANUFACTURER + " " + android.os.Build.MODEL).trim().take(80))
        val pair = parsePair(authPost(PAIR_PATH, bootstrapToken, payload))
            ?: throw IllegalStateException("استجابة ربط الجهاز لا تحتوي على رموز صالحة.")
        require(pair.deviceId == deviceId) { "معرّف الجهاز في استجابة الربط غير مطابق." }
        persistPair(context, pair)
        return pair.accessToken
    }

    @Synchronized
    fun tokenForRequest(token: String): String {
        val context = applicationContext ?: return token
        val pair = readEncrypted(context)?.let(::parseStoredPair) ?: return token
        return if (pair.accessTokenExpiresAt <= System.currentTimeMillis() + REFRESH_EARLY_SECONDS * 1000L) {
            refreshLocked(context, pair).accessToken
        } else pair.accessToken
    }

    @Synchronized
    fun refreshAfterUnauthorized(failedToken: String): String {
        val context = applicationContext
            ?: throw IllegalStateException("سياق التطبيق غير متاح لتجديد الاتصال.")
        val pair = readEncrypted(context)?.let(::parseStoredPair)
            ?: throw IllegalStateException("لا توجد جلسة ربط قابلة للتجديد.")
        if (pair.accessToken != failedToken) return pair.accessToken
        return refreshLocked(context, pair).accessToken
    }

    @Synchronized
    fun clear(context: Context) {
        applicationContext = context.applicationContext
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit().remove(VALUE).commit()
        try {
            KeyStore.getInstance("AndroidKeyStore").apply { load(null) }.deleteEntry(KEY_ALIAS)
        } catch (_: Exception) {
            // Removing the stored ciphertext is sufficient to clear the local credential.
        }
    }

    private fun refreshLocked(context: Context, current: TokenPair): TokenPair {
        if (current.refreshTokenExpiresAt <= System.currentTimeMillis()) {
            throw IllegalStateException("انتهت صلاحية ربط الهاتف؛ يلزم إعادة الربط مرة واحدة.")
        }
        val response = authPost(
            REFRESH_PATH,
            null,
            JSONObject().put("deviceId", current.deviceId).put("refreshToken", current.refreshToken)
        )
        val next = parsePair(response)
            ?: throw IllegalStateException("استجابة تجديد الاتصال غير صالحة.")
        require(next.deviceId == current.deviceId) { "معرّف الجهاز في التجديد غير مطابق." }
        persistPair(context, next)
        return next
    }

    private fun authPost(path: String, bearer: String?, payload: JSONObject): JSONObject {
        val body = payload.toString().toByteArray(Charsets.UTF_8)
        val connection = (URL(BASE_URL + path).openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            connectTimeout = 12000
            readTimeout = 20000
            doOutput = true
            setFixedLengthStreamingMode(body.size)
            if (bearer != null) setRequestProperty("Authorization", "Bearer " + bearer)
            setRequestProperty("Accept", "application/json")
            setRequestProperty("Content-Type", "application/json; charset=utf-8")
            setRequestProperty("Cache-Control", "no-store")
            instanceFollowRedirects = false
        }
        try {
            connection.outputStream.use { it.write(body) }
            val status = connection.responseCode
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val raw = stream?.use { input ->
                val output = java.io.ByteArrayOutputStream()
                val buffer = ByteArray(4096)
                var total = 0
                while (true) {
                    val count = input.read(buffer)
                    if (count < 0) break
                    total += count
                    if (total > 64 * 1024) throw IllegalStateException("استجابة المصادقة أكبر من الحد المسموح.")
                    output.write(buffer, 0, count)
                }
                output.toString(Charsets.UTF_8.name())
            }.orEmpty()
            val json = try { JSONObject(raw) } catch (_: Exception) { JSONObject() }
            if (status !in 200..299 || !json.optBoolean("ok", false)) {
                val message = json.optString("error").ifBlank {
                    "فشلت عملية مصادقة الهاتف (HTTP " + status + ")."
                }
                if (status == 401) throw AgentUnauthorizedException(message)
                throw IllegalStateException(message)
            }
            return json
        } finally {
            connection.disconnect()
        }
    }

    private fun parseStoredPair(value: String): TokenPair? =
        try { parsePair(JSONObject(value)) } catch (_: Exception) { null }

    private fun parsePair(json: JSONObject): TokenPair? {
        val access = json.optString("accessToken")
        val refresh = json.optString("refreshToken")
        val deviceId = json.optString("deviceId")
        val rawAccessExpiry = json.optLong("accessTokenExpiresAt", 0L)
        val rawRefreshExpiry = json.optLong("refreshTokenExpiresAt", 0L)
        // Normalize JWT-style Unix seconds and millisecond timestamps to epoch milliseconds.
        fun epochMillis(value: Long): Long = when {
            value <= 0L -> 0L
            value < 1_000_000_000_000L -> value * 1000L
            else -> value
        }
        val accessExpiry = epochMillis(rawAccessExpiry)
        val refreshExpiry = epochMillis(rawRefreshExpiry)
        if (access.length < 32 || refresh.length < 48 ||
            !deviceId.matches(Regex("^[0-9a-fA-F-]{36}$")) ||
            accessExpiry <= 0L || refreshExpiry <= System.currentTimeMillis()) return null
        return TokenPair(deviceId, access, refresh, accessExpiry, refreshExpiry)
    }

    private fun persistPair(context: Context, pair: TokenPair) {
        val json = JSONObject()
            .put("deviceId", pair.deviceId)
            .put("accessToken", pair.accessToken)
            .put("refreshToken", pair.refreshToken)
            .put("accessTokenExpiresAt", pair.accessTokenExpiresAt)
            .put("refreshTokenExpiresAt", pair.refreshTokenExpiresAt)
        writeEncrypted(context, json.toString())
    }

    private fun writeEncrypted(context: Context, value: String) {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
        val encrypted = cipher.doFinal(value.toByteArray(Charsets.UTF_8))
        val encoded = Base64.encodeToString(cipher.iv + encrypted, Base64.NO_WRAP)
        check(context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit().putString(VALUE, encoded).commit()) {
            "تعذر حفظ بيانات اتصال الوسيط."
        }
    }

    private fun readEncrypted(context: Context): String? {
        val encoded = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .getString(VALUE, null) ?: return null
        return try {
            val packed = Base64.decode(encoded, Base64.NO_WRAP)
            if (packed.size <= 12) return null
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(
                Cipher.DECRYPT_MODE,
                getOrCreateKey(),
                GCMParameterSpec(128, packed.copyOfRange(0, 12))
            )
            String(cipher.doFinal(packed.copyOfRange(12, packed.size)), Charsets.UTF_8)
        } catch (_: Exception) {
            null
        }
    }

    private fun getOrCreateKey(): SecretKey {
        val keyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (keyStore.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setRandomizedEncryptionRequired(true)
                .build()
        )
        return generator.generateKey()
    }
}

internal class AgentUnauthorizedException(message: String) : java.io.IOException(message)
