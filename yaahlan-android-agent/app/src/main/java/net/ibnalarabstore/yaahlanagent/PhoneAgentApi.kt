package net.ibnalarabstore.yaahlanagent

import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/**
 * Stores the shared agent credential encrypted with an AES key held by Android Keystore.
 * The credential is never written to source code, logs, or plaintext preferences.
 */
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

    fun readPendingOrders(token: String): List<PendingPhoneOrder> =
        authenticated(token) { activeToken -> readPendingOrdersOnce(activeToken) }

    private fun readPendingOrdersOnce(token: String): List<PendingPhoneOrder> {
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
                val message = json.optString("error").ifBlank {
                    "فشل الاتصال بالخادم (HTTP " + status + ")."
                }
                if (status == 401) throw AgentUnauthorizedException(message)
                throw IllegalStateException(message)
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
                        !validIntegerQuantity || diamonds !in 1000L..10_000_000L) {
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
        availableDiamonds: Long
    ): JSONObject {
        require(orderId.isNotBlank() && neededDiamonds in 1_000L..10_000_000L &&
            availableDiamonds in 0 until neededDiamonds) {
            "بيانات تنبيه نقص رصيد التاجر غير صالحة."
        }
        return postAgentJson(token, "/api/phone-agent/orders/${encodeURIComponent(orderId)}/merchant-balance-low",
            JSONObject()
                .put("currentBalance", availableDiamonds)
                .put("requiredBalance", neededDiamonds))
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
        require(targetUserId.isNotBlank() && diamonds in 1000L..10_000_000L) {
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

    fun submitGameMonitorReport(
        token: String,
        reportId: String,
        gameName: String,
        startedAt: Long,
        endedAt: Long,
        reportText: String
    ): JSONObject {
        require(reportId.matches(Regex("^[0-9a-fA-F-]{36}$")) &&
            gameName.isNotBlank() && gameName.length <= 100 &&
            startedAt > 0L && endedAt >= startedAt) {
            "بيانات تقرير مراقبة اللعبة غير صالحة."
        }
        val raw = reportText.toByteArray(Charsets.UTF_8)
        require(raw.isNotEmpty() && raw.size <= 8 * 1024 * 1024) {
            "حجم تقرير مراقبة اللعبة خارج الحد الآمن."
        }
        val compressedOutput = java.io.ByteArrayOutputStream()
        java.util.zip.GZIPOutputStream(compressedOutput).use { gzip -> gzip.write(raw) }
        val compressed = compressedOutput.toByteArray()
        require(compressed.size <= 700 * 1024) {
            "حجم التقرير المضغوط يتجاوز حد الإرسال الآمن."
        }
        return postAgentJson(
            token,
            "/api/phone-agent/game-monitor/report",
            JSONObject()
                .put("reportId", reportId)
                .put("gameName", gameName)
                .put("startedAt", startedAt)
                .put("endedAt", endedAt)
                .put("contentEncoding", "gzip")
                .put("reportGzipBase64", Base64.encodeToString(compressed, Base64.NO_WRAP))
        )
    }

    fun submitDiagnostics(token: String, entries: List<String>): JSONObject {
        val safeEntries = entries.take(40).map {
            it.replace(Regex("[\\u0000-\\u001F\\u007F]"), " ").take(260)
        }
        require(safeEntries.isNotEmpty()) { "لا توجد مراحل تشخيص لإرسالها." }
        return postAgentJson(token, "/api/phone-agent/diagnostics",
            JSONObject().put("entries", JSONArray(safeEntries)))
    }

    private fun postAgentJson(token: String, path: String, payload: JSONObject): JSONObject =
        authenticated(token) { activeToken -> postAgentJsonOnce(activeToken, path, payload) }

    private fun postAgentJsonOnce(token: String, path: String, payload: JSONObject): JSONObject {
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
                val message = json.optString("error").ifBlank {
                    "فشل إرسال نتيجة الوكيل (HTTP " + status + ")."
                }
                if (status == 401) throw AgentUnauthorizedException(message)
                throw IllegalStateException(message)
            }
            return json
        } finally {
            connection.disconnect()
        }
    }

    private inline fun <T> authenticated(token: String, request: (String) -> T): T {
        val active = AgentCredentialStore.tokenForRequest(token)
        return try {
            request(active)
        } catch (error: AgentUnauthorizedException) {
            val refreshed = AgentCredentialStore.refreshAfterUnauthorized(active)
            if (refreshed == active) throw error
            request(refreshed)
        }
    }

    private fun encodeURIComponent(value: String): String =
        java.net.URLEncoder.encode(value, Charsets.UTF_8.name()).replace("+", "%20")

}
