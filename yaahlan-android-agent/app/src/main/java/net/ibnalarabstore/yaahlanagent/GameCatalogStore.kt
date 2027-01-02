package net.ibnalarabstore.yaahlanagent

import android.content.Context
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest

data class GameCatalogEntry(
    val key: String,
    val name: String
)

data class GameCatalogSnapshot(
    val entries: List<GameCatalogEntry>,
    val updatedAt: Long,
    val complete: Boolean
)

object GameCatalogStore {
    private const val TARGET_PACKAGE = "com.immomo.biz.yaahlan"
    private const val PREFS = "yaahlan_game_catalog"
    private const val KEY_ENTRIES = "entries"
    private const val KEY_UPDATED_AT = "updated_at"
    private const val KEY_COMPLETE = "complete"

    @Volatile
    private var scanningGameList = false
    @Volatile
    private var lastBottomFingerprint = ""
    @Volatile
    private var stableBottomEvents = 0

    /**
     * Reads only the verified GameListActivity RecyclerView item labels.
     * The list is accumulated while the user scrolls; no API or hidden app data is read.
     */
    @Synchronized
    fun captureIfVisible(
        context: Context,
        root: AccessibilityNodeInfo,
        event: AccessibilityEvent?
    ): Boolean {
        if (root.packageName?.toString() != TARGET_PACKAGE) {
            scanningGameList = false
            return false
        }

        val packagePrefix = "$TARGET_PACKAGE:id/"
        val allGamesHeaders = root.findAccessibilityNodeInfosByViewId(packagePrefix + "all_games")
            ?: emptyList()
        val allGamesLists = root.findAccessibilityNodeInfosByViewId(packagePrefix + "recycler_view")
            ?: emptyList()
        val gameTabLists = root.findAccessibilityNodeInfosByViewId(packagePrefix + "game_list")
            ?: emptyList()
        val isGameList = try {
            (allGamesHeaders.any { it.isVisibleToUser } && allGamesLists.any { it.isVisibleToUser }) ||
                gameTabLists.any { it.isVisibleToUser }
        } finally {
            allGamesHeaders.forEach { it.recycle() }
            allGamesLists.forEach { it.recycle() }
            gameTabLists.forEach { it.recycle() }
        }
        if (!isGameList) {
            scanningGameList = false
            return false
        }

        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        if (!scanningGameList) {
            prefs.edit()
                .putString(KEY_ENTRIES, "[]")
                .putBoolean(KEY_COMPLETE, false)
                .apply()
            lastBottomFingerprint = ""
            stableBottomEvents = 0
            scanningGameList = true
        }

        val nameNodes = root.findAccessibilityNodeInfosByViewId(packagePrefix + "tv_game_name")
            ?: emptyList()
        try {
            val current = read(context).entries.toMutableList()
            val seen = current.map { it.key }.toMutableSet()
            nameNodes.forEach { node ->
                if (!node.isVisibleToUser) return@forEach
                val name = node.text?.toString()?.trim().orEmpty()
                if (name.isBlank() || name.length > 100) return@forEach
                val normalized = normalize(name)
                if (normalized.isBlank()) return@forEach
                val key = sha256(normalized)
                if (seen.add(key)) current.add(GameCatalogEntry(key, name))
            }

            val source = event?.source
            val fromGameRecycler = try {
                source?.viewIdResourceName?.endsWith("/recycler_view") == true
            } finally {
                source?.recycle()
            }
            val bottomCandidate = fromGameRecycler &&
                event?.eventType == AccessibilityEvent.TYPE_VIEW_SCROLLED &&
                event.itemCount > 0 &&
                event.toIndex >= event.itemCount - 1
            if (bottomCandidate) {
                val bottomFingerprint = event!!.itemCount.toString() + ":" +
                    current.map { it.key }.sorted().joinToString("|")
                if (lastBottomFingerprint == bottomFingerprint) {
                    stableBottomEvents++
                } else {
                    lastBottomFingerprint = bottomFingerprint
                    stableBottomEvents = 1
                }
            } else if (event?.eventType == AccessibilityEvent.TYPE_VIEW_SCROLLED) {
                lastBottomFingerprint = ""
                stableBottomEvents = 0
            }
            val reachedEnd = bottomCandidate && stableBottomEvents >= 2

            val json = JSONArray()
            current.forEach { entry ->
                json.put(JSONObject().put("key", entry.key).put("name", entry.name))
            }
            prefs.edit()
                .putString(KEY_ENTRIES, json.toString())
                .putLong(KEY_UPDATED_AT, System.currentTimeMillis())
                .putBoolean(KEY_COMPLETE, read(context).complete || reachedEnd)
                .apply()
        } finally {
            nameNodes.forEach { it.recycle() }
        }
        return true
    }

    fun read(context: Context): GameCatalogSnapshot {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val raw = prefs.getString(KEY_ENTRIES, "[]").orEmpty()
        val entries = mutableListOf<GameCatalogEntry>()
        try {
            val json = JSONArray(raw)
            for (index in 0 until json.length()) {
                val item = json.optJSONObject(index) ?: continue
                val key = item.optString("key").trim()
                val name = item.optString("name").trim()
                if (key.matches(Regex("^[a-f0-9]{64}$")) && name.isNotBlank()) {
                    entries.add(GameCatalogEntry(key, name))
                }
            }
        } catch (_: Exception) {
            // Corrupt catalog data is treated as unavailable, never guessed.
        }
        return GameCatalogSnapshot(
            entries = entries,
            updatedAt = prefs.getLong(KEY_UPDATED_AT, 0L),
            complete = prefs.getBoolean(KEY_COMPLETE, false)
        )
    }

    fun markInactive() {
        scanningGameList = false
        lastBottomFingerprint = ""
        stableBottomEvents = 0
    }

    private fun normalize(value: String): String = value
        .lowercase()
        .replace(Regex("[\\u064B-\\u065F\\u0670]"), "")
        .replace("ـ", "")
        .replace('أ', 'ا').replace('إ', 'ا').replace('آ', 'ا').replace('ٱ', 'ا')
        .replace('ى', 'ي')
        .replace(Regex("\\s+"), " ")
        .trim()

    private fun sha256(value: String): String =
        MessageDigest.getInstance("SHA-256")
            .digest(value.toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it) }
}
