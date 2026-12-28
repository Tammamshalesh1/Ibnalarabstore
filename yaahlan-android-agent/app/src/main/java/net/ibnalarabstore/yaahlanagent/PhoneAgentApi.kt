package net.ibnalarabstore.yaahlanagent

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Stores the shared agent credential encrypted with an AES key held by Android Keystore.
 * The credential is never written to source code, logs, or plaintext preferences.
 */
object AgentCredentialStore {
    private const val PREFS = "yaahlan_agent_secure"
    private const val VALUE = "encrypted_bearer"
    private const val KEY_ALIAS = "ibnalarab_yaahlan_agent_v1"
    private const val TRANSFORMATION = "AES/GCM/NoPadding"

    @Synchronized
    fun save(context: android.content.Context, token: String) {
        require(token.length >= 32) { "رمز الاتصال أقصر من الحد المقبول." }
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
        val encrypted = cipher.doFinal(token.toByteArray(Charsets.UTF_8))
        val packed = cipher.iv + encrypted
        val encoded = Base64.encodeToString(packed, Base64.NO_WRAP)
        context.getSharedPreferences(PREFS, android.content.Context.MODE_PRIVATE)
            .edit().putString(VALUE, encoded).apply()
    }

    @Synchronized
    fun load(context: android.content.Context): String? {
        val encoded = context.getSharedPreferences(PREFS, android.content.Context.MODE_PRIVATE)
            .getString(VALUE, null) ?: return null
        return try {
            val packed = Base64.decode(encoded, Base64.NO_WRAP)
            if (packed.size <= 12) return null
            val iv = packed.copyOfRange(0, 12)
            val encrypted = packed.copyOfRange(12, packed.size)
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, getOrCreateKey(), GCMParameterSpec(128, iv))
            String(cipher.doFinal(encrypted), Charsets.UTF_8)
        } catch (_: Exception) {
            null
        }
    }

    @Synchronized
    fun clear(context: android.content.Context) {
        context.getSharedPreferences(PREFS, android.content.Context.MODE_PRIVATE)
            .edit().remove(VALUE).commit()
        try {
            KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
                .deleteEntry(KEY_ALIAS)
        } catch (_: Exception) {
            // Removing the stored ciphertext is still sufficient to revoke this app's saved token.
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

/**
 * Immutable order metadata received from the authenticated phone-agent queue.
 * State transitions and final order status remain owned by the backend.
 */
data class PendingPhoneOrder(
    val orderId: String,
    val targetUserId: String,
    val diamonds: Long,
    val createdAt: String?
)

/**
 * Authenticated bridge for the phone-agent queue and its idempotent lifecycle:
 * acknowledge, claim, start, and report completed/rejected/uncertain outcomes.
 * It never calls the supplier API; the dedicated Yaahlan phone UI performs the transfer.
 */
object PhoneAgentApi {
    private const val BASE_URL = "https://ibnalarabstore-telegram.onrender.com"
    private const val QUEUE_PATH = "/api/phone-agent/next"
    private const val MAX_RESPONSE_BYTES = 256 * 1024

    fun readPendingOrders(token: String): List<PendingPhoneOrder> {
        require(token.length >= 32) { "أدخل رمز اتصال صالحاً." }
        val connection = (URL(BASE_URL + QUEUE_PATH).openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 12000
            readTimeout = 12000
            setRequestProperty("Authorization", "Bearer $token")
            setRequestProperty("Accept", "application/json")
            setRequestProperty("Cache-Control", "no-store")
            instanceFollowRedirects = false
        }
        try {
            val status = connection.responseCode
            val contentType = connection.contentType.orEmpty().lowercase()
            if (status in 200..299 && !contentType.startsWith("application/json")) {
                throw IllegalStateException("استجابة الخادم ليست JSON؛ تم إيقاف القراءة.")
            }
            val declaredLength = connection.contentLengthLong
            if (declaredLength > MAX_RESPONSE_BYTES) {
                throw IllegalStateException("استجابة الطابور أكبر من الحد الآمن.")
            }
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val responseText = stream?.use { input ->
                val output = java.io.ByteArrayOutputStream()
                val buffer = ByteArray(4096)
                var total = 0
                while (true) {
                    val count = input.read(buffer)
                    if (count < 0) break
                    total += count
                    if (total > MAX_RESPONSE_BYTES) {
                        throw IllegalStateException("استجابة الطابور أكبر من الحد الآمن.")
                    }
                    output.write(buffer, 0, count)
                }
                output.toString(Charsets.UTF_8.name())
            }.orEmpty()
            val json = try { JSONObject(responseText) } catch (_: Exception) { JSONObject() }
            if (status !in 200..299 || !json.optBoolean("ok", false)) {
                throw IllegalStateException(
                    json.optString("error").ifBlank { "فشل الاتصال بالخادم (HTTP $status)." }
                )
            }
            val items = json.optJSONArray("items")
                ?: throw IllegalStateException("استجابة الطابور لا تحتوي على قائمة طلبات صالحة.")
            if (items.length() > 40) {
                throw IllegalStateException("استجابة الطابور تجاوزت عدد الطلبات المتوقع.")
            }
            return buildList {
                for (index in 0 until items.length()) {
                    val item = items.optJSONObject(index)
                        ?: throw IllegalStateException("يوجد سجل غير صالح في استجابة الطابور.")
                    val orderId = item.optString("orderId").trim()
                    val target = item.optString("targetUserId").trim()
                    val rawDiamonds = item.opt("diamonds")
                    val diamonds = (rawDiamonds as? Number)?.toLong() ?: -1L
                    val validIntegerQuantity = rawDiamonds is Number &&
                        rawDiamonds.toDouble().isFinite() &&
                        rawDiamonds.toDouble() == diamonds.toDouble()
                    // Reject malformed rows rather than silently presenting a partial queue.
                    if (!orderId.matches(Regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-5][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$")) ||
                        target.isBlank() || target.length > 100 ||
                        !validIntegerQuantity || diamonds !in 1000L..1_000_000_000L) {
                        throw IllegalStateException("يوجد طلب ببيانات ناقصة أو غير صالحة في استجابة الطابور.")
                    }
                    add(PendingPhoneOrder(
                        orderId = orderId,
                        targetUserId = target,
                        diamonds = diamonds,
                        createdAt = item.optString("createdAt").takeIf { it.isNotBlank() && it != "null" }
                    ))
                }
            }
        } finally {
            connection.disconnect()
        }
    }
    fun acknowledgeOrder(token: String, orderId: String): JSONObject {
        val result = postAgentJson(
            token,
            "/api/phone-agent/orders/${encodeURIComponent(orderId)}/acknowledge",
            JSONObject()
        )
        if (!result.optBoolean("acknowledged")) {
            throw IllegalStateException("الخادم لم يؤكد استلام الطلب؛ أوقفت المتابعة بأمان.")
        }
        return result
    }

    fun notifyInsufficientMerchantBalance(
        token: String,
        orderId: String,
        neededDiamonds: Long,
        availableDiamonds: Long,
        claimToken: String? = null
    ): JSONObject {
        require(orderId.isNotBlank() && neededDiamonds in 1_000L..1_000_000_000L &&
            availableDiamonds in 0 until neededDiamonds) {
            "بيانات تنبيه نقص رصيد التاجر غير صالحة."
        }
        val payload = JSONObject()
            .put("orderId", orderId)
            .put("neededDiamonds", neededDiamonds)
            .put("availableDiamonds", availableDiamonds)
        if (!claimToken.isNullOrBlank()) payload.put("claimToken", claimToken)
        return postAgentJson(token, "/api/phone-agent/balance-alert", payload)
    }

    fun claimOrder(token: String, orderId: String): JSONObject =
        postAgentJson(token, "/api/phone-agent/orders/${encodeURIComponent(orderId)}/claim", JSONObject())

    fun startOrder(token: String, orderId: String, claimToken: String): JSONObject =
        postAgentJson(token, "/api/phone-agent/orders/${encodeURIComponent(orderId)}/start",
            JSONObject().put("claimToken", claimToken))

    /**
     * Reports an ambiguous post-start outcome without rejecting the customer or releasing
     * the reservation. The backend keeps the order in its uncertain/processing state.
     */
    fun submitUncertainResult(
        token: String,
        orderId: String,
        claimToken: String,
        detail: String
    ): JSONObject {
        require(orderId.isNotBlank() && claimToken.isNotBlank()) {
            "بيانات متابعة الطلب غير مكتملة."
        }
        val safeDetail = detail.trim().take(280).ifBlank {
            "تعذر تأكيد نتيجة التنفيذ؛ يلزم فحص يدوي قبل أي إعادة محاولة."
        }
        return postAgentJson(token, "/api/phone-agent/orders/${encodeURIComponent(orderId)}/result",
            JSONObject()
                .put("claimToken", claimToken)
                .put("outcome", "uncertain")
                .put("detail", safeDetail))
    }

    fun submitCompletedResult(
        token: String,
        orderId: String,
        claimToken: String,
        targetUserId: String,
        diamonds: Long,
        merchantBalanceAfter: Long?,
        proofPng: ByteArray
    ): JSONObject {
        require(orderId.isNotBlank() && claimToken.isNotBlank()) {
            "بيانات استلام الطلب غير مكتملة."
        }
        require(merchantBalanceAfter == null || merchantBalanceAfter >= 0L) {
            "رصيد الماس المتبقي لا يمكن أن يكون سالباً."
        }
        val pngSignature = byteArrayOf(0x89.toByte(), 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)
        require(proofPng.size in 100..(600 * 1024) &&
            proofPng.copyOfRange(0, 8).contentEquals(pngSignature)) {
            "صورة إثبات الشحن ليست PNG صالحة أو تجاوزت الحجم المسموح."
        }
        require(targetUserId.isNotBlank() && diamonds in 1000L..1_000_000_000L) {
            "بيانات العميل أو كمية الماسات غير صالحة."
        }
        val proof = JSONObject()
            .put("contentType", "image/png")
            .put("imageBase64", Base64.encodeToString(proofPng, Base64.NO_WRAP))
            .put("targetUserId", targetUserId)
            .put("diamonds", diamonds)
        val payload = JSONObject()
            .put("claimToken", claimToken)
            .put("outcome", "completed")
            .put("detail", "تم التحقق من نجاح الشحن وإرفاق لقطة مقصوصة تتضمن المعرّف والكمية.")
            .put("proof", proof)
        if (merchantBalanceAfter != null) payload.put("merchantBalanceAfter", merchantBalanceAfter)
        return postAgentJson(token, "/api/phone-agent/orders/${encodeURIComponent(orderId)}/result", payload)
    }

    fun submitNotFoundRejection(
        token: String,
        orderId: String,
        claimToken: String,
        detail: String
    ): JSONObject {
        val normalizedDetail = detail.trim().lowercase().replace(Regex("\\s+"), " ")
        require(normalizedDetail in setOf(
            "not found",
            "user not found",
            "user id not found",
            "id not found",
            "recipient not found"
        )) {
            "لا يمكن رفض الطلب إلا عند ظهور رسالة not found الصريحة الخاصة بمعرّف المستخدم."
        }
        return postAgentJson(token, "/api/phone-agent/orders/${encodeURIComponent(orderId)}/result",
            JSONObject().put("claimToken", claimToken).put("outcome", "rejected").put("detail", detail))
    }

    fun submitDiagnostics(token: String, entries: List<String>): JSONObject {
        val safeEntries = entries.take(40).map {
            it.replace(Regex("[\\u0000-\\u001F\\u007F]"), " ").take(260)
        }
        require(safeEntries.isNotEmpty()) { "لا توجد مراحل تشخيص لإرسالها." }
        return postAgentJson(token, "/api/phone-agent/diagnostics",
            JSONObject().put("entries", JSONArray(safeEntries)))
    }

    private fun postAgentJson(token: String, path: String, payload: JSONObject): JSONObject {
        require(token.length >= 32) { "أدخل رمز اتصال صالحاً." }
        val body = payload.toString().toByteArray(Charsets.UTF_8)
        val connection = (URL(BASE_URL + path).openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            connectTimeout = 12000
            readTimeout = 20000
            doOutput = true
            setFixedLengthStreamingMode(body.size)
            setRequestProperty("Authorization", "Bearer $token")
            setRequestProperty("Accept", "application/json")
            setRequestProperty("Content-Type", "application/json; charset=utf-8")
            setRequestProperty("Cache-Control", "no-store")
            instanceFollowRedirects = false
        }
        try {
            connection.outputStream.use { it.write(body) }
            val status = connection.responseCode
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val response = stream?.use { input ->
                val output = java.io.ByteArrayOutputStream()
                val buffer = ByteArray(4096)
                var total = 0
                while (true) {
                    val count = input.read(buffer)
                    if (count < 0) break
                    total += count
                    if (total > 64 * 1024) throw IllegalStateException("استجابة تنفيذ الطلب أكبر من الحد الآمن.")
                    output.write(buffer, 0, count)
                }
                output.toString(Charsets.UTF_8.name())
            }.orEmpty()
            val json = try { JSONObject(response) } catch (_: Exception) { JSONObject() }
            if (status !in 200..299 || !json.optBoolean("ok", false)) {
                throw IllegalStateException(json.optString("error").ifBlank {
                    "فشل إرسال نتيجة الوكيل (HTTP $status)."
                })
            }
            return json
        } finally {
            connection.disconnect()
        }
    }

    private fun encodeURIComponent(value: String): String =
        java.net.URLEncoder.encode(value, Charsets.UTF_8.name()).replace("+", "%20")

}
