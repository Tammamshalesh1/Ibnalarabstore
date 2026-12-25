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
    }���q�^